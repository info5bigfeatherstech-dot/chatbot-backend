import * as adminService from '../../services/admin/admin.service.js';
import * as systemPromptService from '../../services/systemPrompt.service.js';
import { recordSystemLog } from '../../services/usage.service.js';

export async function login(req, res) {
  const data = await adminService.loginAdmin(req.body);
  res.status(200).json({ success: true, data });
}

export async function logout(req, res) {
  await recordSystemLog({
    level: 'info',
    category: 'admin_auth',
    message: `Admin logged out: ${req.admin.email}`,
    actorId: req.admin.id,
  });
  res.status(200).json({
    success: true,
    data: { message: 'Logged out successfully' },
  });
}

export async function me(req, res) {
  res.status(200).json({
    success: true,
    data: { admin: req.admin },
  });
}

export async function dashboardStats(req, res) {
  const data = await adminService.getDashboardStats(req.query?.days);
  res.status(200).json({ success: true, data });
}

export async function getConversations(req, res) {
  const data = await adminService.listConversations(req.query);
  res.status(200).json({ success: true, data });
}

export async function getConversation(req, res) {
  const data = await adminService.getConversationById(req.params.id);
  res.status(200).json({ success: true, data });
}

export async function patchConversation(req, res) {
  const data = await adminService.updateConversationById(req.params.id, req.body, req.admin.id);
  res.status(200).json({ success: true, data });
}

export async function getCustomers(req, res) {
  const data = await adminService.listCustomers(req.query);
  res.status(200).json({ success: true, data });
}

export async function getCustomer(req, res) {
  const data = await adminService.getCustomerById(req.params.id);
  res.status(200).json({ success: true, data });
}

export async function getTools(_req, res) {
  const data = await adminService.listTools();
  res.status(200).json({ success: true, data });
}

export async function getToolExecutions(req, res) {
  const data = await adminService.listToolExecutions(req.query);
  res.status(200).json({ success: true, data });
}

export async function patchTool(req, res) {
  const data = await adminService.updateToolConfig(req.params.id, req.body, req.admin.id);
  res.status(200).json({ success: true, data });
}

export async function getAIProvider(_req, res) {
  const data = await adminService.getAIProviderConfig();
  res.status(200).json({ success: true, data });
}

export async function patchAIProvider(req, res) {
  const data = await adminService.updateAIProviderConfig(req.body, req.admin.id);
  res.status(200).json({ success: true, data });
}

export async function getAIProviderHealth(_req, res) {
  const data = await adminService.checkAIProviderHealth();
  res.status(data.healthy ? 200 : 503).json({ success: data.healthy, data });
}

export async function getUsage(req, res) {
  const data = await adminService.listUsageLogs(req.query);
  res.status(200).json({ success: true, data });
}

export async function getUsageSummary(req, res) {
  const data = await adminService.getUsageSummary(req.query);
  res.status(200).json({ success: true, data });
}

export async function getLogs(req, res) {
  const data = await adminService.listSystemLogs(req.query);
  res.status(200).json({ success: true, data });
}

export async function getPerformance(_req, res) {
  const data = await adminService.getPerformanceMetrics();
  res.status(200).json({ success: true, data });
}

export async function getSettings(_req, res) {
  const data = await adminService.getGeneralSettings();
  res.status(200).json({ success: true, data });
}

export async function patchSettings(req, res) {
  const data = await adminService.updateGeneralSettings(req.body.settings, req.admin.id);
  res.status(200).json({ success: true, data });
}

export async function getSecuritySettings(_req, res) {
  const data = await adminService.getSecuritySettings();
  res.status(200).json({ success: true, data });
}

export async function patchSecuritySettings(req, res) {
  const data = await adminService.updateSecuritySettings(req.body, req.admin.id);
  res.status(200).json({ success: true, data });
}

export async function getSystemPrompt(req, res) {
  const data = await systemPromptService.getSystemPromptState({
    historyLimit: Number(req.query?.limit) || 20,
  });
  res.status(200).json({ success: true, data });
}

export async function putSystemPrompt(req, res) {
  const data = await systemPromptService.updateSystemPrompt({
    content: req.body.content,
    admin: req.admin,
  });
  res.status(200).json({ success: true, data });
}

export async function resetSystemPrompt(req, res) {
  const data = await systemPromptService.resetSystemPrompt({
    admin: req.admin,
  });
  res.status(200).json({ success: true, data });
}
