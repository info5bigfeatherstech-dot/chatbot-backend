import { z } from 'zod';
import { env } from '../config/env.js';
import { SUPPORTED_LANGUAGES } from '../constants/index.js';

export const languageSchema = z.enum(
  [SUPPORTED_LANGUAGES.EN, SUPPORTED_LANGUAGES.HI_EN],
  {
    errorMap: () => ({
      message: `language must be either "${SUPPORTED_LANGUAGES.EN}" or "${SUPPORTED_LANGUAGES.HI_EN}"`,
    }),
  }
);

export const initConversationBodySchema = z.object({
  language: languageSchema,
  sessionId: z.string().trim().min(1).max(128).optional().nullable(),
});

export const sendMessageBodySchema = z.object({
  message: z
    .string({ required_error: 'message is required' })
    .trim()
    .min(1, 'message cannot be empty')
    .max(
      env.CHAT_MAX_MESSAGE_LENGTH,
      `message cannot exceed ${env.CHAT_MAX_MESSAGE_LENGTH} characters`
    ),
  language: languageSchema.optional(),
  conversationId: z.string().trim().min(1).max(128).optional().nullable(),
  sessionId: z.string().trim().min(1).max(128).optional().nullable(),
  requestId: z.string().trim().min(1).max(128).optional(),
});

export const conversationIdParamSchema = z.object({
  id: z.string().trim().min(1, 'Conversation ID is required').max(128),
});

export const sessionOpenBodySchema = z.object({
  conversationId: z.string().trim().min(1).max(128).optional().nullable(),
  sessionId: z.string().trim().min(1).max(128).optional().nullable(),
  language: languageSchema.optional().nullable(),
});

export const sessionCloseBodySchema = z.object({
  conversationId: z.string().trim().min(1).max(128).optional().nullable(),
  sessionId: z.string().trim().min(1).max(128).optional().nullable(),
});

export const sessionHeartbeatBodySchema = z.object({
  conversationId: z.string().trim().min(1).max(128).optional().nullable(),
  sessionId: z.string().trim().min(1).max(128).optional().nullable(),
});
