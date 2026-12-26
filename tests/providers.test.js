import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { GeminiProvider } from '../src/providers/GeminiProvider.js';
import { GroqProvider } from '../src/providers/GroqProvider.js';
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


test('providerFactory creates GroqProvider when selected', () => {
  const provider = createAIProvider('groq', {
    apiKey: 'gsk_test_123',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile',
  });
  assert.equal(provider.name, 'groq');
  assert.equal(provider.defaultModel, 'llama-3.3-70b-versatile');
  assert.ok(provider instanceof GroqProvider);
});

test('GroqProvider.chat normalizes text, toolCalls, and usage', async () => {
  const mockClient = {
    chat: {
      completions: {
        async create(payload) {
          assert.equal(payload.model, 'llama-3.3-70b-versatile');
          assert.equal(payload.tool_choice, 'auto');
          return {
            model: 'llama-3.3-70b-versatile',
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    {
                      id: 'call_groq_1',
                      type: 'function',
                      function: {
                        name: 'searchProducts',
                        arguments: JSON.stringify({ query: 'kurti', maxPrice: 1000 }),
                      },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
            usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
          };
        },
      },
    },
  };

  const provider = new GroqProvider({
    apiKey: 'gsk_test_123',
    model: 'llama-3.3-70b-versatile',
    client: mockClient,
  });

  const result = await provider.chat({
    messages: [{ role: 'user', content: 'Show kurti under 1000' }],
    tools: [{ name: 'searchProducts', description: 'Search', parameters: { type: 'object' } }],
  });

  assert.equal(result.provider, 'groq');
  assert.equal(result.toolCalls.length, 1);
  assert.equal(result.toolCalls[0].name, 'searchProducts');
  assert.deepEqual(result.toolCalls[0].arguments, { query: 'kurti', maxPrice: 1000 });
  assert.equal(result.usage.totalTokens, 18);
});

test('GroqProvider.streamChat yields progressive content and tool_calls', async () => {
  const mockClient = {
    chat: {
      completions: {
        async create() {
          async function* gen() {
            yield { choices: [{ delta: { content: 'Namaste! ' } }] };
            yield { choices: [{ delta: { content: 'Kaise madad karoon?' } }] };
            yield {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: 'call_1', function: { name: 'getMyCart', arguments: '{}' } },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
              x_groq: { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
            };
          }
          return gen();
        },
      },
    },
  };

  const provider = new GroqProvider({
    apiKey: 'gsk_test_123',
    model: 'llama-3.3-70b-versatile',
    client: mockClient,
  });

  const events = [];
  for await (const ev of provider.streamChat({
    messages: [{ role: 'user', content: 'hi' }],
  })) {
    events.push(ev);
  }

  assert.deepEqual(
    events.filter((e) => e.type === 'content').map((e) => e.delta),
    ['Namaste! ', 'Kaise madad karoon?']
  );
  const toolEvent = events.find((e) => e.type === 'tool_calls');
  assert.equal(toolEvent.toolCalls[0].name, 'getMyCart');
  const doneEvent = events.find((e) => e.type === 'done');
  assert.equal(doneEvent.provider, 'groq');
  assert.equal(doneEvent.usage.totalTokens, 15);
});


test('providerFactory creates GeminiProvider when selected', () => {
  const provider = createAIProvider('gemini', {
    apiKey: 'AIza_test_123',
    model: 'gemini-3.5-flash',
  });
  assert.equal(provider.name, 'gemini');
  assert.equal(provider.defaultModel, 'gemini-3.5-flash');
  assert.ok(provider instanceof GeminiProvider);
});

test('GeminiProvider.chat normalizes text, toolCalls, and usage', async () => {
  const mockClient = {
    models: {
      async generateContent(params) {
        assert.equal(params.model, 'gemini-3.5-flash');
        return {
          candidates: [
            {
              content: {
                parts: [
                  {
                    functionCall: {
                      name: 'searchProducts',
                      args: { query: 'earrings', maxPrice: 500 },
                    },
                  },
                ],
              },
            },
          ],
          usageMetadata: {
            promptTokenCount: 20,
            candidatesTokenCount: 10,
            totalTokenCount: 30,
          },
        };
      },
    },
  };

  const provider = new GeminiProvider({
    apiKey: 'AIza_test_123',
    model: 'gemini-3.5-flash',
    client: mockClient,
  });

  const result = await provider.chat({
    messages: [{ role: 'user', content: 'Show earrings under 500' }],
    tools: [{ name: 'searchProducts', description: 'Search', parameters: { type: 'object' } }],
  });

  assert.equal(result.provider, 'gemini');
  assert.equal(result.toolCalls.length, 1);
  assert.equal(result.toolCalls[0].name, 'searchProducts');
  assert.deepEqual(result.toolCalls[0].arguments, { query: 'earrings', maxPrice: 500 });
  assert.equal(result.usage.totalTokens, 30);
});

test('GeminiProvider.streamChat yields progressive content and tool_calls', async () => {
  const mockClient = {
    models: {
      async generateContentStream() {
        async function* gen() {
          yield {
            candidates: [{ content: { parts: [{ text: 'Namaste! ' }] } }],
          };
          yield {
            candidates: [
              {
                content: {
                  parts: [
                    { text: 'Yeh rahe earrings.' },
                    { functionCall: { name: 'getMyCart', args: {} } },
                  ],
                },
              },
            ],
            usageMetadata: {
              promptTokenCount: 14,
              candidatesTokenCount: 8,
              totalTokenCount: 22,
            },
          };
        }
        return gen();
      },
    },
  };

  const provider = new GeminiProvider({
    apiKey: 'AIza_test_123',
    model: 'gemini-3.5-flash',
    client: mockClient,
  });

  const events = [];
  for await (const ev of provider.streamChat({
    messages: [{ role: 'user', content: 'hi' }],
  })) {
    events.push(ev);
  }

  assert.deepEqual(
    events.filter((e) => e.type === 'content').map((e) => e.delta),
    ['Namaste! ', 'Yeh rahe earrings.']
  );
  const toolEvent = events.find((e) => e.type === 'tool_calls');
  assert.equal(toolEvent.toolCalls[0].name, 'getMyCart');
  const doneEvent = events.find((e) => e.type === 'done');
  assert.equal(doneEvent.provider, 'gemini');
  assert.equal(doneEvent.usage.totalTokens, 22);
});
