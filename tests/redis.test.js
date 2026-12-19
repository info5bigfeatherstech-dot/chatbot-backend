import test from 'node:test';
import assert from 'node:assert/strict';
import { getCache, setCache, deleteCache } from '../src/config/redis.js';

test('Redis cache-aside helpers read and write JSON when client is ready', async () => {
  const store = new Map();
  const mockRedis = {
    status: 'ready',
    async get(k) {
      return store.has(k) ? store.get(k) : null;
    },
    async set(k, v) {
      store.set(k, v);
      return 'OK';
    },
    async del(k) {
      store.delete(k);
      return 1;
    },
  };

  const wrote = await setCache('test:key', { hello: 'world' }, 60, mockRedis);
  assert.equal(wrote, true);

  const cached = await getCache('test:key', mockRedis);
  assert.deepEqual(cached, { hello: 'world' });

  await deleteCache('test:key', mockRedis);
  const afterDelete = await getCache('test:key', mockRedis);
  assert.equal(afterDelete, null);
});

test('Redis cache-aside helpers degrade gracefully when Redis is unavailable', async () => {
  const downRedis = {
    status: 'reconnecting',
    async get() {
      throw new Error('Redis down');
    },
    async set() {
      throw new Error('Redis down');
    },
  };

  assert.equal(await setCache('k', { a: 1 }, 10, downRedis), false);
  assert.equal(await getCache('k', downRedis), null);
});
