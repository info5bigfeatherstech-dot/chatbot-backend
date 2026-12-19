import crypto from 'node:crypto';
import { chatService } from '../services/chat.service.js';
import {
  getConversationDetails,
  initializeConversation,
} from '../services/conversation.service.js';
import {
  openOrRestoreSession,
  closeSession,
  touchSession,
  createOrRefreshSession,
} from '../services/session.service.js';
import { getDatabaseStatus } from '../config/database.js';
import { getRedisStatus } from '../config/redis.js';
import { getAIProvider } from '../providers/providerFactory.js';
import { env } from '../config/env.js';
import { ServiceUnavailableError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export async function initConversation(req, res) {
  const data = await initializeConversation({
    language: req.body.language,
    externalCustomerId: req.customerAuth?.externalCustomerId || null,
    sessionId: req.body.sessionId || req.customerAuth?.sessionId || null,
  });
  await createOrRefreshSession({
    conversationId: data.conversationId,
    externalCustomerId: req.customerAuth?.externalCustomerId || null,
    sessionId: data.sessionId || req.customerAuth?.sessionId || null,
    language: data.language,
  });
  res.status(201).json({
    success: true,
    data,
  });
}

export async function postMessage(req, res) {
  const { message, language, conversationId, requestId: bodyRequestId } = req.body;
  const requestId = bodyRequestId || `req_${crypto.randomUUID()}`;
  const reqStart = Date.now();
  const abortController = new AbortController();

  logger.info(
    { stage: 'backend_request_received', requestId, conversationId: conversationId || null, route: '/api/chat/message' },
    'Chat request received'
  );

  const timeoutId = setTimeout(() => abortController.abort('CHAT_TIMEOUT'), env.CHAT_TIMEOUT_MS);
  res.on('close', () => {
    if (!res.writableEnded) {
      logger.warn({ stage: 'client_disconnected', requestId }, 'Client closed connection early');
      abortController.abort('CLIENT_DISCONNECTED');
    }
  });

  try {
    const result = await chatService.processMessage({
      message,
      language: language || null,
      conversationId: conversationId || null,
      requestId,
      authContext: req.customerAuth,
      signal: abortController.signal,
    });

    logger.info(
      { stage: 'final_response_sent', requestId, totalMs: Date.now() - reqStart },
      'Chat response sent'
    );

    res.status(200).json({
      success: true,
      data: result,
    });
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function streamMessage(req, res) {
  if (!env.CHAT_STREAM_ENABLED) {
    throw new ServiceUnavailableError('Streaming is currently disabled');
  }

  const { message, language, conversationId, requestId: bodyRequestId } = req.body;
  const requestId = bodyRequestId || `req_${crypto.randomUUID()}`;
  const reqStart = Date.now();
  const abortController = new AbortController();

  logger.info(
    { stage: 'backend_request_received', requestId, conversationId: conversationId || null, route: '/api/chat/stream' },
    'Chat stream request received'
  );

  const timeoutId = setTimeout(() => abortController.abort('CHAT_TIMEOUT'), env.CHAT_TIMEOUT_MS);

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const sendSseEvent = (eventName, payload) => {
    if (res.writableEnded || abortController.signal.aborted) return;
    res.write(`event: ${eventName}\n`);
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  res.on('close', () => {
    if (!res.writableEnded) {
      logger.warn({ stage: 'client_disconnected', requestId }, 'SSE client disconnected early');
      abortController.abort('CLIENT_DISCONNECTED');
    }
  });

  try {
    await chatService.streamMessage({
      message,
      language: language || null,
      conversationId: conversationId || null,
      requestId,
      authContext: req.customerAuth,
      signal: abortController.signal,
      onEvent: sendSseEvent,
    });
    logger.info(
      { stage: 'final_response_sent', requestId, totalMs: Date.now() - reqStart },
      'Chat stream completed'
    );
  } finally {
    clearTimeout(timeoutId);
    if (!res.writableEnded) {
      res.end();
    }
  }
}

export async function getConversation(req, res) {
  const data = await getConversationDetails(req.params.id, req.customerAuth);
  res.status(200).json({
    success: true,
    data,
  });
}

export async function openChatSession(req, res) {
  const data = await openOrRestoreSession({
    authContext: req.customerAuth,
    sessionId: req.body?.sessionId || req.customerAuth?.sessionId || null,
    conversationId: req.body?.conversationId || null,
    language: req.body?.language || null,
  });
  res.status(200).json({
    success: true,
    data,
  });
}

export async function closeChatSession(req, res) {
  const data = await closeSession({
    authContext: req.customerAuth,
    conversationId: req.body?.conversationId || null,
    sessionId: req.body?.sessionId || req.customerAuth?.sessionId || null,
  });
  res.status(200).json({
    success: true,
    data,
  });
}

export async function heartbeatChatSession(req, res) {
  const data = await touchSession({
    authContext: req.customerAuth,
    conversationId: req.body?.conversationId || null,
    sessionId: req.body?.sessionId || req.customerAuth?.sessionId || null,
  });
  res.status(200).json({
    success: true,
    data,
  });
}

export async function getChatHealth(_req, res) {
  const db = getDatabaseStatus();
  const redis = getRedisStatus();
  const provider = getAIProvider();
  const ai = await provider.checkHealth();

  const overallHealthy = db.connected && ai.healthy;

  res.status(overallHealthy ? 200 : 503).json({
    success: overallHealthy,
    data: {
      status: overallHealthy ? 'healthy' : 'degraded',
      timestamp: new Date().toISOString(),
      services: {
        database: db,
        redis,
        aiProvider: ai,
      },
    },
  });
}
