import rateLimit from 'express-rate-limit';
import { getRedisClient, isRedisReady } from '../config/redis.js';
import { env } from '../config/env.js';
import { CACHE_PREFIX } from '../constants/index.js';

/**
 * Distributed Redis-backed store for express-rate-limit with automatic
 * in-memory fallback when Redis is disabled or unavailable.
 */
class ResilientRedisStore {
  constructor(windowMs) {
    this.windowMs = windowMs;
    this.localHits = new Map();
  }

  _incrementLocal(key) {
    const now = Date.now();
    const existing = this.localHits.get(key);
    if (!existing || existing.resetTime <= now) {
      const entry = { totalHits: 1, resetTime: now + this.windowMs };
      this.localHits.set(key, entry);
      return { totalHits: 1, resetTime: new Date(entry.resetTime) };
    }
    existing.totalHits += 1;
    return { totalHits: existing.totalHits, resetTime: new Date(existing.resetTime) };
  }

  async increment(key) {
    if (!isRedisReady()) {
      return this._incrementLocal(key);
    }

    const client = getRedisClient();
    const redisKey = `${CACHE_PREFIX.RATE_LIMIT}${key}`;
    try {
      const totalHits = await client.incr(redisKey);
      let ttlMs = await client.pttl(redisKey);
      if (totalHits === 1 || ttlMs < 0) {
        await client.pexpire(redisKey, this.windowMs);
        ttlMs = this.windowMs;
      }
      return {
        totalHits,
        resetTime: new Date(Date.now() + Math.max(ttlMs, 0)),
      };
    } catch {
      return this._incrementLocal(key);
    }
  }

  async decrement(key) {
    if (!isRedisReady()) {
      const existing = this.localHits.get(key);
      if (existing && existing.totalHits > 0) existing.totalHits -= 1;
      return;
    }
    const client = getRedisClient();
    try {
      await client.decr(`${CACHE_PREFIX.RATE_LIMIT}${key}`);
    } catch {
      // Ignore decrement errors on fallback
    }
  }

  async resetKey(key) {
    this.localHits.delete(key);
    if (!isRedisReady()) return;
    try {
      await getRedisClient().del(`${CACHE_PREFIX.RATE_LIMIT}${key}`);
    } catch {
      // Ignore reset errors
    }
  }
}

export function createRateLimiter({
  windowMs = env.RATE_LIMIT_WINDOW_MS,
  max = env.RATE_LIMIT_MAX_REQUESTS,
  keyPrefix = 'api',
} = {}) {
  const store = new ResilientRedisStore(windowMs);

  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    store,
    keyGenerator: (req) => {
      const identity = req.customerAuth?.externalCustomerId || req.ip || 'anonymous';
      return `${keyPrefix}:${identity}`;
    },
    handler: (_req, res) => {
      res.status(429).json({
        success: false,
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Too many requests, please try again later.',
        },
      });
    },
  });
}

export const chatRateLimiter = createRateLimiter({ keyPrefix: 'chat' });
export const adminLoginRateLimiter = createRateLimiter({
  windowMs: 60000,
  max: 15,
  keyPrefix: 'admin-login',
});
