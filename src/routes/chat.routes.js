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
  initConversation,
  postMessage,
  streamMessage,
  getConversation,
  getChatHealth,
  openChatSession,
  closeChatSession,
  heartbeatChatSession,
} from '../controllers/chat.controller.js';

const router = Router();

router.get('/health', asyncHandler(getChatHealth));

router.post(
  '/conversations',
  optionalCustomerAuth,
  validateRequest({ body: initConversationBodySchema }),
  asyncHandler(initConversation)
);

router.post(
  '/message',
  optionalCustomerAuth,
  chatRateLimiter,
  validateRequest({ body: sendMessageBodySchema }),
  asyncHandler(postMessage)
);

router.post(
  '/stream',
  optionalCustomerAuth,
  chatRateLimiter,
  validateRequest({ body: sendMessageBodySchema }),
  asyncHandler(streamMessage)
);

router.get(
  '/conversations/:id',
  optionalCustomerAuth,
  validateRequest({ params: conversationIdParamSchema }),
  asyncHandler(getConversation)
);

router.post(
  '/sessions/open',
  optionalCustomerAuth,
  validateRequest({ body: sessionOpenBodySchema }),
  asyncHandler(openChatSession)
);

router.post(
  '/sessions/close',
  optionalCustomerAuth,
  validateRequest({ body: sessionCloseBodySchema }),
  asyncHandler(closeChatSession)
);

router.post(
  '/sessions/heartbeat',
  optionalCustomerAuth,
  validateRequest({ body: sessionHeartbeatBodySchema }),
  asyncHandler(heartbeatChatSession)
);

export default router;
