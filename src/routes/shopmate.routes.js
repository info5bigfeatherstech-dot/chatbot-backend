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
import {
  initShopmateConversation,
  getShopmateConversation,
  postShopmateChat,
  streamShopmateChat,
  deleteShopmateConversation,
  openShopmateSession,
  closeShopmateSession,
  heartbeatShopmateSession,
} from '../controllers/shopmate.controller.js';

const router = Router();

router.post(
  '/init',
  optionalCustomerAuth,
  validateRequest({ body: initConversationBodySchema }),
  asyncHandler(initShopmateConversation)
);

router.get(
  '/chat/:id',
  optionalCustomerAuth,
  validateRequest({ params: conversationIdParamSchema }),
  asyncHandler(getShopmateConversation)
);

router.post(
  '/chat',
  optionalCustomerAuth,
  chatRateLimiter,
  validateRequest({ body: sendMessageBodySchema }),
  asyncHandler(postShopmateChat)
);

router.post(
  '/stream',
  optionalCustomerAuth,
  chatRateLimiter,
  validateRequest({ body: sendMessageBodySchema }),
  asyncHandler(streamShopmateChat)
);

router.delete(
  '/chat/:id',
  optionalCustomerAuth,
  validateRequest({ params: conversationIdParamSchema }),
  asyncHandler(deleteShopmateConversation)
);

router.post(
  '/sessions/open',
  optionalCustomerAuth,
  validateRequest({ body: sessionOpenBodySchema }),
  asyncHandler(openShopmateSession)
);

router.post(
  '/sessions/close',
  optionalCustomerAuth,
  validateRequest({ body: sessionCloseBodySchema }),
  asyncHandler(closeShopmateSession)
);

router.post(
  '/sessions/heartbeat',
  optionalCustomerAuth,
  validateRequest({ body: sessionHeartbeatBodySchema }),
  asyncHandler(heartbeatShopmateSession)
);

export default router;
