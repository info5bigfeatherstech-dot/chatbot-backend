import crypto from 'node:crypto';
import { Conversation } from '../models/Conversation.js';
import { Message } from '../models/Message.js';
import { ChatbotCustomer } from '../models/ChatbotCustomer.js';
import { getCache, setCache, deleteCache } from '../config/redis.js';
import { env } from '../config/env.js';
import { CACHE_PREFIX, CONVERSATION_STATUS, SUPPORTED_LANGUAGES } from '../constants/index.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { getLanguageRequiredMessage, getWelcomeMessage } from '../utils/i18n.js';
import { logger } from '../utils/logger.js';

export function verifyConversationOwnership(conversation, authContext = {}) {
  const { externalCustomerId, sessionId } = authContext;

  // If conversation is bound to an authenticated customer, only that customer may access it
  if (conversation.externalCustomerId) {
    if (!externalCustomerId || conversation.externalCustomerId !== externalCustomerId) {
      throw new ForbiddenError('You do not have access to this conversation');
    }
    return true;
  }

  // Guest conversation bound to a sessionId
  if (conversation.sessionId && sessionId && conversation.sessionId !== sessionId) {
    throw new ForbiddenError('You do not have access to this conversation');
  }

  return true;
}

export async function upsertCustomerReference({ externalCustomerId, sessionId, displayLabel }) {
  if (!externalCustomerId && !sessionId) return null;

  const filter = externalCustomerId ? { externalCustomerId } : { sessionId };
  const update = {
    $set: {
      lastSeenAt: new Date(),
      isAuthenticated: Boolean(externalCustomerId),
      ...(sessionId ? { sessionId } : {}),
      ...(displayLabel ? { displayLabel } : {}),
    },
    $setOnInsert: {
      ...(externalCustomerId ? { externalCustomerId } : {}),
      totalConversations: 0,
      totalMessages: 0,
    },
  };

  return ChatbotCustomer.findOneAndUpdate(filter, update, {
    new: true,
    upsert: true,
  });
}

export async function initializeConversation({
  language,
  externalCustomerId = null,
  sessionId = null,
}) {
  if (!language || !Object.values(SUPPORTED_LANGUAGES).includes(language)) {
    throw new ValidationError(getLanguageRequiredMessage('en'));
  }

  const customerDoc = await upsertCustomerReference({ externalCustomerId, sessionId });
  const newConversationId = `conv_${crypto.randomUUID()}`;

  const now = new Date();
  const expiresAt = new Date(now.getTime() + env.CHAT_RETENTION_DAYS * 24 * 60 * 60 * 1000);

  const conversation = await Conversation.create({
    conversationId: newConversationId,
    customerRef: customerDoc ? customerDoc._id : null,
    externalCustomerId: externalCustomerId || null,
    sessionId: sessionId || newConversationId,
    title: 'New Conversation',
    language,
    status: CONVERSATION_STATUS.ACTIVE,
    lastMessageAt: now,
    expiresAt,
  });

  if (customerDoc) {
    await ChatbotCustomer.updateOne(
      { _id: customerDoc._id },
      { $inc: { totalConversations: 1 } }
    );
  }

  return {
    conversationId: conversation.conversationId,
    sessionId: conversation.sessionId || conversation.conversationId,
    language: conversation.language,
    welcomeMessage: getWelcomeMessage(conversation.language),
  };
}

export async function getOrCreateConversation({
  conversationId,
  externalCustomerId = null,
  sessionId = null,
  initialMessage = '',
  language = null,
}) {
  const customerDoc = await upsertCustomerReference({ externalCustomerId, sessionId });

  if (conversationId) {
    const existing = await Conversation.findOne({ conversationId });
    if (existing) {
      verifyConversationOwnership(existing, { externalCustomerId, sessionId });

      let dirty = false;
      if (!existing.language) {
        if (!language) {
          throw new ValidationError(getLanguageRequiredMessage('en'));
        }
        existing.language = language;
        dirty = true;
      }

      // Upgrade guest conversation to authenticated customer if they logged in mid-session
      if (!existing.externalCustomerId && externalCustomerId) {
        existing.externalCustomerId = externalCustomerId;
        if (customerDoc) existing.customerRef = customerDoc._id;
        dirty = true;
      }

      if (dirty) {
        await existing.save();
      }
      return { conversation: existing, isNew: false, customerDoc };
    }
  }

  if (!language || !Object.values(SUPPORTED_LANGUAGES).includes(language)) {
    throw new ValidationError(getLanguageRequiredMessage('en'));
  }

  const newConversationId = conversationId || `conv_${crypto.randomUUID()}`;
  const title = initialMessage
    ? initialMessage.trim().slice(0, 60) + (initialMessage.trim().length > 60 ? '...' : '')
    : 'New Conversation';

  const now = new Date();
  const expiresAt = new Date(now.getTime() + env.CHAT_RETENTION_DAYS * 24 * 60 * 60 * 1000);

  const conversation = await Conversation.create({
    conversationId: newConversationId,
    customerRef: customerDoc ? customerDoc._id : null,
    externalCustomerId: externalCustomerId || null,
    sessionId: sessionId || null,
    title,
    language,
    status: CONVERSATION_STATUS.ACTIVE,
    lastMessageAt: now,
    expiresAt,
  });

  if (customerDoc) {
    await ChatbotCustomer.updateOne(
      { _id: customerDoc._id },
      { $inc: { totalConversations: 1 } }
    );
  }

  return { conversation, isNew: true, customerDoc };
}

