import crypto from 'node:crypto';
import axios from 'axios';
import { AIProvider } from './interfaces/AIProvider.js';
import { ExternalServiceError, ServiceUnavailableError } from '../utils/errors.js';

function parseArguments(rawArgs) {
  if (!rawArgs) return {};
  if (typeof rawArgs === 'object') return rawArgs;
  try {
    return JSON.parse(rawArgs);
  } catch {
    return {};
  }
}

function toOpenAIMessages(messages = []) {
  return messages.map((msg) => {
    const base = {
      role: msg.role,
      content: msg.content ?? '',
    };

    if (msg.role === 'assistant' && Array.isArray(msg.toolCalls) && msg.toolCalls.length > 0) {
      base.tool_calls = msg.toolCalls.map((tc) => ({
        id: tc.id,
        type: 'function',
        function: {
          name: tc.name,
          arguments: JSON.stringify(tc.arguments || {}),
        },
      }));
    }

    if (msg.role === 'tool') {
      base.tool_call_id = msg.toolCallId;
      if (msg.name) base.name = msg.name;
    }

    return base;
  });
}

function toOpenAITools(tools = []) {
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

/**
 * OpenAI Provider Adapter Boundary.
 * Configured via OPENAI_API_KEY and OPENAI_MODEL when AI_PROVIDER=openai.
 * Never invoked or required when AI_PROVIDER=ollama.
 */
export class OpenAIProvider extends AIProvider {
  constructor({ apiKey, model, timeoutMs = 60000, baseUrl = 'https://api.openai.com/v1', httpClient = null } = {}) {
    super();
    this.apiKey = apiKey || '';
    this.model = model || '';
    this.timeoutMs = timeoutMs;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.client =
      httpClient ||
      axios.create({
        baseURL: this.baseUrl,
        timeout: this.timeoutMs,
        headers: {
          'Content-Type': 'application/json',
          ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
        },
      });
  }

  get name() {
    return 'openai';
  }

  get defaultModel() {
    return this.model;
  }

  _ensureConfigured() {
    if (!this.apiKey) {
      throw new ServiceUnavailableError('OPENAI_API_KEY is not configured');
    }
    if (!this.model) {
      throw new ServiceUnavailableError('OPENAI_MODEL is not configured');
    }
  }

  async chat({ messages, tools, model, temperature, maxTokens, signal }) {
    this._ensureConfigured();

    const payload = {
      model: model || this.model,
      messages: toOpenAIMessages(messages),
      ...(toOpenAITools(tools) ? { tools: toOpenAITools(tools) } : {}),
      ...(typeof temperature === 'number' ? { temperature } : {}),
      ...(typeof maxTokens === 'number' ? { max_tokens: maxTokens } : {}),
    };

    try {
      const response = await this.client.post('/chat/completions', payload, {
        signal,
        timeout: this.timeoutMs,
      });

      const data = response.data || {};
      const choice = data.choices?.[0] || {};
      const message = choice.message || {};
      const toolCalls = (message.tool_calls || []).map((tc) => ({
        id: tc.id || `call_${crypto.randomUUID()}`,
        name: tc.function?.name,
        arguments: parseArguments(tc.function?.arguments),
      }));

      return {
        content: message.content || '',
        toolCalls,
        usage: {
          promptTokens: Number(data.usage?.prompt_tokens || 0),
          completionTokens: Number(data.usage?.completion_tokens || 0),
          totalTokens: Number(data.usage?.total_tokens || 0),
        },
        model: data.model || payload.model,
        provider: this.name,
        finishReason: choice.finish_reason || 'stop',
      };
    } catch (err) {
      if (err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') throw err;
      const status = err?.response?.status || 502;
      const msg = err?.response?.data?.error?.message || err.message || 'OpenAI request failed';
      throw new ExternalServiceError(`OpenAI error: ${msg}`, status >= 500 ? 502 : status, {
        provider: this.name,
      });
    }
  }

  async *streamChat({ messages, tools, model, temperature, maxTokens, signal }) {
    this._ensureConfigured();

    const payload = {
      model: model || this.model,
      messages: toOpenAIMessages(messages),
      stream: true,
      stream_options: { include_usage: true },
      ...(toOpenAITools(tools) ? { tools: toOpenAITools(tools) } : {}),
      ...(typeof temperature === 'number' ? { temperature } : {}),
      ...(typeof maxTokens === 'number' ? { max_tokens: maxTokens } : {}),
    };

    const response = await this.client.post('/chat/completions', payload, {
      signal,
      timeout: this.timeoutMs,
      responseType: 'stream',
    });

    let buffer = '';
    const toolCallMap = new Map();
    let usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    let finishReason = 'stop';
    let finalModel = payload.model;

    for await (const chunk of response.data) {
      if (signal?.aborted) break;
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const dataStr = trimmed.slice(5).trim();
        if (dataStr === '[DONE]') continue;

        let parsed;
        try {
          parsed = JSON.parse(dataStr);
        } catch {
          continue;
        }

        if (parsed.model) finalModel = parsed.model;
        if (parsed.usage) {
          usage = {
            promptTokens: Number(parsed.usage.prompt_tokens || 0),
            completionTokens: Number(parsed.usage.completion_tokens || 0),
            totalTokens: Number(parsed.usage.total_tokens || 0),
          };
        }

        const choice = parsed.choices?.[0];
        if (!choice) continue;
        if (choice.finish_reason) finishReason = choice.finish_reason;

        const delta = choice.delta || {};
        if (delta.content) {
          yield { type: 'content', delta: delta.content };
        }

        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            const existing = toolCallMap.get(idx) || {
              id: tc.id || `call_${crypto.randomUUID()}`,
              name: '',
              argumentsText: '',
            };
            if (tc.id) existing.id = tc.id;
            if (tc.function?.name) existing.name += tc.function.name;
            if (tc.function?.arguments) existing.argumentsText += tc.function.arguments;
            toolCallMap.set(idx, existing);
          }
        }
      }
    }

    if (toolCallMap.size > 0) {
      const toolCalls = Array.from(toolCallMap.values()).map((tc) => ({
        id: tc.id,
        name: tc.name,
        arguments: parseArguments(tc.argumentsText),
      }));
      yield { type: 'tool_calls', toolCalls };
    }

    yield {
      type: 'done',
      usage,
      model: finalModel,
      provider: this.name,
      finishReason,
    };
  }

  async checkHealth() {
    const start = Date.now();
    if (!this.apiKey || !this.model) {
      return {
        healthy: false,
        provider: this.name,
        model: this.model || 'unconfigured',
        latencyMs: Date.now() - start,
        details: { configured: false },
      };
    }

    try {
      await this.client.get('/models', { timeout: Math.min(this.timeoutMs, 5000) });
      return {
        healthy: true,
        provider: this.name,
        model: this.model,
        latencyMs: Date.now() - start,
        details: { configured: true },
      };
    } catch (err) {
      return {
        healthy: false,
        provider: this.name,
        model: this.model,
        latencyMs: Date.now() - start,
        details: { configured: true, error: err.message },
      };
    }
  }
}

export default OpenAIProvider;
