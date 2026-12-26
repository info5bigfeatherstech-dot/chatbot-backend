import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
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

function sanitizeGeminiSchema(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(sanitizeGeminiSchema);

  const out = { ...schema };
  if (Array.isArray(out.type)) {
    const nonNull = out.type.filter((t) => t !== 'null');
    out.type = nonNull[0] || 'string';
    if (out.type.includes('null') || schema.type.includes('null')) {
      out.nullable = true;
    }
  }
  if (out.properties && typeof out.properties === 'object') {
    const nextProps = {};
    for (const [k, v] of Object.entries(out.properties)) {
      nextProps[k] = sanitizeGeminiSchema(v);
    }
    out.properties = nextProps;
  }
  if (out.items) {
    out.items = sanitizeGeminiSchema(out.items);
  }
  return out;
}

function toGeminiContents(messages = []) {
  const systemParts = [];
  const contents = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      if (msg.content) systemParts.push(String(msg.content));
      continue;
    }

    if (msg.role === 'user') {
      contents.push({
        role: 'user',
        parts: [{ text: String(msg.content ?? '') }],
      });
      continue;
    }

    if (msg.role === 'assistant') {
      const parts = [];
      if (msg.content) {
        parts.push({ text: String(msg.content) });
      }
      if (Array.isArray(msg.toolCalls) && msg.toolCalls.length > 0) {
        for (const tc of msg.toolCalls) {
          parts.push({
            functionCall: {
              name: tc.name,
              args: tc.arguments || {},
            },
            ...(tc.thoughtSignature ? { thoughtSignature: tc.thoughtSignature } : {}),
          });
        }
      }
      if (parts.length > 0) {
        contents.push({ role: 'model', parts });
      }
      continue;
    }

    if (msg.role === 'tool') {
      let parsedResponse = {};
      try {
        parsedResponse =
          typeof msg.content === 'string' ? JSON.parse(msg.content) : msg.content || {};
      } catch {
        parsedResponse = { result: String(msg.content ?? '') };
      }
      contents.push({
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: msg.name || 'tool',
              response: parsedResponse,
            },
          },
        ],
      });
    }
  }

  return {
    systemInstruction: systemParts.length > 0 ? systemParts.join('\n\n') : undefined,
    contents,
  };
}

function toGeminiTools(tools = []) {
  if (!Array.isArray(tools) || tools.length === 0) return undefined;
  return [
    {
      functionDeclarations: tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: sanitizeGeminiSchema(tool.parameters),
      })),
    },
  ];
}

