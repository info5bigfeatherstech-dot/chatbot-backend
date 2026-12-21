import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { Conversation } from '../src/models/Conversation.js';
import { Message } from '../src/models/Message.js';
import { ChatbotCustomer } from '../src/models/ChatbotCustomer.js';
import {
  getConversationDetails,
  persistConversationTurn,
} from '../src/services/conversation.service.js';
import {
  buildRedisSessionKey,
  closeSession,
  createOrRefreshSession,
  getActiveSession,
  openOrRestoreSession,
  requireActiveSession,
  touchSession,
} from '../src/services/session.service.js';
import { CACHE_PREFIX } from '../src/constants/index.js';
import { env } from '../src/config/env.js';
import { ForbiddenError } from '../src/utils/errors.js';

function createMockRedisWithTtl() {
  const store = new Map();
  const ttls = new Map();

  return {
    status: 'ready',
    store,
    ttls,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async set(key, value, mode, ttlSeconds) {
      store.set(key, value);
      if (mode === 'EX' && typeof ttlSeconds === 'number') {
        ttls.set(key, ttlSeconds);
      }
      return 'OK';
    },
    async del(key) {
      const existed = store.delete(key);
      ttls.delete(key);
      return existed ? 1 : 0;
    },
  };
}

test('Conversation and Message schemas define 30-day MongoDB TTL indexes on expiresAt', () => {
  const convIndexes = Conversation.schema.indexes();
  const msgIndexes = Message.schema.indexes();

  const convTtl = convIndexes.find(
    ([fields, opts]) => fields.expiresAt === 1 && opts?.expireAfterSeconds === 0
  );
  const msgTtl = msgIndexes.find(
    ([fields, opts]) => fields.expiresAt === 1 && opts?.expireAfterSeconds === 0
  );

  assert.ok(convTtl, 'Conversation schema must have TTL index on expiresAt');
  assert.ok(msgTtl, 'Message schema must have TTL index on expiresAt');
});

test('persistConversationTurn aligns Conversation and Message expiresAt to 30-day retention', async (t) => {
  const insertedDocs = [];
  let convUpdatePayload = null;
  let msgUpdatePayload = null;

  t.mock.method(Message, 'insertMany', async (docs) => {
    insertedDocs.push(...docs);
    return docs;
  });
  t.mock.method(Conversation, 'updateOne', async (_filter, update) => {
    convUpdatePayload = update;
    return { modifiedCount: 1 };
  });
  t.mock.method(Message, 'updateMany', async (_filter, update) => {
    msgUpdatePayload = update;
    return { modifiedCount: 2 };
  });
  t.mock.method(ChatbotCustomer, 'updateOne', async () => ({ modifiedCount: 1 }));

  const count = await persistConversationTurn({
    conversationId: 'conv_ttl_sync_1',
    requestId: 'req_ttl_1',
    userContent: 'Hello',
    assistantContent: 'Hi there!',
    provider: 'ollama',
    model: 'qwen3.5:4b',
    latencyMs: 120,
    customerRefId: 'cust_ref_1',
  });

  assert.equal(count, 2);
  assert.equal(insertedDocs.length, 2);
  assert.ok(insertedDocs[0].expiresAt instanceof Date);
  assert.ok(insertedDocs[1].expiresAt instanceof Date);
  assert.ok(convUpdatePayload.$set.expiresAt instanceof Date);
  assert.ok(msgUpdatePayload.$set.expiresAt instanceof Date);

  const approx30DaysMs = env.CHAT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const delta = insertedDocs[0].expiresAt.getTime() - Date.now();
  assert.ok(delta > approx30DaysMs - 10000 && delta <= approx30DaysMs + 1000);
});

