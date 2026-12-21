import { Router } from 'express';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { requireAdminAuth, requireAdminRole } from '../../middleware/admin.middleware.js';
import { validateRequest } from '../../middleware/validate.middleware.js';
import { adminLoginRateLimiter } from '../../middleware/rateLimit.middleware.js';
import { ADMIN_ROLES } from '../../constants/index.js';
import {
  adminLoginSchema,
  paginationQuerySchema,
  updateConversationSchema,
  updateToolConfigSchema,
  updateAIProviderSchema,
  updateSettingsSchema,
  updateSecuritySettingsSchema,
  updateSystemPromptSchema,
} from '../../validators/admin.validator.js';
import * as adminController from '../../controllers/admin/admin.controller.js';

const router = Router();

const READ_ROLES = [ADMIN_ROLES.SUPER_ADMIN, ADMIN_ROLES.ADMIN, ADMIN_ROLES.ANALYST];
const WRITE_ROLES = [ADMIN_ROLES.SUPER_ADMIN, ADMIN_ROLES.ADMIN];

// Auth
router.post(
  '/auth/login',
  adminLoginRateLimiter,
  validateRequest({ body: adminLoginSchema }),
  asyncHandler(adminController.login)
);
router.post('/auth/logout', requireAdminAuth, asyncHandler(adminController.logout));
router.get('/auth/me', requireAdminAuth, asyncHandler(adminController.me));

// All routes below require admin authentication
router.use(requireAdminAuth);

// Dashboard
router.get(
  '/dashboard/stats',
  requireAdminRole(...READ_ROLES),
  asyncHandler(adminController.dashboardStats)
);

// Conversations
router.get(
  '/conversations',
  requireAdminRole(...READ_ROLES),
  validateRequest({ query: paginationQuerySchema }),
  asyncHandler(adminController.getConversations)
);
router.get(
  '/conversations/:id',
  requireAdminRole(...READ_ROLES),
  asyncHandler(adminController.getConversation)
);
router.patch(
  '/conversations/:id',
  requireAdminRole(...WRITE_ROLES),
  validateRequest({ body: updateConversationSchema }),
  asyncHandler(adminController.patchConversation)
);

// Customers
router.get(
  '/customers',
  requireAdminRole(...READ_ROLES),
  validateRequest({ query: paginationQuerySchema }),
  asyncHandler(adminController.getCustomers)
);
router.get(
  '/customers/:id',
  requireAdminRole(...READ_ROLES),
  asyncHandler(adminController.getCustomer)
);

// Tools
router.get(
  '/tools',
  requireAdminRole(...READ_ROLES),
  asyncHandler(adminController.getTools)
);
router.get(
  '/tools/executions',
  requireAdminRole(...READ_ROLES),
  validateRequest({ query: paginationQuerySchema }),
  asyncHandler(adminController.getToolExecutions)
);
router.patch(
  '/tools/:id',
  requireAdminRole(...WRITE_ROLES),
  validateRequest({ body: updateToolConfigSchema }),
  asyncHandler(adminController.patchTool)
);

// AI Provider
router.get(
  '/ai-provider',
  requireAdminRole(...READ_ROLES),
  asyncHandler(adminController.getAIProvider)
);
router.patch(
  '/ai-provider',
  requireAdminRole(...WRITE_ROLES),
  validateRequest({ body: updateAIProviderSchema }),
  asyncHandler(adminController.patchAIProvider)
);
router.get(
  '/ai-provider/health',
  requireAdminRole(...READ_ROLES),
  asyncHandler(adminController.getAIProviderHealth)
);

// Usage
router.get(
  '/usage',
  requireAdminRole(...READ_ROLES),
  validateRequest({ query: paginationQuerySchema }),
  asyncHandler(adminController.getUsage)
);
router.get(
  '/usage/summary',
  requireAdminRole(...READ_ROLES),
  validateRequest({ query: paginationQuerySchema }),
  asyncHandler(adminController.getUsageSummary)
);

// Logs & Performance
router.get(
  '/logs',
  requireAdminRole(...READ_ROLES),
  validateRequest({ query: paginationQuerySchema }),
  asyncHandler(adminController.getLogs)
);
router.get(
  '/performance',
  requireAdminRole(...READ_ROLES),
  asyncHandler(adminController.getPerformance)
);

// Settings
router.get(
  '/settings',
  requireAdminRole(...READ_ROLES),
  asyncHandler(adminController.getSettings)
);
router.patch(
  '/settings',
  requireAdminRole(...WRITE_ROLES),
  validateRequest({ body: updateSettingsSchema }),
  asyncHandler(adminController.patchSettings)
);

// Security Settings (restricted to super_admin for modifications)
router.get(
  '/security/settings',
  requireAdminRole(...READ_ROLES),
  asyncHandler(adminController.getSecuritySettings)
);
router.patch(
  '/security/settings',
  requireAdminRole(ADMIN_ROLES.SUPER_ADMIN),
  validateRequest({ body: updateSecuritySettingsSchema }),
  asyncHandler(adminController.patchSecuritySettings)
);

// System Prompt Management
router.get(
  '/system-prompt',
  requireAdminRole(...READ_ROLES),
  asyncHandler(adminController.getSystemPrompt)
);
router.put(
  '/system-prompt',
  requireAdminRole(...WRITE_ROLES),
  validateRequest({ body: updateSystemPromptSchema }),
  asyncHandler(adminController.putSystemPrompt)
);
router.post(
  '/system-prompt/reset',
  requireAdminRole(...WRITE_ROLES),
  asyncHandler(adminController.resetSystemPrompt)
);

export default router;
