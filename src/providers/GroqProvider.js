import crypto from 'node:crypto';
import Groq from 'groq-sdk';
import { AIProvider } from './interfaces/AIProvider.js';
import {
  ClientClosedError,
  ExternalServiceError,
  GatewayTimeoutError,
  RateLimitError,
  ServiceUnavailableError,
  ValidationError,
} from '../utils/errors.js';
import { logger } from '../utils/logger.js';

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

function toGroqMessages(messages = []) {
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

function toGroqTools(tools = []) {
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

export class GroqProvider extends AIProvider {
  constructor({
    apiKey,
    baseUrl = 'https://api.groq.com/openai/v1',
    model = 'llama-3.3-70b-versatile',
    timeoutMs = 60000,
    client = null,
  } = {}) {
    super();
    this.apiKey = apiKey || '';
    this.baseUrl = (baseUrl || 'https://api.groq.com/openai/v1').replace(/\/+$/, '');
    this.model = model || 'llama-3.3-70b-versatile';
    this.timeoutMs = timeoutMs;
    const sdkBaseUrl = this.baseUrl.replace(/\/openai\/v1$/, '');
    this.client =
      client ||
      new Groq({
        apiKey: this.apiKey || 'missing-key',
        baseURL: sdkBaseUrl,
        timeout: this.timeoutMs,
      });
  }

  get name() {
    return 'groq';
  }

  get defaultModel() {
    return this.model;
  }

  _ensureConfigured() {
    if (!this.apiKey || this.apiKey === 'your_actual_api_key') {
      throw new ServiceUnavailableError('GROQ_API_KEY is not configured');
    }
    if (!this.model) {
      throw new ServiceUnavailableError('GROQ_MODEL is not configured');
    }
  }

  _handleError(err, signal = null, context = {}) {
    const status = err?.status || err?.response?.status || null;
    const rawMsg = err?.error?.message || err?.message || 'Groq request failed';

    logger.error(
      {
        provider: this.name,
        model: context.model || this.model,
        errorStage: context.stage || 'unknown',
        upstreamStatus: status,
        originalMessage: rawMsg,
        durationMs: context.startTime ? Date.now() - context.startTime : null,
        stack: err?.stack,
      },
      'Groq provider error'
    );

    if (
      err?.name === 'AbortError' ||
      err?.name === 'APIUserAbortError' ||
      err?.code === 'ERR_CANCELED' ||
      signal?.aborted
    ) {
      if (signal?.reason === 'CLIENT_DISCONNECTED') {
        throw new ClientClosedError('Client disconnected during AI generation', {
          provider: this.name,
        });
      }
      if (signal?.reason === 'CHAT_TIMEOUT') {
        throw new GatewayTimeoutError('AI generation timed out', {
          provider: this.name,
        });
      }
      throw err;
    }

    if (status === 401 || status === 403) {
      throw new ExternalServiceError('Invalid or unauthorized Groq API key', 502, {
        provider: this.name,
        upstreamStatus: status,
      });
    }

    if (status === 429) {
      throw new RateLimitError('Groq rate limit or free-tier quota exceeded. Please try again shortly.');
    }

    if (status === 400 || status === 404 || status === 422) {
      throw new ValidationError(`Groq model or request error: ${rawMsg}`, {
        provider: this.name,
        upstreamStatus: status,
      });
    }

    if (status === 408 || err?.code === 'ETIMEDOUT' || err?.code === 'ECONNABORTED') {
      throw new GatewayTimeoutError('Groq request timed out', {
        provider: this.name,
      });
    }

    if (status === 503 || err?.code === 'ECONNREFUSED' || err?.code === 'ENOTFOUND') {
      throw new ServiceUnavailableError('Groq provider is currently unavailable', {
        provider: this.name,
      });
    }

    throw new ExternalServiceError(`Groq error: ${rawMsg}`, 502, {
      provider: this.name,
      upstreamStatus: status || 502,
    });
  }

  async chat({ messages, tools, model, temperature, maxTokens, signal }) {
    this._ensureConfigured();

    const targetModel = model || this.model;
    const groqTools = toGroqTools(tools);
    const payload = {
      model: targetModel,
      messages: toGroqMessages(messages),
      ...(groqTools ? { tools: groqTools, tool_choice: 'auto' } : {}),
      ...(typeof temperature === 'number' ? { temperature } : {}),
      ...(typeof maxTokens === 'number' ? { max_tokens: maxTokens } : {}),
    };

    const reqStart = Date.now();
    try {
      const data = await this.client.chat.completions.create(payload, {
        signal,
        timeout: this.timeoutMs,
      });

      const choice = data?.choices?.[0] || {};
      const message = choice.message || {};
      const toolCalls = (message.tool_calls || [])
        .filter((tc) => tc?.function?.name)
        .map((tc) => ({
          id: tc.id || `call_${crypto.randomUUID()}`,
          name: tc.function.name,
          arguments: parseToolArguments(tc.function.arguments),
        }));

      logger.debug(
        {
          provider: this.name,
          model: data?.model || targetModel,
          durationMs: Date.now() - reqStart,
          toolCallsCount: toolCalls.length,
        },
        'Groq chat completed'
      );

      return {
        content: message.content || '',
        toolCalls,
        usage: {
          promptTokens: Number(data?.usage?.prompt_tokens || 0),
          completionTokens: Number(data?.usage?.completion_tokens || 0),
          totalTokens: Number(data?.usage?.total_tokens || 0),
        },
        model: data?.model || targetModel,
        provider: this.name,
        finishReason: choice.finish_reason || 'stop',
      };
    } catch (err) {
      this._handleError(err, signal, { stage: 'chat', model: targetModel, startTime: reqStart });
    }
  }

  async *streamChat({ messages, tools, model, temperature, maxTokens, signal }) {
    this._ensureConfigured();

    const targetModel = model || this.model;
    const groqTools = toGroqTools(tools);
    const payload = {
      model: targetModel,
      messages: toGroqMessages(messages),
      stream: true,
      ...(groqTools ? { tools: groqTools, tool_choice: 'auto' } : {}),
      ...(typeof temperature === 'number' ? { temperature } : {}),
      ...(typeof maxTokens === 'number' ? { max_tokens: maxTokens } : {}),
    };

    const reqStart = Date.now();
    let firstTokenAt = null;
    const toolCallMap = new Map();
    let finishReason = 'stop';
    let resolvedModel = targetModel;
    let usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

    try {
      const stream = await this.client.chat.completions.create(payload, {
        signal,
        timeout: this.timeoutMs,
      });

      for await (const chunk of stream) {
        if (signal?.aborted) {
          this._handleError(new Error('Aborted'), signal, {
            stage: 'streamChat',
            model: targetModel,
            startTime: reqStart,
          });
        }

        if (chunk?.model) {
          resolvedModel = chunk.model;
        }

        const chunkUsage = chunk?.usage || chunk?.x_groq?.usage;
        if (chunkUsage) {
          usage = {
            promptTokens: Number(chunkUsage.prompt_tokens || 0),
            completionTokens: Number(chunkUsage.completion_tokens || 0),
            totalTokens: Number(chunkUsage.total_tokens || 0),
          };
        }

        const choice = chunk?.choices?.[0];
        if (!choice) continue;

        if (choice.finish_reason) {
          finishReason = choice.finish_reason;
        }

        const delta = choice.delta;
        if (!delta) continue;

        if (typeof delta.content === 'string' && delta.content.length > 0) {
          if (firstTokenAt === null) {
            firstTokenAt = Date.now();
          }
          yield { type: 'content', delta: delta.content };
        }

        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            if (!toolCallMap.has(idx)) {
              toolCallMap.set(idx, {
                id: tc.id || `call_${crypto.randomUUID()}`,
                name: tc.function?.name || '',
                argumentsText: tc.function?.arguments || '',
              });
            } else {
              const existing = toolCallMap.get(idx);
              if (tc.id) existing.id = tc.id;
              if (tc.function?.name) existing.name += tc.function.name;
              if (tc.function?.arguments) existing.argumentsText += tc.function.arguments;
            }
          }
        }
      }

      const toolCalls = Array.from(toolCallMap.values())
        .filter((tc) => tc.name)
        .map((tc) => ({
          id: tc.id,
          name: tc.name,
          arguments: parseToolArguments(tc.argumentsText),
        }));

      if (toolCalls.length > 0) {
        yield { type: 'tool_calls', toolCalls };
      }

      logger.debug(
        {
          provider: this.name,
          model: resolvedModel,
          timeToFirstTokenMs: firstTokenAt ? firstTokenAt - reqStart : null,
          totalGenerationMs: Date.now() - reqStart,
          toolCallsCount: toolCalls.length,
        },
        'Groq streamChat completed'
      );

      yield {
        type: 'done',
        usage,
        model: resolvedModel,
        provider: this.name,
        finishReason,
      };
    } catch (err) {
      this._handleError(err, signal, { stage: 'streamChat', model: targetModel, startTime: reqStart });
    }
  }

  async checkHealth() {
    const start = Date.now();
    try {
      this._ensureConfigured();
      return {
        healthy: true,
        provider: this.name,
        model: this.model,
        latencyMs: Date.now() - start,
        details: { baseUrl: this.baseUrl },
      };
    } catch (err) {
      return {
        healthy: false,
        provider: this.name,
        model: this.model,
        latencyMs: Date.now() - start,
        details: { error: err.message },
      };
    }
  }
}

export default GroqProvider;
