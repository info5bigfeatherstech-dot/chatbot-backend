import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { AdminUser } from '../src/models/AdminUser.js';
import { ChatbotSetting } from '../src/models/ChatbotSetting.js';
import { SystemLog } from '../src/models/SystemLog.js';
import { env } from '../src/config/env.js';

function makeAdminToken(id, role) {
  return jwt.sign({ sub: id, role, type: 'admin' }, env.JWT_SECRET, { expiresIn: '1h' });
}

test('GET /api/admin/dashboard/stats rejects unauthenticated requests with 401', async () => {
  const app = createApp();
  const res = await request(app).get('/api/admin/dashboard/stats');
  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, 'UNAUTHORIZED');
});

test('POST /api/admin/auth/login authenticates valid admin and omits passwordHash', async (t) => {
  const fakeAdmin = {
    _id: '507f1f77bcf86cd799439011',
    email: 'admin@chatbot.local',
    name: 'Super Admin',
    role: 'super_admin',
    isActive: true,
    lastLoginAt: null,
    async comparePassword(pw) {
      return pw === 'Secret123!';
    },
    async save() {
      return this;
    },
    toSafeJSON() {
      return {
        id: this._id,
        email: this.email,
        name: this.name,
        role: this.role,
        isActive: this.isActive,
      };
    },
  };

  t.mock.method(AdminUser, 'findOne', () => ({
    select: async () => fakeAdmin,
  }));
  t.mock.method(SystemLog, 'create', async () => ({}));

  const app = createApp();
  const res = await request(app)
    .post('/api/admin/auth/login')
    .send({ email: 'admin@chatbot.local', password: 'Secret123!' });

  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.ok(res.body.data.token);
  assert.equal(res.body.data.admin.email, 'admin@chatbot.local');
  assert.equal(res.body.data.admin.passwordHash, undefined);
});

test('Admin RBAC blocks analyst from modifying settings and blocks admin from security settings', async (t) => {
  const analystToken = makeAdminToken('507f1f77bcf86cd799439012', 'analyst');
  const adminToken = makeAdminToken('507f1f77bcf86cd799439013', 'admin');
  const superAdminToken = makeAdminToken('507f1f77bcf86cd799439014', 'super_admin');

  t.mock.method(AdminUser, 'findById', async (id) => {
    const roleMap = {
      '507f1f77bcf86cd799439012': 'analyst',
      '507f1f77bcf86cd799439013': 'admin',
      '507f1f77bcf86cd799439014': 'super_admin',
    };
    const role = roleMap[id];
    if (!role) return null;
    return {
      _id: id,
      email: `${role}@chatbot.local`,
      name: role,
      role,
      isActive: true,
      toSafeJSON() {
        return { id, email: this.email, name: this.name, role: this.role, isActive: true };
      },
    };
  });

  t.mock.method(ChatbotSetting, 'findOneAndUpdate', async () => ({}));
  t.mock.method(ChatbotSetting, 'find', () => ({
    lean: async () => [],
  }));
  t.mock.method(SystemLog, 'create', async () => ({}));

  const app = createApp();

  // Analyst cannot PATCH /api/admin/settings
  const analystRes = await request(app)
    .patch('/api/admin/settings')
    .set('Authorization', `Bearer ${analystToken}`)
    .send({ settings: [{ key: 'chat.welcomeMessage', value: 'Hi' }] });
  assert.equal(analystRes.status, 403);

  // Admin cannot PATCH /api/admin/security/settings (super_admin only)
  const adminSecRes = await request(app)
    .patch('/api/admin/security/settings')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ rateLimitMaxRequests: 50 });
  assert.equal(adminSecRes.status, 403);

  // Super Admin can PATCH /api/admin/security/settings
  const superRes = await request(app)
    .patch('/api/admin/security/settings')
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({ rateLimitMaxRequests: 50 });
  assert.equal(superRes.status, 200);
});