function extractUsage(usageMetadata) {
  return {
    promptTokens: Number(usageMetadata?.promptTokenCount || 0),
    completionTokens: Number(usageMetadata?.candidatesTokenCount || 0),
    totalTokens: Number(usageMetadata?.totalTokenCount || 0),
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class GeminiProvider extends AIProvider {
  constructor({
    apiKey,
    model = 'gemini-3.5-flash',
    timeoutMs = 60000,
    client = null,
  } = {}) {
    super();
    this.apiKey = apiKey || '';
    this.model = model || 'gemini-3.5-flash';
    this.timeoutMs = timeoutMs;
    this.client = client || new GoogleGenAI({ apiKey: this.apiKey || 'missing-key' });
  }

  get name() {
    return 'gemini';
  }

  get defaultModel() {
    return this.model;
  }

  _ensureConfigured() {
    if (!this.apiKey || this.apiKey === 'your_google_ai_studio_api_key') {
      throw new ServiceUnavailableError('GEMINI_API_KEY is not configured');
    }
    if (!this.model) {
      throw new ServiceUnavailableError('GEMINI_MODEL is not configured');
    }
  }

  _handleError(err, signal = null, context = {}) {
    const status = err?.status || err?.statusCode || err?.response?.status || null;
    const rawMsg = err?.message || 'Gemini request failed';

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
      'Gemini provider error'
    );

    if (
      err?.name === 'AbortError' ||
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

    if (status === 401 || status === 403 || /API_KEY_INVALID|API key not valid/i.test(rawMsg)) {
      throw new ExternalServiceError('Invalid or unauthorized Gemini API key', 502, {
        provider: this.name,
        upstreamStatus: status || 401,
      });
    }

    if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(rawMsg)) {
      throw new RateLimitError('Gemini rate limit or quota exceeded. Please try again shortly.');
    }

    if (status === 400 || status === 404 || status === 422 || /not found|INVALID_ARGUMENT/i.test(rawMsg)) {
      throw new ValidationError(`Gemini model or request error: ${rawMsg}`, {
        provider: this.name,
        upstreamStatus: status || 400,
      });
    }

    if (status === 408 || err?.code === 'ETIMEDOUT' || err?.code === 'ECONNABORTED') {
      throw new GatewayTimeoutError('Gemini request timed out', {
        provider: this.name,
      });
    }

    if (status === 503 || err?.code === 'ECONNREFUSED' || err?.code === 'ENOTFOUND') {
      throw new ServiceUnavailableError('Gemini provider is currently unavailable', {
        provider: this.name,
      });
    }

    throw new ExternalServiceError(`Gemini error: ${rawMsg}`, 502, {
      provider: this.name,
      upstreamStatus: status || 502,
    });
  }

  async _withRetry(fn, signal) {
    const maxRetries = 2;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      try {
        return await fn();
      } catch (err) {
        if (signal?.aborted || attempt === maxRetries) throw err;
        const status = err?.status || err?.statusCode;
        const retryable = status === 429 || status === 503;
        if (!retryable) throw err;
        await sleep(300 * 2 ** attempt);
      }
    }
  }

  async chat({ messages, tools, model, temperature, maxTokens, signal }) {
    this._ensureConfigured();

    const targetModel = model || this.model;
    const { systemInstruction, contents } = toGeminiContents(messages);
    const geminiTools = toGeminiTools(tools);
    const config = {
      ...(systemInstruction ? { systemInstruction } : {}),
      ...(geminiTools ? { tools: geminiTools } : {}),
      ...(typeof temperature === 'number' ? { temperature } : {}),
      ...(typeof maxTokens === 'number' ? { maxOutputTokens: maxTokens } : {}),
      ...(signal ? { abortSignal: signal } : {}),
    };

    const reqStart = Date.now();
    try {
      const response = await this._withRetry(
        () =>
          this.client.models.generateContent({
            model: targetModel,
            contents,
            config,
          }),
        signal
      );

      const candidate = response?.candidates?.[0] || {};
      const parts = candidate?.content?.parts || [];
      let content = '';
      const toolCalls = [];

      for (const part of parts) {
        if (typeof part.text === 'string') content += part.text;
        if (part.functionCall?.name) {
          toolCalls.push({
            id: `call_${crypto.randomUUID()}`,
            name: part.functionCall.name,
            arguments: part.functionCall.args || {},
            ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}),
          });
        }
      }

      const usage = extractUsage(response?.usageMetadata);

      logger.debug(
        {
          provider: this.name,
          model: targetModel,
          durationMs: Date.now() - reqStart,
          toolCallsCount: toolCalls.length,
        },
        'Gemini chat completed'
      );

      return {
        content,
        toolCalls,
        usage,
        model: targetModel,
        provider: this.name,
        finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
      };
    } catch (err) {
      this._handleError(err, signal, { stage: 'chat', model: targetModel, startTime: reqStart });
    }
  }

  async *streamChat({ messages, tools, model, temperature, maxTokens, signal }) {
    this._ensureConfigured();

    const targetModel = model || this.model;
    const { systemInstruction, contents } = toGeminiContents(messages);
    const geminiTools = toGeminiTools(tools);
    const config = {
      ...(systemInstruction ? { systemInstruction } : {}),
      ...(geminiTools ? { tools: geminiTools } : {}),
      ...(typeof temperature === 'number' ? { temperature } : {}),
      ...(typeof maxTokens === 'number' ? { maxOutputTokens: maxTokens } : {}),
      ...(signal ? { abortSignal: signal } : {}),
    };

    const reqStart = Date.now();
    let firstTokenAt = null;
    const toolCalls = [];
    let usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

    try {
      const stream = await this._withRetry(
        () =>
          this.client.models.generateContentStream({
            model: targetModel,
            contents,
            config,
          }),
        signal
      );

      for await (const chunk of stream) {
        if (signal?.aborted) {
          this._handleError(new Error('Aborted'), signal, {
            stage: 'streamChat',
            model: targetModel,
            startTime: reqStart,
          });
        }

        if (chunk?.usageMetadata) {
          usage = extractUsage(chunk.usageMetadata);
        }

        const parts = chunk?.candidates?.[0]?.content?.parts || [];
        for (const part of parts) {
          if (typeof part.text === 'string' && part.text.length > 0) {
            if (firstTokenAt === null) firstTokenAt = Date.now();
            yield { type: 'content', delta: part.text };
          }
          if (part.functionCall?.name) {
            toolCalls.push({
              id: `call_${crypto.randomUUID()}`,
              name: part.functionCall.name,
              arguments: part.functionCall.args || {},
              ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}),
            });
          }
        }
      }

      if (toolCalls.length > 0) {
        yield { type: 'tool_calls', toolCalls };
      }

      logger.debug(
        {
          provider: this.name,
          model: targetModel,
          timeToFirstTokenMs: firstTokenAt ? firstTokenAt - reqStart : null,
          totalGenerationMs: Date.now() - reqStart,
          toolCallsCount: toolCalls.length,
        },
        'Gemini streamChat completed'
      );

      yield {
        type: 'done',
        usage,
        model: targetModel,
        provider: this.name,
        finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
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

export default GeminiProvider;
