import crypto from 'node:crypto';
import axios from 'axios';
import { AIProvider } from './interfaces/AIProvider.js';
import {
  ClientClosedError,
  ExternalServiceError,
  GatewayTimeoutError,
  ServiceUnavailableError,
} from '../utils/errors.js';

function parseToolArguments(rawArgs) {
  if (!rawArgs) return {};
  if (typeof rawArgs === 'object' && !Array.isArray(rawArgs)) return rawArgs;
  if (typeof rawArgs === 'string') {
    try {
      const parsed = JSON.parse(rawArgs);
      return typeof parsed === 'object' && parsed !== null ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

function normalizeOllamaToolCalls(rawToolCalls = []) {
  if (!Array.isArray(rawToolCalls)) return [];
  return rawToolCalls
    .filter((tc) => tc?.function?.name)
    .map((tc) => ({
      id: tc.id || `call_${crypto.randomUUID()}`,
      name: tc.function.name,
      arguments: parseToolArguments(tc.function.arguments),
    }));
}

function stripThinkBlocks(text = '') {
  if (!text) return '';
  let cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const closingIdx = cleaned.toLowerCase().lastIndexOf('</think>');
  if (closingIdx !== -1) {
    cleaned = cleaned.slice(closingIdx + '</think>'.length);
  }
  return cleaned.trimStart();
}

function toOllamaMessages(messages = [], disableQwenThink = false) {
  return messages.map((msg, idx) => {
    let content = msg.content ?? '';
    if (disableQwenThink && idx === 0 && msg.role === 'system' && !content.includes('/no_think')) {
      content = `${content}\n/no_think`;
    }

    const base = {
      role: msg.role,
      content,
    };

    if (msg.role === 'assistant' && Array.isArray(msg.toolCalls) && msg.toolCalls.length > 0) {
      base.tool_calls = msg.toolCalls.map((tc) => ({
        id: tc.id,
        type: 'function',
        function: {
          name: tc.name,
          arguments: tc.arguments || {},
        },
      }));
    }

    if (msg.role === 'tool' && msg.name) {
      base.tool_name = msg.name;
    }

    return base;
  });
}

function toOllamaTools(tools = []) {
  if (!Array.isArray(tools) || tools.length === 0) return undefined;
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));
}

export class OllamaProvider extends AIProvider {
  constructor({
    baseUrl,
    model,
    timeoutMs = 120000,
    think = false,
    numPredict = 256,
    httpClient = null,
  } = {}) {
    super();
    this.baseUrl = (baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    this.model = model || 'qwen3.5:4b';
    this.timeoutMs = timeoutMs;
    this.think = Boolean(think);
    this.numPredict = numPredict;
    this.client =
      httpClient ||
      axios.create({
        baseURL: this.baseUrl,
        timeout: this.timeoutMs,
        headers: { 'Content-Type': 'application/json' },
      });
  }

  get name() {
    return 'ollama';
  }

  get defaultModel() {
    return this.model;
  }

  _buildPayload({ messages, tools, model, temperature, maxTokens, stream }) {
    const targetModel = model || this.model;
    const isQwen3 = targetModel.toLowerCase().includes('qwen3');
    const payload = {
      model: targetModel,
      messages: toOllamaMessages(messages, isQwen3 && !this.think),
      stream,
      think: this.think,
      keep_alive: '30m',
    };

    const ollamaTools = toOllamaTools(tools);
    if (ollamaTools) {
      payload.tools = ollamaTools;
    }

    const options = {
      num_predict: typeof maxTokens === 'number' ? maxTokens : this.numPredict,
      num_ctx: 8192,
    };
    if (typeof temperature === 'number') options.temperature = temperature;
    payload.options = options;

    return payload;
  }

  _handleAxiosError(err, signal = null) {
    if (err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') {
      if (signal?.reason === 'CLIENT_DISCONNECTED') {
        throw new ClientClosedError('Client disconnected during AI generation', {
          provider: this.name,
        });
      }
      if (signal?.reason === 'CHAT_TIMEOUT') {
        throw new GatewayTimeoutError('AI response exceeded the configured chat timeout', {
          provider: this.name,
        });
      }
      throw new ClientClosedError('AI request was canceled', {
        provider: this.name,
        reason: signal?.reason || 'unknown',
      });
    }
    if (err?.code === 'ECONNREFUSED' || err?.code === 'ENOTFOUND' || err?.code === 'ECONNRESET') {
      throw new ServiceUnavailableError('AI provider (Ollama) is currently unreachable', {
        provider: this.name,
        code: err.code,
      });
    }
    if (err?.code === 'ECONNABORTED' || err?.message?.includes('timeout')) {
      throw new GatewayTimeoutError('AI provider (Ollama) request timed out', {
        provider: this.name,
        timeoutMs: this.timeoutMs,
      });
    }
    const status = err?.response?.status || 502;
    const detail =
      err?.response?.data?.error ||
      (typeof err?.response?.data === 'string' ? err.response.data : null);
    const message = detail || err?.message || 'Ollama request failed';
    throw new ExternalServiceError(`Ollama error: ${message}`, status >= 500 ? 502 : status, {
      provider: this.name,
    });
  }

  async chat({ messages, tools, model, temperature, maxTokens, signal }) {
    const payload = this._buildPayload({
      messages,
      tools,
      model,
      temperature,
      maxTokens,
      stream: false,
    });

    try {
      const response = await this.client.post('/api/chat', payload, {
        signal,
        timeout: this.timeoutMs,
      });

      const data = response.data || {};
      const message = data.message || {};
      const toolCalls = normalizeOllamaToolCalls(message.tool_calls);
      const promptTokens = Number(data.prompt_eval_count || 0);
      const completionTokens = Number(data.eval_count || 0);

      return {
        content: stripThinkBlocks(message.content || ''),
        toolCalls,
        usage: {
          promptTokens,
          completionTokens,
          totalTokens: promptTokens + completionTokens,
        },
        model: data.model || payload.model,
        provider: this.name,
        finishReason: toolCalls.length > 0 ? 'tool_calls' : data.done_reason || 'stop',
      };
    } catch (err) {
      if (err?.response?.data && typeof err.response.data.on === 'function') {
        try {
          const chunks = [];
          for await (const c of err.response.data) chunks.push(Buffer.from(c));
          err.response.data = Buffer.concat(chunks).toString('utf8');
        } catch {
          // ignore
        }
      }
      this._handleAxiosError(err, signal);
    }
  }

  async *streamChat({ messages, tools, model, temperature, maxTokens, signal }) {
    const payload = this._buildPayload({
      messages,
      tools,
      model,
      temperature,
      maxTokens,
      stream: true,
    });

    let response;
    try {
      response = await this.client.post('/api/chat', payload, {
        signal,
        timeout: this.timeoutMs,
        responseType: 'stream',
      });
    } catch (err) {
      if (err?.response?.data && typeof err.response.data.on === 'function') {
        try {
          const chunks = [];
          for await (const c of err.response.data) chunks.push(Buffer.from(c));
          err.response.data = Buffer.concat(chunks).toString('utf8');
        } catch {
          // ignore
        }
      }
      this._handleAxiosError(err, signal);
    }

    const stream = response.data;
    let buffer = '';
    let finalModel = payload.model;
    let promptTokens = 0;
    let completionTokens = 0;
    let finishReason = 'stop';
    let inThinkBlock = false;

    const filterStreamDelta = (delta) => {
      if (!delta) return '';
      let text = delta;
      if (inThinkBlock) {
        const endIdx = text.toLowerCase().indexOf('</think>');
        if (endIdx === -1) return '';
        inThinkBlock = false;
        text = text.slice(endIdx + '</think>'.length);
      }
      while (true) {
        const startIdx = text.toLowerCase().indexOf('<think>');
        if (startIdx === -1) break;
        const endIdx = text.toLowerCase().indexOf('</think>', startIdx);
        if (endIdx === -1) {
          inThinkBlock = true;
          text = text.slice(0, startIdx);
          break;
        }
        text = text.slice(0, startIdx) + text.slice(endIdx + '</think>'.length);
      }
      return text;
    };

    try {
      for await (const chunk of stream) {
        if (signal?.aborted) break;

        buffer += chunk.toString('utf8');
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;

          let parsed;
          try {
            parsed = JSON.parse(trimmed);
          } catch {
            continue;
          }

          if (parsed.error) {
            throw new ExternalServiceError(`Ollama stream error: ${parsed.error}`, 502, {
              provider: this.name,
            });
          }

          if (parsed.model) finalModel = parsed.model;

          const msg = parsed.message || {};
          if (msg.content) {
            const safeDelta = filterStreamDelta(msg.content);
            if (safeDelta) {
              yield { type: 'content', delta: safeDelta };
            }
          }

          if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
            const toolCalls = normalizeOllamaToolCalls(msg.tool_calls);
            if (toolCalls.length > 0) {
              finishReason = 'tool_calls';
              yield { type: 'tool_calls', toolCalls };
            }
          }

          if (parsed.done) {
            promptTokens = Number(parsed.prompt_eval_count || 0);
            completionTokens = Number(parsed.eval_count || 0);
            if (finishReason !== 'tool_calls') {
              finishReason = parsed.done_reason || 'stop';
            }
          }
        }
      }

      if (buffer.trim()) {
        try {
          const parsed = JSON.parse(buffer.trim());
          if (parsed.message?.content) {
            yield { type: 'content', delta: parsed.message.content };
          }
          if (Array.isArray(parsed.message?.tool_calls) && parsed.message.tool_calls.length > 0) {
            const toolCalls = normalizeOllamaToolCalls(parsed.message.tool_calls);
            if (toolCalls.length > 0) {
              finishReason = 'tool_calls';
              yield { type: 'tool_calls', toolCalls };
            }
          }
          if (parsed.done) {
            promptTokens = Number(parsed.prompt_eval_count || 0);
            completionTokens = Number(parsed.eval_count || 0);
          }
        } catch {
          // Ignore trailing incomplete JSON on abort
        }
      }

      yield {
        type: 'done',
        usage: {
          promptTokens,
          completionTokens,
          totalTokens: promptTokens + completionTokens,
        },
        model: finalModel,
        provider: this.name,
        finishReason,
      };
    } catch (err) {
      if (err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') {
        return;
      }
      throw err;
    }
  }

  async checkHealth() {
    const start = Date.now();
    try {
      const response = await this.client.get('/api/tags', {
        timeout: Math.min(this.timeoutMs, 5000),
      });
      const models = Array.isArray(response.data?.models) ? response.data.models : [];
      const modelAvailable = models.some(
        (m) => m.name === this.model || m.model === this.model
      );

      return {
        healthy: true,
        provider: this.name,
        model: this.model,
        latencyMs: Date.now() - start,
        details: {
          baseUrl: this.baseUrl,
          modelAvailable,
          installedModelsCount: models.length,
        },
      };
    } catch (err) {
      return {
        healthy: false,
        provider: this.name,
        model: this.model,
        latencyMs: Date.now() - start,
        details: {
          baseUrl: this.baseUrl,
          error: err.message,
        },
      };
    }
  }
}

export default OllamaProvider;
