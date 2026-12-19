import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { OllamaProvider } from '../src/providers/OllamaProvider.js';
import { OpenAIProvider } from '../src/providers/OpenAIProvider.js';
import { createAIProvider } from '../src/providers/providerFactory.js';

test('providerFactory creates OllamaProvider by default without requiring OpenAI credentials', () => {
  const provider = createAIProvider('ollama', {
    baseUrl: 'http://127.0.0.1:11434',
    model: 'qwen3:4b',
  });
  assert.equal(provider.name, 'ollama');
  assert.equal(provider.defaultModel, 'qwen3:4b');
  assert.ok(provider instanceof OllamaProvider);
});

test('providerFactory creates OpenAIProvider when selected', () => {
  const provider = createAIProvider('openai', {
    apiKey: 'sk-test-123',
    model: 'gpt-4o-mini',
  });
  assert.equal(provider.name, 'openai');
  assert.ok(provider instanceof OpenAIProvider);
});

test('OllamaProvider.chat normalizes text, toolCalls, and usage', async () => {
  const mockHttp = {
    async post(url, payload) {
      assert.equal(url, '/api/chat');
      assert.equal(payload.stream, false);
      return {
        data: {
          model: 'qwen3:4b',
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                function: {
                  name: 'searchProducts',
                  arguments: { query: 'headphones' },
                },
              },
            ],
          },
          prompt_eval_count: 42,
          eval_count: 15,
          done_reason: 'stop',
        },
      };
    },
  };

  const provider = new OllamaProvider({
    baseUrl: 'http://127.0.0.1:11434',
    model: 'qwen3:4b',
    httpClient: mockHttp,
  });

  const result = await provider.chat({
    messages: [{ role: 'user', content: 'Find headphones' }],
    tools: [{ name: 'searchProducts', description: 'Search', parameters: { type: 'object' } }],
  });

  assert.equal(result.provider, 'ollama');
  assert.equal(result.model, 'qwen3:4b');
  assert.equal(result.toolCalls.length, 1);
  assert.equal(result.toolCalls[0].name, 'searchProducts');
  assert.deepEqual(result.toolCalls[0].arguments, { query: 'headphones' });
  assert.equal(result.usage.totalTokens, 57);
});

test('OllamaProvider.streamChat yields normalized content and done events', async () => {
  const ndjson = [
    JSON.stringify({ model: 'qwen3:4b', message: { content: 'Hello ' }, done: false }),
    JSON.stringify({ model: 'qwen3:4b', message: { content: 'world!' }, done: false }),
    JSON.stringify({
      model: 'qwen3:4b',
      message: { content: '' },
      done: true,
      prompt_eval_count: 10,
      eval_count: 5,
      done_reason: 'stop',
    }),
  ].join('\n');

  const mockHttp = {
    async post() {
      return { data: Readable.from([Buffer.from(ndjson, 'utf8')]) };
    },
  };

  const provider = new OllamaProvider({ httpClient: mockHttp });
  const events = [];
  for await (const ev of provider.streamChat({
    messages: [{ role: 'user', content: 'Hi' }],
  })) {
    events.push(ev);
  }

  assert.deepEqual(
    events.map((e) => e.type),
    ['content', 'content', 'done']
  );
  assert.equal(events[0].delta, 'Hello ');
  assert.equal(events[1].delta, 'world!');
  assert.equal(events[2].usage.totalTokens, 15);
});

test('OllamaProvider throws ServiceUnavailableError when unreachable', async () => {
  const mockHttp = {
    async post() {
      const err = new Error('connect ECONNREFUSED');
      err.code = 'ECONNREFUSED';
      throw err;
    },
  };

  const provider = new OllamaProvider({ httpClient: mockHttp });
  await assert.rejects(
    () => provider.chat({ messages: [{ role: 'user', content: 'Hi' }] }),
    (err) => err.statusCode === 503 && err.code === 'SERVICE_UNAVAILABLE'
  );
});

test('OllamaProvider maps CHAT_TIMEOUT abort to 504 GatewayTimeoutError', async () => {
  const ac = new AbortController();
  const mockHttp = {
    async post() {
      ac.abort('CHAT_TIMEOUT');
      const err = new Error('canceled');
      err.code = 'ERR_CANCELED';
      err.name = 'CanceledError';
      throw err;
    },
  };

  const provider = new OllamaProvider({ httpClient: mockHttp });
  await assert.rejects(
    () => provider.chat({ messages: [{ role: 'user', content: 'Hi' }], signal: ac.signal }),
    (err) => err.statusCode === 504 && err.code === 'GATEWAY_TIMEOUT'
  );
});

test('OllamaProvider maps CLIENT_DISCONNECTED abort to 499 ClientClosedError', async () => {
  const ac = new AbortController();
  const mockHttp = {
    async post() {
      ac.abort('CLIENT_DISCONNECTED');
      const err = new Error('canceled');
      err.code = 'ERR_CANCELED';
      err.name = 'CanceledError';
      throw err;
    },
  };

  const provider = new OllamaProvider({ httpClient: mockHttp });
  await assert.rejects(
    () => provider.chat({ messages: [{ role: 'user', content: 'Hi' }], signal: ac.signal }),
    (err) => err.statusCode === 499 && err.code === 'CLIENT_CLOSED_REQUEST'
  );
});
