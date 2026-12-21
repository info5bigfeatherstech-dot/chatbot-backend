import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { ADMIN_ROLES } from '../src/constants/index.js';
import { DEFAULT_SYSTEM_PROMPT } from '../src/config/defaultSystemPrompt.js';
import { AdminUser } from '../src/models/AdminUser.js';
import { SystemPrompt } from '../src/models/SystemPrompt.js';
import { SystemLog } from '../src/models/SystemLog.js';
import { ChatbotSetting } from '../src/models/ChatbotSetting.js';
import { chatService } from '../src/services/chat.service.js';
import { invalidateSystemPromptCache } from '../src/services/systemPrompt.service.js';
import mongoose from 'mongoose';

function makeToken(role = ADMIN_ROLES.ADMIN, id = 'admin_sp_1') {
  return jwt.sign({ sub: id, role, type: 'admin' }, env.JWT_SECRET, { expiresIn: '1h' });
}

test('System Prompt API blocks unauthenticated (401) and analyst write (403)', async (t) => {
  t.mock.method(AdminUser, 'findById', async (id) => ({
    _id: id,
    email: 'analyst@chatbot.local',
    name: 'Analyst',
    role: ADMIN_ROLES.ANALYST,
    isActive: true,
    toSafeJSON() {
      return { id, email: this.email, name: this.name, role: this.role, isActive: true };
    },
  }));

  const app = createApp();

  const unauthRes = await request(app).get('/api/admin/system-prompt');
  assert.equal(unauthRes.status, 401);

  const analystToken = makeToken(ADMIN_ROLES.ANALYST, 'analyst_sp_1');
  const forbiddenPut = await request(app)
    .put('/api/admin/system-prompt')
    .set('Authorization', `Bearer ${analystToken}`)
    .send({ content: 'Updated prompt instructions for testing.' });
  assert.equal(forbiddenPut.status, 403);

  const forbiddenReset = await request(app)
    .post('/api/admin/system-prompt/reset')
    .set('Authorization', `Bearer ${analystToken}`);
  assert.equal(forbiddenReset.status, 403);
});

test('PUT /api/admin/system-prompt saves version, invalidates cache, and reset preserves history', async (t) => {
  await invalidateSystemPromptCache();
  const versions = [
    {
      _id: 'sp_1',
      key: 'default',
      content: DEFAULT_SYSTEM_PROMPT,
      version: 1,
      isActive: true,
      isReset: false,
      updatedBy: { id: null, email: 'system', name: 'System Default' },
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ];

  // Simulate connected Mongoose state for service queries
  const origReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
  Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
  t.after(() => {
    if (origReadyState) Object.defineProperty(mongoose.connection, 'readyState', origReadyState);
  });

  t.mock.method(AdminUser, 'findById', async (id) => ({
    _id: id,
    email: 'admin@chatbot.local',
    name: 'Super Admin',
    role: ADMIN_ROLES.SUPER_ADMIN,
    isActive: true,
    toSafeJSON() {
      return { id, email: this.email, name: this.name, role: this.role, isActive: true };
    },
  }));

  t.mock.method(SystemPrompt, 'findOne', (filter = {}) => {
    if (filter.isActive) {
      return {
        lean: async () => versions.find((v) => v.isActive) || null,
      };
    }
    return {
      sort: () => ({
        lean: async () => [...versions].sort((a, b) => b.version - a.version)[0] || null,
      }),
    };
  });

  t.mock.method(SystemPrompt, 'find', () => ({
    sort: () => ({
      limit: () => ({
        lean: async () => [...versions].sort((a, b) => b.version - a.version),
      }),
    }),
  }));

  t.mock.method(SystemPrompt, 'updateMany', async () => {
    for (const v of versions) v.isActive = false;
    return { modifiedCount: 1 };
  });

  t.mock.method(SystemPrompt, 'create', async (doc) => {
    const created = {
      ...doc,
      _id: `sp_${doc.version}`,
      createdAt: new Date(),
      updatedAt: new Date(),
      toObject() {
        return this;
      },
    };
    versions.push(created);
    return created;
  });

  t.mock.method(SystemLog, 'create', async () => ({}));
  t.mock.method(ChatbotSetting, 'find', () => ({ lean: async () => [] }));

  const app = createApp();
  const token = makeToken(ADMIN_ROLES.SUPER_ADMIN);

  // 1. Update prompt via PUT
  const customPrompt = 'You are Fabuniqo VIP assistant. Always greet warmly and stay concise.';
  const putRes = await request(app)
    .put('/api/admin/system-prompt')
    .set('Authorization', `Bearer ${token}`)
    .send({ content: customPrompt });

  assert.equal(putRes.status, 200);
  assert.equal(putRes.body.data.active.version, 2);
  assert.equal(putRes.body.data.active.content, customPrompt);
  assert.equal(putRes.body.data.history.length, 2);

  // 2. ChatService immediately receives the updated prompt without restart
  const runtimeCfg = await chatService._getRuntimeConfig();
  assert.equal(runtimeCfg.systemPrompt, customPrompt);

  // 3. Reset to default creates v3 and preserves v1 & v2
  const resetRes = await request(app)
    .post('/api/admin/system-prompt/reset')
    .set('Authorization', `Bearer ${token}`);

  assert.equal(resetRes.status, 200);
  assert.equal(resetRes.body.data.active.version, 3);
  assert.equal(resetRes.body.data.active.content, DEFAULT_SYSTEM_PROMPT);
  assert.equal(resetRes.body.data.active.isReset, true);
  assert.equal(resetRes.body.data.history.length, 3);

  const afterResetCfg = await chatService._getRuntimeConfig();
  assert.equal(afterResetCfg.systemPrompt, DEFAULT_SYSTEM_PROMPT);
});