export async function getRecentHistory(conversationId, limit = env.CHAT_MAX_HISTORY_MESSAGES) {
  const cacheKey = `${CACHE_PREFIX.CONVERSATION_CONTEXT}${conversationId}`;
  const cached = await getCache(cacheKey);
  if (Array.isArray(cached)) {
    return cached.slice(-limit);
  }

  const docs = await Message.find({
    conversationId,
    role: { $in: ['user', 'assistant'] },
  })
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();

  const history = docs.reverse().map((doc) => ({
    role: doc.role,
    content: doc.content,
    ...(Array.isArray(doc.products) && doc.products.length > 0
      ? {
          products: doc.products.slice(0, 5).map((p) => ({
            id: p.id,
            name: p.name,
            price: p.price,
            category: p.category,
            slug: p.slug,
          })),
        }
      : {}),
    createdAt: doc.createdAt,
  }));

  await setCache(cacheKey, history, env.CONVERSATION_CONTEXT_TTL_SECONDS);
  return history;
}

export async function persistConversationTurn({
  conversationId,
  requestId,
  userContent,
  assistantContent,
  products = undefined,
  provider,
  model,
  latencyMs,
  customerRefId = null,
}) {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + env.CHAT_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const docsToInsert = [];

  if (userContent !== undefined && userContent !== null) {
    docsToInsert.push({
      conversationId,
      role: 'user',
      content: userContent,
      requestId: requestId || null,
      expiresAt,
    });
  }

  if (assistantContent !== undefined && assistantContent !== null) {
    docsToInsert.push({
      conversationId,
      role: 'assistant',
      content: assistantContent,
      ...(Array.isArray(products) && products.length > 0 ? { products } : {}),
      requestId: requestId || null,
      provider: provider || null,
      model: model || null,
      latencyMs: typeof latencyMs === 'number' ? latencyMs : null,
      expiresAt,
    });
  }

  if (docsToInsert.length === 0) return [];

  let insertedCount = 0;
  try {
    const inserted = await Message.insertMany(docsToInsert, { ordered: false });
    insertedCount = inserted.length;
  } catch (err) {
    // Duplicate key error on (conversationId, requestId, role) prevents duplicate saves
    if (err?.code === 11000) {
      logger.warn({ conversationId, requestId }, 'Duplicate message write skipped');
      insertedCount = err.insertedDocs ? err.insertedDocs.length : 0;
    } else {
      throw err;
    }
  }

  if (insertedCount > 0) {
    await Conversation.updateOne(
      { conversationId },
      {
        $inc: { messageCount: insertedCount },
        $set: { lastMessageAt: now, expiresAt },
      }
    );

    // Keep all messages in this conversation aligned with the parent conversation's 30-day retention window
    await Message.updateMany(
      { conversationId },
      { $set: { expiresAt } }
    );

    if (customerRefId) {
      await ChatbotCustomer.updateOne(
        { _id: customerRefId },
        { $inc: { totalMessages: insertedCount }, $set: { lastSeenAt: now } }
      );
    }

    await deleteCache(`${CACHE_PREFIX.CONVERSATION_CONTEXT}${conversationId}`);
  }

  return insertedCount;
}

export async function getConversationDetails(conversationId, authContext = {}) {
  const conversation = await Conversation.findOne({ conversationId }).lean();
  if (!conversation) {
    throw new NotFoundError('Conversation not found');
  }

  if (conversation.expiresAt && new Date(conversation.expiresAt).getTime() <= Date.now()) {
    throw new NotFoundError('Conversation not found');
  }

  verifyConversationOwnership(conversation, authContext);

  const messages = await Message.find({ conversationId })
    .sort({ createdAt: 1 })
    .select('role content products provider model latencyMs createdAt')
    .lean();

  return {
    conversation: {
      conversationId: conversation.conversationId,
      title: conversation.title,
      language: conversation.language || null,
      status: conversation.status,
      messageCount: conversation.messageCount,
      lastMessageAt: conversation.lastMessageAt,
      createdAt: conversation.createdAt,
    },
    messages,
  };
}