test('Redis session create, refresh (touch), close, and MongoDB preservation', async (t) => {
  const mockRedis = createMockRedisWithTtl();
  const authContext = { externalCustomerId: 'cust_101', sessionId: null };

  t.mock.method(Conversation, 'findOne', () => ({
    lean: async () => ({
      conversationId: 'conv_101',
      externalCustomerId: 'cust_101',
      sessionId: null,
      language: 'en',
      status: 'active',
      expiresAt: new Date(Date.now() + 86400000),
    }),
  }));
  t.mock.method(Conversation, 'updateOne', async () => ({ acknowledged: true, modifiedCount: 1 }));

  const created = await createOrRefreshSession(
    {
      conversationId: 'conv_101',
      externalCustomerId: 'cust_101',
      language: 'en',
    },
    mockRedis
  );

  const sessionKey = buildRedisSessionKey('cust:cust_101');
  assert.equal(created.conversationId, 'conv_101');
  assert.equal(mockRedis.store.has(sessionKey), true);
  assert.equal(mockRedis.ttls.get(sessionKey), env.CHAT_SESSION_TTL_SECONDS);

  // Also seed context cache key to verify closeSession cleans both
  const ctxKey = `${CACHE_PREFIX.CONVERSATION_CONTEXT}conv_101`;
  await mockRedis.set(ctxKey, JSON.stringify([{ role: 'user', content: 'hi' }]), 'EX', 1800);

  const touched = await touchSession({ authContext, conversationId: 'conv_101' }, mockRedis);
  assert.equal(touched.refreshed, true);
  assert.equal(touched.session.status, 'active');

  // Close chatbot widget (X)
  const closed = await closeSession({ authContext, conversationId: 'conv_101' }, mockRedis);
  assert.equal(closed.closed, true);
  assert.equal(closed.deletedSession, true);
  assert.equal(closed.deletedContext, true);
  assert.equal(closed.archivedConversation, true);
  assert.equal(closed.mongoPreserved, true);
  assert.equal(mockRedis.store.has(sessionKey), false);
  assert.equal(mockRedis.store.has(ctxKey), false);
});

test('closeSession prevents one customer from closing another customer session', async (t) => {
  const mockRedis = createMockRedisWithTtl();

  t.mock.method(Conversation, 'findOne', () => ({
    lean: async () => ({
      conversationId: 'conv_victim',
      externalCustomerId: 'cust_victim',
      sessionId: null,
    }),
  }));

  await assert.rejects(
    () =>
      closeSession(
        {
          authContext: { externalCustomerId: 'cust_attacker' },
          conversationId: 'conv_victim',
        },
        mockRedis
      ),
    (err) => err instanceof ForbiddenError
  );
});

test('requireActiveSession rejects missing Redis sessions as expired', async () => {
  const mockRedis = createMockRedisWithTtl();
  await assert.rejects(
    () =>
      requireActiveSession(
        {
          authContext: { sessionId: 'guest_expired' },
          sessionId: 'guest_expired',
          conversationId: 'conv_expired',
        },
        mockRedis
      ),
    (err) => err.code === 'SESSION_EXPIRED'
  );
});

test('openOrRestoreSession restores from MongoDB when Redis session expired and creates new Redis session', async (t) => {
  const mockRedis = createMockRedisWithTtl();
  const authContext = { externalCustomerId: 'cust_202' };

  const activeConv = {
    conversationId: 'conv_recent_202',
    customerRef: 'mongo_cust_202',
    externalCustomerId: 'cust_202',
    sessionId: null,
    title: 'Necklace query',
    language: 'hi-en',
    status: 'active',
    messageCount: 2,
    lastMessageAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
    expiresAt: new Date(Date.now() + 28 * 24 * 60 * 60 * 1000),
    createdAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
  };

  t.mock.method(Conversation, 'findOne', () => ({
    sort: () => ({
      lean: async () => activeConv,
    }),
    lean: async () => activeConv,
  }));

  t.mock.method(Message, 'find', () => ({
    sort: () => ({
      select: () => ({
        lean: async () => [
          { role: 'user', content: '99 rs ke products dikhao', createdAt: new Date() },
          { role: 'assistant', content: 'Yeh rahe products', createdAt: new Date() },
        ],
      }),
    }),
  }));

  // Redis is empty (simulating widget closed or TTL expired)
  const before = await getActiveSession({ authContext }, mockRedis);
  assert.equal(before, null);

  const result = await openOrRestoreSession({ authContext }, mockRedis);
  assert.equal(result.restored, true);
  assert.equal(result.source, 'mongodb');
  assert.equal(result.conversation.conversationId, 'conv_recent_202');
  assert.equal(result.conversation.language, 'hi-en');
  assert.equal(result.messages.length, 2);

  // New Redis session should now exist
  const after = await getActiveSession({ authContext }, mockRedis);
  assert.equal(after.conversationId, 'conv_recent_202');
});

