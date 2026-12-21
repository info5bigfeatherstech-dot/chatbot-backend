import { Conversation } from '../models/Conversation.js';
import { Message } from '../models/Message.js';
import { getRedisClient, deleteCache, setCache } from '../config/redis.js';
import { env } from '../config/env.js';
import { CACHE_PREFIX, CONVERSATION_STATUS } from '../constants/index.js';
import { verifyConversationOwnership, initializeConversation } from './conversation.service.js';
import { ForbiddenError, SessionExpiredError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export function getRetentionCutoffDate(now = new Date()) {
  const retentionMs = env.CHAT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  return new Date(now.getTime() - retentionMs);
}

export function getConversationExpiryDate(now = new Date()) {
  const retentionMs = env.CHAT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  return new Date(now.getTime() + retentionMs);
}

export function isConversationWithinRetention(conversation, now = new Date()) {
  if (!conversation) return false;
  if (conversation.expiresAt) {
    return new Date(conversation.expiresAt).getTime() > now.getTime();
  }
  const referenceDate = conversation.lastMessageAt || conversation.createdAt;
  if (!referenceDate) return false;
  return new Date(referenceDate).getTime() >= getRetentionCutoffDate(now).getTime();
}

export function resolveSessionOwnerKey(authContext = {}, fallbackSessionId = null) {
  if (authContext?.externalCustomerId) {
    return `cust:${authContext.externalCustomerId}`;
  }
  const guestSessionId = authContext?.sessionId || fallbackSessionId;
  if (guestSessionId) {
    return `guest:${guestSessionId}`;
  }
  return null;
}

export function buildRedisSessionKey(ownerKey) {
  return `${env.REDIS_SESSION_PREFIX}${ownerKey}`;
}

function getUsableRedisClient(clientOverride = null) {
  const client = clientOverride || getRedisClient();
  if (!env.REDIS_ENABLED && !clientOverride) return null;
  if (!client || client.status !== 'ready') return null;
  return client;
}

/**
 * Retrieve active Redis session for the authenticated customer or guest sessionId.
 * Returns null gracefully if Redis is unavailable.
 */
export async function getActiveSession({ authContext = {}, sessionId = null } = {}, clientOverride = null) {
  const ownerKey = resolveSessionOwnerKey(authContext, sessionId);
  if (!ownerKey) return null;

  const client = getUsableRedisClient(clientOverride);
  if (!client) return null;

  const key = buildRedisSessionKey(ownerKey);
  try {
    const raw = await client.get(key);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch (err) {
    logger.warn({ key, err: err.message }, 'Failed to read Redis session; degrading gracefully');
    return null;
  }
}

/**
 * Create or refresh an active Redis session with configured TTL.
 * Never stores authentication tokens, cookies, or sensitive credentials.
 */
export async function createOrRefreshSession(
  {
    conversationId,
    customerRef = null,
    externalCustomerId = null,
    sessionId = null,
    language = null,
    context = undefined,
    status = 'active',
  },
  clientOverride = null
) {
  if (!conversationId) return null;
  const ownerKey = resolveSessionOwnerKey({ externalCustomerId, sessionId }, sessionId);
  if (!ownerKey) return null;

  const nowIso = new Date().toISOString();
  const payload = {
    conversationId,
    customerRef: customerRef ? String(customerRef) : null,
    externalCustomerId: externalCustomerId || null,
    sessionId: sessionId || null,
    language: language || null,
    status,
    lastActivityAt: nowIso,
    ...(context !== undefined ? { context } : {}),
  };

  const client = getUsableRedisClient(clientOverride);
  if (!client) {
    return payload;
  }

  const key = buildRedisSessionKey(ownerKey);
  try {
    await client.set(key, JSON.stringify(payload), 'EX', env.CHAT_SESSION_TTL_SECONDS);
    return payload;
  } catch (err) {
    logger.warn({ key, err: err.message }, 'Failed to persist Redis session; continuing without Redis');
    return payload;
  }
}

/**
 * Refresh Redis session TTL on valid customer activity (message or heartbeat).
 */
export async function touchSession(
  { authContext = {}, sessionId = null, conversationId = null } = {},
  clientOverride = null
) {
  const ownerKey = resolveSessionOwnerKey(authContext, sessionId);
  if (!ownerKey) return { refreshed: false, session: null };

  const client = getUsableRedisClient(clientOverride);
  if (!client) return { refreshed: false, session: null };

  const key = buildRedisSessionKey(ownerKey);
  try {
    const raw = await client.get(key);
    if (raw) {
      const existing = JSON.parse(raw);
      if (conversationId && existing.conversationId && existing.conversationId !== conversationId) {
        // Active session switched to another verified conversation
        return { refreshed: false, session: existing };
      }
      const updated = {
        ...existing,
        lastActivityAt: new Date().toISOString(),
        status: 'active',
      };
      await client.set(key, JSON.stringify(updated), 'EX', env.CHAT_SESSION_TTL_SECONDS);
      return { refreshed: true, session: updated };
    }

    if (conversationId) {
      const conv = await Conversation.findOne({ conversationId }).lean();
      if (conv && isConversationWithinRetention(conv)) {
        verifyConversationOwnership(conv, {
          externalCustomerId: authContext.externalCustomerId || null,
          sessionId: authContext.sessionId || sessionId || null,
        });
        const created = await createOrRefreshSession(
          {
            conversationId: conv.conversationId,
            customerRef: conv.customerRef,
            externalCustomerId: conv.externalCustomerId,
            sessionId: conv.sessionId || sessionId,
            language: conv.language,
          },
          clientOverride
        );
        return { refreshed: true, session: created };
      }
    }

    return { refreshed: false, session: null };
  } catch (err) {
    if (err instanceof ForbiddenError) throw err;
    logger.warn({ key, err: err.message }, 'Failed to touch Redis session');
    return { refreshed: false, session: null };
  }
}

/**
 * Close active chatbot widget session (e.g. customer clicked X).
 * Archives the conversation so it cannot be restored, and deletes temporary
 * Redis session/context cache keys. MongoDB conversation/message records are
 * preserved for retention/archive purposes.
 */
export async function closeSession(
  { authContext = {}, conversationId = null, sessionId = null } = {},
  clientOverride = null
) {
  const effectiveAuth = {
    externalCustomerId: authContext?.externalCustomerId || null,
    sessionId: authContext?.sessionId || sessionId || null,
  };

  const ownerKey = resolveSessionOwnerKey(effectiveAuth, sessionId);
  let targetConversationId = null;
  let archivedConversation = false;

  if (conversationId) {
    const conversation = await Conversation.findOne({ conversationId }).lean();
    if (conversation) {
      verifyConversationOwnership(conversation, effectiveAuth);
      targetConversationId = conversation.conversationId;
    } else if (!ownerKey) {
      return { closed: false, reason: 'no_session_context', conversationId: null };
    }
  }

  const client = getUsableRedisClient(clientOverride);
  let deletedSession = false;
  let deletedContext = false;

  if (!targetConversationId && ownerKey && client) {
    try {
      const raw = await client.get(buildRedisSessionKey(ownerKey));
      if (raw) {
        const parsed = JSON.parse(raw);
        targetConversationId = parsed?.conversationId || null;
      }
    } catch {
      // Ignore parse/read error during cleanup
    }
  }

  if (targetConversationId) {
    await Conversation.updateOne(
      { conversationId: targetConversationId },
      { $set: { status: CONVERSATION_STATUS.ARCHIVED } }
    );
    archivedConversation = true;
  }

  if (client && ownerKey) {
    const sessionKey = buildRedisSessionKey(ownerKey);
    try {
      // Guard against deleting a newer session if conversationId was specified
      if (targetConversationId) {
        const raw = await client.get(sessionKey);
        if (raw) {
          const current = JSON.parse(raw);
          if (!current?.conversationId || current.conversationId === targetConversationId) {
            await client.del(sessionKey);
            deletedSession = true;
          }
        }
      } else {
        await client.del(sessionKey);
        deletedSession = true;
      }
    } catch (err) {
      logger.warn({ sessionKey, err: err.message }, 'Failed to delete Redis session key on close');
    }
  }

  if (targetConversationId) {
    const ctxKey = `${CACHE_PREFIX.CONVERSATION_CONTEXT}${targetConversationId}`;
    deletedContext = await deleteCache(ctxKey, clientOverride);
  }

  return {
    closed: true,
    requiresLanguage: true,
    conversationId: targetConversationId,
    deletedSession,
    deletedContext,
    archivedConversation,
    mongoPreserved: true,
  };
}

export function buildExpiredSessionKey(ownerKey, conversationId) {
  return `${env.REDIS_SESSION_PREFIX}expired:${ownerKey}:${conversationId}`;
}

/**
 * Require a live Redis-backed active session for the supplied conversation.
 * Redis outages degrade to the existing no-Redis session behavior; missing keys
 * for a supplied conversation are treated as inactivity-expired sessions.
 */
export async function requireActiveSession(
  { authContext = {}, sessionId = null, conversationId = null } = {},
  clientOverride = null
) {
  if (!conversationId) return { active: false, reason: 'missing_conversation_id' };

  const client = getUsableRedisClient(clientOverride);
  if (!client) return { active: true, degraded: true };

  const effectiveAuth = {
    externalCustomerId: authContext?.externalCustomerId || null,
    sessionId: authContext?.sessionId || sessionId || null,
  };
  const ownerKey = resolveSessionOwnerKey(effectiveAuth, sessionId);
  if (!ownerKey) return { active: false, reason: 'missing_owner' };

  const active = await getActiveSession(
    { authContext: effectiveAuth, sessionId: effectiveAuth.sessionId },
    client
  );
  if (active?.conversationId === conversationId) {
    return { active: true, session: active };
  }

  try {
    await client.set(
      buildExpiredSessionKey(ownerKey, conversationId),
      JSON.stringify({ conversationId, status: 'expired', expiredAt: new Date().toISOString() }),
      'EX',
      env.CHAT_SESSION_TTL_SECONDS
    );
  } catch (err) {
    logger.warn({ err: err.message, conversationId }, 'Failed to mark chat session expired');
  }
  throw new SessionExpiredError();
}

/**
 * Restore active Redis session or most recent eligible MongoDB conversation (within 30-day retention).
 * Creates a fresh Redis session when restoring from MongoDB.
 */
export async function openOrRestoreSession(
  { authContext = {}, sessionId = null, conversationId = null, language = null } = {},
  clientOverride = null
) {
  const effectiveAuth = {
    externalCustomerId: authContext?.externalCustomerId || null,
    sessionId: authContext?.sessionId || sessionId || null,
  };
  const now = new Date();
  const cutoff = getRetentionCutoffDate(now);

  // 1. Check active Redis session first
  const activeRedisSession = await getActiveSession(
    { authContext: effectiveAuth, sessionId: effectiveAuth.sessionId },
    clientOverride
  );

  let candidateId = conversationId || activeRedisSession?.conversationId || null;
  let source = activeRedisSession?.conversationId === candidateId ? 'redis' : 'mongodb';
  let conversation = null;

  if (candidateId) {
    const doc = await Conversation.findOne({ conversationId: candidateId }).lean();
    if (doc && doc.status !== CONVERSATION_STATUS.ARCHIVED && isConversationWithinRetention(doc, now)) {
      verifyConversationOwnership(doc, effectiveAuth);
      conversation = doc;
    }
  }

  // 2. Fallback to most recent eligible conversation in MongoDB for this customer/session
  if (!conversation && (effectiveAuth.externalCustomerId || effectiveAuth.sessionId)) {
    const ownerFilter = effectiveAuth.externalCustomerId
      ? { externalCustomerId: effectiveAuth.externalCustomerId }
      : { sessionId: effectiveAuth.sessionId, externalCustomerId: null };

    conversation = await Conversation.findOne({
      ...ownerFilter,
      status: { $ne: CONVERSATION_STATUS.ARCHIVED },
      lastMessageAt: { $gte: cutoff },
      $or: [{ expiresAt: { $gt: now } }, { expiresAt: null }],
    })
      .sort({ lastMessageAt: -1 })
      .lean();
    source = 'mongodb';
  }

  if (conversation) {
    const messages = await Message.find({
      conversationId: conversation.conversationId,
      role: { $in: ['user', 'assistant'] },
    })
      .sort({ createdAt: 1 })
      .select('role content products provider model latencyMs createdAt')
      .lean();

    const historyForCache = messages
      .slice(-env.CHAT_MAX_HISTORY_MESSAGES)
      .map((m) => ({ role: m.role, content: m.content, createdAt: m.createdAt }));

    await setCache(
      `${CACHE_PREFIX.CONVERSATION_CONTEXT}${conversation.conversationId}`,
      historyForCache,
      env.CONVERSATION_CONTEXT_TTL_SECONDS,
      clientOverride
    );

    const session = await createOrRefreshSession(
      {
        conversationId: conversation.conversationId,
        customerRef: conversation.customerRef,
        externalCustomerId: effectiveAuth.externalCustomerId || conversation.externalCustomerId,
        sessionId: effectiveAuth.sessionId || conversation.sessionId,
        language: conversation.language,
      },
      clientOverride
    );

    return {
      restored: true,
      requiresLanguage: false,
      source,
      conversation: {
        conversationId: conversation.conversationId,
        sessionId: conversation.sessionId || conversation.conversationId,
        title: conversation.title,
        language: conversation.language || null,
        status: conversation.status,
        messageCount: conversation.messageCount,
        lastMessageAt: conversation.lastMessageAt,
        expiresAt: conversation.expiresAt || null,
        createdAt: conversation.createdAt,
      },
      messages,
      session,
    };
  }

  // 3. No eligible conversation exists
  if (language) {
    const initialized = await initializeConversation({
      language,
      externalCustomerId: effectiveAuth.externalCustomerId,
      sessionId: effectiveAuth.sessionId,
    });
    const session = await createOrRefreshSession(
      {
        conversationId: initialized.conversationId,
        externalCustomerId: effectiveAuth.externalCustomerId,
        sessionId: initialized.sessionId,
        language: initialized.language,
      },
      clientOverride
    );
    return {
      restored: false,
      requiresLanguage: false,
      source: 'new',
      conversation: {
        conversationId: initialized.conversationId,
        sessionId: initialized.sessionId,
        language: initialized.language,
        welcomeMessage: initialized.welcomeMessage,
      },
      messages: [],
      session,
    };
  }

  return {
    restored: false,
    requiresLanguage: true,
    source: 'none',
    conversation: null,
    messages: [],
    session: null,
  };
}
