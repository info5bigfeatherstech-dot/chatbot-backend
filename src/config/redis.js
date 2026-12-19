import Redis from 'ioredis';
import { env } from './env.js';
import { logger } from '../utils/logger.js';

let redisClient = null;
let redisReady = false;

export function createRedisClient(url = env.REDIS_URL) {
  const client = new Redis(url, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    retryStrategy(times) {
      if (times > 10) {
        return Math.min(times * 500, 15000);
      }
      return Math.min(times * 200, 3000);
    },
  });

  client.on('ready', () => {
    redisReady = true;
    logger.info('Redis connected and ready');
  });

  client.on('error', (err) => {
    redisReady = false;
    logger.warn({ err: err.message }, 'Redis error (continuing with graceful degradation)');
  });

  client.on('close', () => {
    redisReady = false;
  });

  client.on('end', () => {
    redisReady = false;
  });

  return client;
}

export async function connectRedis() {
  if (!env.REDIS_ENABLED) {
    logger.info('Redis is disabled by configuration');
    return null;
  }

  if (redisClient && redisReady) {
    return redisClient;
  }

  if (!redisClient) {
    redisClient = createRedisClient();
  }

  try {
    await redisClient.connect();
    redisReady = redisClient.status === 'ready';
  } catch (err) {
    redisReady = false;
    logger.warn({ err: err.message }, 'Initial Redis connection failed; operating without Redis cache');
  }

  return redisClient;
}

export function getRedisClient() {
  return redisClient;
}

export function isRedisReady() {
  return Boolean(env.REDIS_ENABLED && redisClient && redisReady && redisClient.status === 'ready');
}

export function getRedisStatus() {
  return {
    enabled: env.REDIS_ENABLED,
    connected: isRedisReady(),
    status: redisClient ? redisClient.status : env.REDIS_ENABLED ? 'uninitialized' : 'disabled',
  };
}

export async function disconnectRedis() {
  if (!redisClient) return;
  try {
    await redisClient.quit();
  } catch {
    redisClient.disconnect();
  } finally {
    redisReady = false;
    redisClient = null;
    logger.info('Redis disconnected gracefully');
  }
}

// Cache-aside helpers with graceful fallback when Redis is unavailable or disabled
export async function getCache(key, clientOverride = null) {
  const client = clientOverride || redisClient;
  if (!env.CACHE_ENABLED || !client || client.status !== 'ready') {
    return null;
  }

  try {
    const raw = await client.get(key);
    if (raw === null || raw === undefined) return null;
    return JSON.parse(raw);
  } catch (err) {
    logger.warn({ key, err: err.message }, 'Redis getCache failed; treating as cache miss');
    return null;
  }
}

export async function setCache(key, value, ttlSeconds, clientOverride = null) {
  const client = clientOverride || redisClient;
  if (!env.CACHE_ENABLED || !client || client.status !== 'ready') {
    return false;
  }

  try {
    const serialized = JSON.stringify(value);
    if (ttlSeconds && ttlSeconds > 0) {
      await client.set(key, serialized, 'EX', ttlSeconds);
    } else {
      await client.set(key, serialized);
    }
    return true;
  } catch (err) {
    logger.warn({ key, err: err.message }, 'Redis setCache failed');
    return false;
  }
}

export async function deleteCache(key, clientOverride = null) {
  const client = clientOverride || redisClient;
  if (!client || client.status !== 'ready') {
    return false;
  }

  try {
    await client.del(key);
    return true;
  } catch (err) {
    logger.warn({ key, err: err.message }, 'Redis deleteCache failed');
    return false;
  }
}