test('openOrRestoreSession and getConversationDetails reject conversations older than 30 days', async (t) => {
  const mockRedis = createMockRedisWithTtl();
  const expiredDate = new Date(Date.now() - 35 * 24 * 60 * 60 * 1000);

  t.mock.method(Conversation, 'findOne', () => ({
    sort: () => ({
      lean: async () => null, // MongoDB query with lastMessageAt >= cutoff returns null
    }),
    lean: async () => ({
      conversationId: 'conv_expired_35d',
      externalCustomerId: 'cust_303',
      status: 'active',
      lastMessageAt: expiredDate,
      expiresAt: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000),
    }),
  }));

  const restored = await openOrRestoreSession(
    { authContext: { externalCustomerId: 'cust_303' } },
    mockRedis
  );
  assert.equal(restored.restored, false);
  assert.equal(restored.requiresLanguage, true);
  assert.equal(restored.conversation, null);

  await assert.rejects(
    () => getConversationDetails('conv_expired_35d', { externalCustomerId: 'cust_303' }),
    (err) => err.statusCode === 404
  );
});

test('Redis unavailability degrades session helpers gracefully without throwing', async () => {
  const downRedis = {
    status: 'reconnecting',
    async get() {
      throw new Error('Redis down');
    },
    async set() {
      throw new Error('Redis down');
    },
    async del() {
      throw new Error('Redis down');
    },
  };

  const active = await getActiveSession({ authContext: { externalCustomerId: 'cust_down' } }, downRedis);
  assert.equal(active, null);

  const created = await createOrRefreshSession(
    { conversationId: 'conv_down', externalCustomerId: 'cust_down', language: 'en' },
    downRedis
  );
  assert.equal(created.conversationId, 'conv_down');

  const closed = await closeSession({ authContext: { externalCustomerId: 'cust_down' } }, downRedis);
  assert.equal(closed.closed, true);
  assert.equal(closed.mongoPreserved, true);
});

test('POST /api/chat/sessions/open, /close, /heartbeat and /api/shopmate/sessions/close endpoints work', async (t) => {
  t.mock.method(Conversation, 'findOne', () => ({
    sort: () => ({
      lean: async () => null,
    }),
    lean: async () => null,
  }));

  const app = createApp();

  const openRes = await request(app)
    .post('/api/chat/sessions/open')
    .send({ sessionId: 'guest_sess_1' });
  assert.equal(openRes.status, 200);
  assert.equal(openRes.body.success, true);
  assert.equal(openRes.body.data.requiresLanguage, true);

  const hbRes = await request(app)
    .post('/api/chat/sessions/heartbeat')
    .send({ sessionId: 'guest_sess_1' });
  assert.equal(hbRes.status, 200);
  assert.equal(hbRes.body.success, true);

  const closeRes = await request(app)
    .post('/api/chat/sessions/close')
    .send({ sessionId: 'guest_sess_1' });
  assert.equal(closeRes.status, 200);
  assert.equal(closeRes.body.success, true);
  assert.equal(closeRes.body.data.mongoPreserved, true);

  const smCloseRes = await request(app)
    .post('/api/shopmate/sessions/close')
    .send({ sessionId: 'guest_sess_1' });
  assert.equal(smCloseRes.status, 200);
  assert.equal(smCloseRes.body.success, true);
  assert.equal(smCloseRes.body.data.mongoPreserved, true);
});
