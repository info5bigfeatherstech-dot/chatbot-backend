import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import express from 'express';
import { createApp } from '../src/app.js';
import { chatService } from '../src/services/chat.service.js';
import {
  getOrCreateConversation,
  verifyConversationOwnership,
} from '../src/services/conversation.service.js';
import { Conversation } from '../src/models/Conversation.js';
import { ChatbotCustomer } from '../src/models/ChatbotCustomer.js';
import { createRateLimiter } from '../src/middleware/rateLimit.middleware.js';

test('POST /api/chat/message rejects empty message with 400', async () => {
  const app = createApp();
  const res = await request(app).post('/api/chat/message').send({ message: '   ' });
  assert.equal(res.status, 400);
  assert.equal(res.body.success, false);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
});

test('POST /api/chat/message returns assistant response for valid request', async (t) => {
  const stub = t.mock.method(chatService, 'processMessage', async ({ message }) => ({
    conversationId: 'conv_test_1',
    requestId: 'req_1',
    message: { role: 'assistant', content: `Echo: ${message}` },
    provider: 'ollama',
    model: 'qwen3:4b',
    usage: { promptTokens: 5, completionTokens: 5, totalTokens: 10 },
    toolCallsCount: 0,
    latencyMs: 25,
  }));

  const app = createApp();
  const res = await request(app).post('/api/chat/message').send({ message: 'Hello!' });

  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.conversationId, 'conv_test_1');
  assert.equal(res.body.data.message.content, 'Echo: Hello!');
  assert.equal(stub.mock.callCount(), 1);
});

test('POST /api/shopmate/chat alias routes to chat message handler', async (t) => {
  t.mock.method(chatService, 'processMessage', async ({ message }) => ({
    conversationId: 'conv_shopmate_1',
    requestId: 'req_sm_1',
    message: { role: 'assistant', content: `Shopmate: ${message}` },
    provider: 'ollama',
    model: 'qwen3:4b',
    usage: { promptTokens: 5, completionTokens: 5, totalTokens: 10 },
    toolCallsCount: 0,
    latencyMs: 20,
  }));

  const app = createApp();
  const res = await request(app).post('/api/shopmate/chat').send({ message: 'Hi shopmate' });

  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.message, 'Shopmate: Hi shopmate');
  assert.equal(res.body.sessionId, 'conv_shopmate_1');
});

test('POST /api/chat/stream emits SSE events (message_start, content, message_end)', async (t) => {
  t.mock.method(chatService, 'streamMessage', async ({ onEvent }) => {
    onEvent('message_start', { conversationId: 'conv_sse_1', requestId: 'req_sse' });
    onEvent('content', { delta: 'Hi ' });
    onEvent('content', { delta: 'there!' });
    onEvent('message_end', { conversationId: 'conv_sse_1', requestId: 'req_sse' });
  });

  const app = createApp();
  const res = await request(app).post('/api/chat/stream').send({ message: 'Hello stream' });

  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /text\/event-stream/);
  assert.match(res.text, /event: message_start/);
  assert.match(res.text, /event: content/);
  assert.match(res.text, /"delta":"Hi "/);
  assert.match(res.text, /event: message_end/);
});

test('verifyConversationOwnership blocks access from another customer', () => {
  assert.throws(
    () =>
      verifyConversationOwnership(
        { externalCustomerId: 'cust_owner', sessionId: 'sess_1' },
        { externalCustomerId: 'cust_other', sessionId: 'sess_1' }
      ),
    (err) => err.statusCode === 403 && err.code === 'FORBIDDEN'
  );
});

test('Rate limiter returns 429 when request limit is exceeded', async () => {
  const testApp = express();
  testApp.use(createRateLimiter({ windowMs: 60000, max: 2, keyPrefix: 'test-rl' }));
  testApp.get('/ping', (_req, res) => res.json({ ok: true }));

  const r1 = await request(testApp).get('/ping');
  const r2 = await request(testApp).get('/ping');
  const r3 = await request(testApp).get('/ping');

  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(r3.status, 429);
  assert.equal(r3.body.error.code, 'RATE_LIMIT_EXCEEDED');
});

test('POST /api/shopmate/init rejects unsupported language with 400', async () => {
  const app = createApp();
  const res = await request(app).post('/api/shopmate/init').send({ language: 'fr' });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
});

test('POST /api/shopmate/init initializes hi-en conversation in Roman Hinglish without calling AI', async (t) => {
  t.mock.method(ChatbotCustomer, 'findOneAndUpdate', async () => null);
  t.mock.method(Conversation, 'create', async (doc) => ({
    ...doc,
    toObject: () => doc,
  }));

  const app = createApp();
  const res = await request(app).post('/api/shopmate/init').send({ language: 'hi-en' });

  assert.equal(res.status, 201);
  assert.equal(res.body.success, true);
  assert.equal(res.body.language, 'hi-en');
  assert.ok(res.body.sessionId);
  assert.ok(res.body.welcomeMessage);
  // Ensure no Devanagari script characters are used
  assert.equal(/[\u0900-\u097F]/.test(res.body.welcomeMessage), false);
});

test('getOrCreateConversation requires language for new conversations', async (t) => {
  t.mock.method(ChatbotCustomer, 'findOneAndUpdate', async () => null);
  await assert.rejects(
    () => getOrCreateConversation({ initialMessage: 'Hello', language: null }),
    (err) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR'
  );
});
