import mongoose from 'mongoose';
import { SystemPrompt } from '../models/SystemPrompt.js';
import { DEFAULT_SYSTEM_PROMPT } from '../config/defaultSystemPrompt.js';
import { getCache, setCache, deleteCache } from '../config/redis.js';
import { CACHE_PREFIX } from '../constants/index.js';
import { recordSystemLog } from './usage.service.js';
import { ValidationError } from '../utils/errors.js';

const PROMPT_KEY = 'default';
const REDIS_PROMPT_KEY = `${CACHE_PREFIX.SYSTEM_PROMPT}active`;
const MEMORY_TTL_MS = 60 * 1000;
const REDIS_TTL_SECONDS = 300;

let memoryCache = null;

export function invalidateSystemPromptCache() {
  memoryCache = null;
  return deleteCache(REDIS_PROMPT_KEY);
}

async function ensureInitialPrompt() {
  if (mongoose.connection.readyState !== 1) {
    return {
      key: PROMPT_KEY,
      content: DEFAULT_SYSTEM_PROMPT,
      version: 1,
      isActive: true,
      isReset: false,
      updatedBy: { id: null, email: 'system', name: 'System Default' },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  let active = await SystemPrompt.findOne({ key: PROMPT_KEY, isActive: true }).lean();
  if (active) return active;

  const latest = await SystemPrompt.findOne({ key: PROMPT_KEY })
    .sort({ version: -1 })
    .lean();
  const nextVersion = latest ? latest.version + 1 : 1;

  try {
    const created = await SystemPrompt.create({
      key: PROMPT_KEY,
      content: DEFAULT_SYSTEM_PROMPT,
      version: nextVersion,
      isActive: true,
      isReset: false,
      updatedBy: { id: null, email: 'system', name: 'System Default' },
    });
    return created.toObject();
  } catch (err) {
    if (err?.code === 11000) {
      return SystemPrompt.findOne({ key: PROMPT_KEY, isActive: true }).lean();
    }
    throw err;
  }
}

/**
 * Fast-path lookup for chatService: returns the active system prompt string.
 * Uses short-lived in-memory cache + Redis cache, invalidated immediately on admin save/reset.
 */
export async function getActiveSystemPromptText() {
  const now = Date.now();
  if (memoryCache && memoryCache.expiresAt > now && memoryCache.content) {
    return memoryCache.content;
  }

  const redisCached = await getCache(REDIS_PROMPT_KEY);
  if (redisCached && typeof redisCached.content === 'string' && redisCached.content.trim()) {
    memoryCache = {
      content: redisCached.content,
      version: redisCached.version,
      expiresAt: now + MEMORY_TTL_MS,
    };
    return redisCached.content;
  }

  try {
    const active = await ensureInitialPrompt();
    const content = active?.content || DEFAULT_SYSTEM_PROMPT;
    memoryCache = {
      content,
      version: active?.version || 1,
      expiresAt: now + MEMORY_TTL_MS,
    };
    await setCache(
      REDIS_PROMPT_KEY,
      { content, version: active?.version || 1 },
      REDIS_TTL_SECONDS
    );
    return content;
  } catch {
    return DEFAULT_SYSTEM_PROMPT;
  }
}

export async function getSystemPromptState({ historyLimit = 20 } = {}) {
  const active = await ensureInitialPrompt();
  const history =
    mongoose.connection.readyState === 1
      ? await SystemPrompt.find({ key: PROMPT_KEY })
          .sort({ version: -1 })
          .limit(historyLimit)
          .lean()
      : [active];

  return {
    active,
    defaultPrompt: DEFAULT_SYSTEM_PROMPT,
    history,
  };
}

export async function updateSystemPrompt({ content, admin = {}, isReset = false }) {
  const trimmed = typeof content === 'string' ? content.trim() : '';
  if (!trimmed || trimmed.length < 10) {
    throw new ValidationError('System prompt must be at least 10 characters');
  }
  if (trimmed.length > 16000) {
    throw new ValidationError('System prompt cannot exceed 16000 characters');
  }

  const latest = await SystemPrompt.findOne({ key: PROMPT_KEY })
    .sort({ version: -1 })
    .lean();
  const nextVersion = latest ? latest.version + 1 : 1;

  await SystemPrompt.updateMany(
    { key: PROMPT_KEY, isActive: true },
    { $set: { isActive: false } }
  );

  const created = await SystemPrompt.create({
    key: PROMPT_KEY,
    content: trimmed,
    version: nextVersion,
    isActive: true,
    isReset,
    updatedBy: {
      id: admin?.id || null,
      email: admin?.email || null,
      name: admin?.name || null,
    },
  });

  await invalidateSystemPromptCache();

  await recordSystemLog({
    level: 'info',
    category: 'system_prompt',
    message: isReset
      ? `System prompt reset to default (v${nextVersion})`
      : `System prompt updated (v${nextVersion})`,
    actorId: admin?.id || null,
    metadata: { version: nextVersion, isReset },
  });

  return getSystemPromptState();
}

export async function resetSystemPrompt({ admin = {} }) {
  return updateSystemPrompt({
    content: DEFAULT_SYSTEM_PROMPT,
    admin,
    isReset: true,
  });
}
