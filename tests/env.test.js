import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEnv } from '../src/config/env.js';

const baseEnv = {
  NODE_ENV: 'test',
  PORT: '5001',
  AI_PROVIDER: 'ollama',
  OLLAMA_BASE_URL: 'http://127.0.0.1:11434',
  OLLAMA_MODEL: 'qwen3:4b',
  CHATBOT_MONGODB_URI: 'mongodb://127.0.0.1:27017',
  CHATBOT_DB_NAME: 'chatbot_db',
  REDIS_ENABLED: 'true',
  CACHE_ENABLED: 'false',
  JWT_SECRET: 'test-secret-with-at-least-16-chars',
};

test('loadEnv validates and coerces numeric and boolean values for Ollama without OpenAI key', () => {
  const parsed = loadEnv(baseEnv);
  assert.equal(parsed.PORT, 5001);
  assert.equal(parsed.AI_PROVIDER, 'ollama');
  assert.equal(parsed.REDIS_ENABLED, true);
  assert.equal(parsed.CACHE_ENABLED, false);
  assert.equal(parsed.OPENAI_API_KEY, '');
});

test('loadEnv fails fast when AI_PROVIDER=openai and OPENAI_API_KEY is missing', () => {
  assert.throws(
    () => loadEnv({ ...baseEnv, AI_PROVIDER: 'openai', OPENAI_API_KEY: '', OPENAI_MODEL: 'gpt-4o-mini' }),
    /OPENAI_API_KEY is required/
  );
});

test('loadEnv fails fast when URI database name conflicts with CHATBOT_DB_NAME', () => {
  assert.throws(
    () =>
      loadEnv({
        ...baseEnv,
        CHATBOT_MONGODB_URI: 'mongodb://127.0.0.1:27017/other_db',
        CHATBOT_DB_NAME: 'chatbot_db',
      }),
    /Database name conflict/
  );
});

test('loadEnv fails fast when JWT_SECRET is too short', () => {
  assert.throws(
    () => loadEnv({ ...baseEnv, JWT_SECRET: 'short' }),
    /JWT_SECRET/
  );
});
