import crypto from 'node:crypto';
import { Router } from 'express';
import { asyncHandler } from '../utils/asyncHandler.js';
import { optionalCustomerAuth } from '../middleware/auth.middleware.js';
import { validateRequest } from '../middleware/validate.middleware.js';
import { chatRateLimiter } from '../middleware/rateLimit.middleware.js';
import {
  initConversationBodySchema,
  sendMessageBodySchema,
  conversationIdParamSchema,
  sessionOpenBodySchema,
  sessionCloseBodySchema,
  sessionHeartbeatBodySchema,
} from '../validators/chat.validator.js';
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
  requireActiveSession,
} from '../services/session.service.js';
import { env } from '../config/env.js';
import { ServiceUnavailableError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

const router = Router();

/**
 * Initialize a new ShopMate conversation with a mandatory validated language ('en' | 'hi-en').
 * Does not trigger any AI request.
 */
router.post(
  '/init',
  optionalCustomerAuth,
  validateRequest({ body: initConversationBodySchema }),
  asyncHandler(async (req, res) => {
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
      sessionId: data.conversationId,
      language: data.language,
      welcomeMessage: data.welcomeMessage,
      ttlSeconds: env.CHAT_SESSION_TTL_SECONDS,
    });
  })
);

/**
 * Restore an existing conversation's language and message history.
 */
router.get(
  '/chat/:id',
  optionalCustomerAuth,
  validateRequest({ params: conversationIdParamSchema }),
  asyncHandler(async (req, res) => {
    await requireActiveSession({
      authContext: req.customerAuth,
      sessionId: req.params.id,
      conversationId: req.params.id,
    });
    const data = await getConversationDetails(req.params.id, req.customerAuth);
    res.status(200).json({
      success: true,
      sessionId: data.conversation.conversationId,
      language: data.conversation.language,
      messages: data.messages,
      ttlSeconds: env.CHAT_SESSION_TTL_SECONDS,
    });
  })
);

/**
 * Compatibility adapter for ShopmateChatWidget (/api/shopmate/chat).
 */
router.post(
  '/chat',
  optionalCustomerAuth,
  chatRateLimiter,
  validateRequest({ body: sendMessageBodySchema }),
  asyncHandler(async (req, res) => {
    const { message, language, conversationId, sessionId, requestId: bodyRequestId } = req.body;
    const requestId = bodyRequestId || `req_${crypto.randomUUID()}`;
    const reqStart = Date.now();
    const abortController = new AbortController();
    const activeConversationId = conversationId || sessionId || null;
    await requireActiveSession({
      authContext: req.customerAuth,
      sessionId: activeConversationId,
      conversationId: activeConversationId,
    });
    await touchSession({
      authContext: req.customerAuth,
      sessionId: activeConversationId,
      conversationId: activeConversationId,
    });

    logger.info(
      {
        stage: 'backend_request_received',
        requestId,
        sessionId: conversationId || sessionId || null,
        route: '/api/shopmate/chat',
      },
      'ShopMate chat request received'
    );

    const timeoutId = setTimeout(() => abortController.abort('CHAT_TIMEOUT'), env.CHAT_TIMEOUT_MS);

    res.on('close', () => {
      if (!res.writableEnded) {
        logger.warn({ stage: 'client_disconnected', requestId }, 'ShopMate client closed connection early');
        abortController.abort('CLIENT_DISCONNECTED');
      }
    });

    try {
      const result = await chatService.processMessage({
        message,
        language: language || null,
        conversationId: conversationId || sessionId || null,
        requestId,
        authContext: req.customerAuth,
        signal: abortController.signal,
      });

      logger.info(
        { stage: 'final_response_sent', requestId, totalMs: Date.now() - reqStart },
        'ShopMate chat response sent'
      );

      res.status(200).json({
        success: true,
        sessionId: result.conversationId,
        message: result.message.content,
        language: result.language,
        products: Array.isArray(result.products) ? result.products : [],
        orders: Array.isArray(result.orders) ? result.orders : [],
        provider: result.provider,
        model: result.model,
        usage: result.usage,
      });
    } finally {
      clearTimeout(timeoutId);
    }
  })
);

router.post(
  '/stream',
  optionalCustomerAuth,
  chatRateLimiter,
  validateRequest({ body: sendMessageBodySchema }),
  asyncHandler(async (req, res) => {
    if (!env.CHAT_STREAM_ENABLED) {
      throw new ServiceUnavailableError('Streaming is currently disabled');
    }

    const { message, language, conversationId, sessionId, requestId: bodyRequestId } = req.body;
    const requestId = bodyRequestId || `req_${crypto.randomUUID()}`;
    const abortController = new AbortController();
    const timeoutId = setTimeout(() => abortController.abort('CHAT_TIMEOUT'), env.CHAT_TIMEOUT_MS);
    const activeConversationId = conversationId || sessionId || null;
    await requireActiveSession({
      authContext: req.customerAuth,
      sessionId: activeConversationId,
      conversationId: activeConversationId,
    });
    await touchSession({
      authContext: req.customerAuth,
      sessionId: activeConversationId,
      conversationId: activeConversationId,
    });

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
        abortController.abort('CLIENT_DISCONNECTED');
      }
    });

    try {
      await chatService.streamMessage({
        message,
        language: language || null,
        conversationId: conversationId || sessionId || null,
        requestId,
        authContext: req.customerAuth,
        signal: abortController.signal,
        onEvent: sendSseEvent,
      });
    } finally {
      clearTimeout(timeoutId);
      if (!res.writableEnded) {
        res.end();
      }
    }
  })
);

router.delete(
  '/chat/:id',
  optionalCustomerAuth,
  validateRequest({ params: conversationIdParamSchema }),
  asyncHandler(async (req, res) => {
    const data = await closeSession({
      authContext: req.customerAuth,
      conversationId: req.params.id,
      sessionId: req.params.id,
    });
    res.status(200).json({ success: true, data });
  })
);

router.post(
  '/sessions/open',
  optionalCustomerAuth,
  validateRequest({ body: sessionOpenBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await openOrRestoreSession({
      authContext: req.customerAuth,
      sessionId: req.body?.sessionId || req.customerAuth?.sessionId || null,
      conversationId: req.body?.conversationId || null,
      language: req.body?.language || null,
    });
    res.status(200).json({ success: true, data });
  })
);

router.post(
  '/sessions/close',
  optionalCustomerAuth,
  validateRequest({ body: sessionCloseBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await closeSession({
      authContext: req.customerAuth,
      conversationId: req.body?.conversationId || null,
      sessionId: req.body?.sessionId || req.customerAuth?.sessionId || null,
    });
    res.status(200).json({ success: true, data });
  })
);

router.post(
  '/sessions/heartbeat',
  optionalCustomerAuth,
  validateRequest({ body: sessionHeartbeatBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await touchSession({
      authContext: req.customerAuth,
      conversationId: req.body?.conversationId || null,
      sessionId: req.body?.sessionId || req.customerAuth?.sessionId || null,
    });
    res.status(200).json({ success: true, data });
  })
);

export default router;
