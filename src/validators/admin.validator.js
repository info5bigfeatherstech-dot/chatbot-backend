import { z } from 'zod';
import { CONVERSATION_STATUS } from '../constants/index.js';

export const adminLoginSchema = z.object({
  email: z.string().trim().email('Valid email is required'),
  password: z.string().min(1, 'Password is required'),
});

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(200).optional(),
  status: z.string().trim().max(50).optional(),
  level: z.enum(['info', 'warn', 'error']).optional(),
  category: z.string().trim().max(100).optional(),
  provider: z.string().trim().max(50).optional(),
  toolName: z.string().trim().max(100).optional(),
  startDate: z.string().datetime().optional(),
  endDate: z.string().datetime().optional(),
});

export const updateConversationSchema = z.object({
  status: z.enum(Object.values(CONVERSATION_STATUS)).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  adminNotes: z.string().max(2000).optional(),
});

export const updateToolConfigSchema = z.object({
  enabled: z.boolean().optional(),
  requiresAuth: z.boolean().optional(),
  timeoutMs: z.coerce.number().int().min(500).max(60000).optional(),
  description: z.string().max(500).optional(),
});

export const updateAIProviderSchema = z.object({
  provider: z.enum(['gemini', 'groq', 'ollama', 'openai']).optional(),
  model: z.string().trim().min(1).max(120).optional(),
  temperature: z.coerce.number().min(0).max(2).optional(),
  systemPrompt: z.string().trim().min(10).max(4000).optional(),
});

export const updateSettingsSchema = z.object({
  settings: z
    .array(
      z.object({
        key: z.enum([
          'chat.botName',
          'chat.welcomeMessage',
          'chat.fallbackMessage',
          'chat.maxHistoryMessages',
          'chat.streamEnabled',
          'chat.sessionTimeoutSeconds',
          'chat.defaultLanguage',
          'chat.supportedLanguages',
          'chat.hinglishRomanOnly',
          'chat.maintenanceMode',
          'chat.maintenanceMessage',
        ]),
        value: z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]),
        description: z.string().max(300).optional(),
      })
    )
    .min(1),
});

export const updateSecuritySettingsSchema = z.object({
  rateLimitMaxRequests: z.coerce.number().int().min(1).max(1000).optional(),
  rateLimitWindowMs: z.coerce.number().int().min(1000).max(3600000).optional(),
  requireCustomerAuthForOrders: z.boolean().optional(),
  maxMessageLength: z.coerce.number().int().min(50).max(20000).optional(),
});

export const updateSystemPromptSchema = z.object({
  content: z
    .string({ required_error: 'System prompt content is required' })
    .trim()
    .min(10, 'System prompt must be at least 10 characters')
    .max(8000, 'System prompt cannot exceed 8000 characters'),
});
