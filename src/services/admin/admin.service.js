import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { AdminUser } from "../../models/AdminUser.js";
import { Conversation } from "../../models/Conversation.js";
import { Message } from "../../models/Message.js";
import { ChatbotCustomer } from "../../models/ChatbotCustomer.js";
import { ToolConfiguration } from "../../models/ToolConfiguration.js";
import { ToolExecution } from "../../models/ToolExecution.js";
import { UsageLog } from "../../models/UsageLog.js";
import { ChatbotSetting } from "../../models/ChatbotSetting.js";
import { SystemLog } from "../../models/SystemLog.js";
import { toolRegistry } from "../../tools/registry.js";
import {
  getAIProvider,
  resetAIProviderCache,
} from "../../providers/providerFactory.js";
import { recordSystemLog } from "../usage.service.js";
import { env } from "../../config/env.js";
import {
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from "../../utils/errors.js";

function buildPagination(page, limit, total) {
  return {
    page,
    limit,
    total,
    totalPages: Math.ceil(total / limit) || 1,
  };
}

export async function loginAdmin({ email, password }) {
  const admin = await AdminUser.findOne({ email: email.toLowerCase() }).select(
    "+passwordHash",
  );
  if (!admin || !admin.isActive) {
    throw new UnauthorizedError("Invalid email or password");
  }

  const valid = await admin.comparePassword(password);
  if (!valid) {
    throw new UnauthorizedError("Invalid email or password");
  }

  admin.lastLoginAt = new Date();
  await admin.save();

  const token = jwt.sign(
    {
      sub: admin._id.toString(),
      role: admin.role,
      type: "admin",
    },
    env.JWT_SECRET,
    { expiresIn: env.JWT_EXPIRES_IN },
  );

  await recordSystemLog({
    level: "info",
    category: "admin_auth",
    message: `Admin logged in: ${admin.email}`,
    actorId: admin._id.toString(),
  });

  return {
    token,
    expiresIn: env.JWT_EXPIRES_IN,
    admin: admin.toSafeJSON(),
  };
}

export async function getDashboardStats(rangeDays = 7) {
  const days = Math.min(Math.max(Number(rangeDays) || 7, 1), 90);
  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const sinceRange = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const [
    totalConversations,
    activeConversations,
    totalMessages,
    totalCustomers,
    totalToolExecutions,
    successfulToolExecutions,
    failedToolExecutions,
    usageAgg,
    recent24hConversations,
    aiProviderCfg,
    dailyConvs,
    dailyUsage,
  ] = await Promise.all([
    Conversation.countDocuments(),
    Conversation.countDocuments({ status: "active" }),
    Message.countDocuments(),
    ChatbotCustomer.countDocuments(),
    ToolExecution.countDocuments(),
    ToolExecution.countDocuments({ status: "success" }),
    ToolExecution.countDocuments({ status: { $ne: "success" } }),
    UsageLog.aggregate([
      {
        $group: {
          _id: null,
          totalRequests: { $sum: 1 },
          totalTokens: { $sum: "$totalTokens" },
          avgLatencyMs: { $avg: "$latencyMs" },
        },
      },
    ]),
    Conversation.countDocuments({ createdAt: { $gte: since24h } }),
    getAIProviderConfig(),
    Conversation.aggregate([
      { $match: { createdAt: { $gte: sinceRange } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
          conversations: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    UsageLog.aggregate([
      { $match: { createdAt: { $gte: sinceRange } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
          requests: { $sum: 1 },
          tokens: { $sum: "$totalTokens" },
          avgLatencyMs: { $avg: "$latencyMs" },
        },
      },
      { $sort: { _id: 1 } },
    ]),
  ]);

  const usageStats = usageAgg[0] || {
    totalRequests: 0,
    totalTokens: 0,
    avgLatencyMs: 0,
  };

  const dailyMap = new Map();
  for (const row of dailyConvs) {
    dailyMap.set(row._id, {
      date: row._id,
      conversations: row.conversations,
      requests: 0,
      tokens: 0,
      avgLatencyMs: 0,
    });
  }
  for (const row of dailyUsage) {
    const existing = dailyMap.get(row._id) || {
      date: row._id,
      conversations: 0,
      requests: 0,
      tokens: 0,
      avgLatencyMs: 0,
    };
    existing.requests = row.requests;
    existing.tokens = row.tokens;
    existing.avgLatencyMs = Math.round(row.avgLatencyMs || 0);
    dailyMap.set(row._id, existing);
  }
  const dailyActivity = Array.from(dailyMap.values()).sort((a, b) =>
    a.date.localeCompare(b.date),
  );

  return {
    conversations: {
      total: totalConversations,
      active: activeConversations,
      last24h: recent24hConversations,
    },
    messages: {
      total: totalMessages,
    },
    customers: {
      total: totalCustomers,
    },
    tools: {
      totalExecutions: totalToolExecutions,
      successfulExecutions: successfulToolExecutions,
      failedExecutions: failedToolExecutions,
    },
    aiProvider: {
      provider: aiProviderCfg.provider,
      model: aiProviderCfg.model,
    },
    aiUsage: {
      totalRequests: usageStats.totalRequests,
      totalTokens: usageStats.totalTokens,
      avgLatencyMs: Math.round(usageStats.avgLatencyMs || 0),
    },
    dailyActivity,
  };
}

export async function listConversations({
  page = 1,
  limit = 20,
  status,
  search,
}) {
  const filter = {};
  if (status) filter.status = status;
  if (search) {
    filter.$or = [
      { conversationId: { $regex: search, $options: "i" } },
      { title: { $regex: search, $options: "i" } },
      { externalCustomerId: { $regex: search, $options: "i" } },
    ];
  }

  const skip = (page - 1) * limit;
  const [items, total] = await Promise.all([
    Conversation.find(filter)
      .sort({ lastMessageAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Conversation.countDocuments(filter),
  ]);

  return { items, pagination: buildPagination(page, limit, total) };
}

export async function getConversationById(id) {
  const query = mongoose.Types.ObjectId.isValid(id)
    ? { $or: [{ _id: id }, { conversationId: id }] }
    : { conversationId: id };

  const conversation = await Conversation.findOne(query).lean();
  if (!conversation) {
    throw new NotFoundError("Conversation not found");
  }

  const [messages, toolExecutions] = await Promise.all([
    Message.find({ conversationId: conversation.conversationId })
      .sort({ createdAt: 1 })
      .lean(),
    ToolExecution.find({ conversationId: conversation.conversationId })
      .sort({ createdAt: 1 })
      .lean(),
  ]);

  return { conversation, messages, toolExecutions };
}

export async function updateConversationById(id, updates, adminId) {
  const query = mongoose.Types.ObjectId.isValid(id)
    ? { $or: [{ _id: id }, { conversationId: id }] }
    : { conversationId: id };

  const updated = await Conversation.findOneAndUpdate(
    query,
    { $set: updates },
    { new: true },
  ).lean();

  if (!updated) {
    throw new NotFoundError("Conversation not found");
  }

  await recordSystemLog({
    level: "info",
    category: "conversation_update",
    message: `Conversation ${updated.conversationId} updated`,
    actorId: adminId,
    metadata: updates,
  });

  return updated;
}

export async function listCustomers({ page = 1, limit = 20, search }) {
  const filter = {};
  if (search) {
    filter.$or = [
      { externalCustomerId: { $regex: search, $options: "i" } },
      { sessionId: { $regex: search, $options: "i" } },
      { displayLabel: { $regex: search, $options: "i" } },
    ];
  }

  const skip = (page - 1) * limit;
  const [items, total] = await Promise.all([
    ChatbotCustomer.find(filter)
      .sort({ lastSeenAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    ChatbotCustomer.countDocuments(filter),
  ]);

  return { items, pagination: buildPagination(page, limit, total) };
}

export async function getCustomerById(id) {
  const query = mongoose.Types.ObjectId.isValid(id)
    ? { $or: [{ _id: id }, { externalCustomerId: id }] }
    : { externalCustomerId: id };

  const customer = await ChatbotCustomer.findOne(query).lean();
  if (!customer) {
    throw new NotFoundError("Customer not found");
  }

  const convFilter = customer.externalCustomerId
    ? { externalCustomerId: customer.externalCustomerId }
    : { customerRef: customer._id };

  const conversations = await Conversation.find(convFilter)
    .sort({ lastMessageAt: -1 })
    .limit(20)
    .lean();

  return { customer, recentConversations: conversations };
}

export async function listTools() {
  const registered = toolRegistry.list();
  const dbConfigs = await ToolConfiguration.find().lean();
  const configMap = new Map(dbConfigs.map((c) => [c.toolName, c]));

  return registered.map((tool) => {
    const cfg = configMap.get(tool.name);
    return {
      id: cfg?._id?.toString() || tool.name,
      toolName: tool.name,
      description: cfg?.description || tool.description,
      enabled: cfg ? cfg.enabled : true,
      requiresAuth: cfg?.requiresAuth ?? tool.requiresAuth,
      timeoutMs: cfg?.timeoutMs ?? env.ECOMMERCE_API_TIMEOUT_MS,
      updatedAt: cfg?.updatedAt || null,
    };
  });
}

export async function listToolExecutions({
  page = 1,
  limit = 20,
  toolName,
  status,
  startDate,
  endDate,
}) {
  const filter = {};
  if (toolName) filter.toolName = toolName;
  if (status) filter.status = status;
  if (startDate || endDate) {
    filter.createdAt = {};
    if (startDate) filter.createdAt.$gte = new Date(startDate);
    if (endDate) filter.createdAt.$lte = new Date(endDate);
  }

  const skip = (page - 1) * limit;
  const [items, total] = await Promise.all([
    ToolExecution.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    ToolExecution.countDocuments(filter),
  ]);

  return { items, pagination: buildPagination(page, limit, total) };
}

export async function updateToolConfig(idOrName, updates, adminId) {
  let toolName = idOrName;
  if (mongoose.Types.ObjectId.isValid(idOrName)) {
    const existingById = await ToolConfiguration.findById(idOrName).lean();
    if (!existingById) {
      throw new NotFoundError("Tool configuration not found");
    }
    toolName = existingById.toolName;
  }

  const registered = toolRegistry.get(toolName);
  if (!registered) {
    throw new NotFoundError(`Tool "${toolName}" is not registered`);
  }

  const updated = await ToolConfiguration.findOneAndUpdate(
    { toolName },
    {
      $set: {
        ...updates,
        updatedBy: adminId,
      },
      $setOnInsert: {
        toolName,
        description: updates.description ?? registered.description,
        requiresAuth: updates.requiresAuth ?? registered.requiresAuth,
      },
    },
    { new: true, upsert: true },
  ).lean();

  await recordSystemLog({
    level: "info",
    category: "tool_config",
    message: `Tool configuration updated: ${toolName}`,
    actorId: adminId,
    metadata: updates,
  });

  return updated;
}

export async function getAIProviderConfig() {
  const settings = await ChatbotSetting.find({
    key: {
      $in: ["ai.provider", "ai.model", "ai.temperature", "ai.systemPrompt"],
    },
  }).lean();

  const map = new Map(settings.map((s) => [s.key, s.value]));
  const activeProvider = map.get("ai.provider") || env.AI_PROVIDER;
  const activeModel =
    map.get("ai.model") ||
    (activeProvider === "gemini"
      ? env.GEMINI_MODEL
      : activeProvider === "groq"
        ? env.GROQ_MODEL
        : activeProvider === "openai"
          ? env.OPENAI_MODEL
          : env.OLLAMA_MODEL);

  return {
    provider: activeProvider,
    model: activeModel,
    temperature: map.get("ai.temperature") ?? 0.4,
    systemPrompt: map.get("ai.systemPrompt") || null,
    supportedProviders: ["gemini", "groq", "ollama", "openai"],
    geminiConfigured: Boolean(env.GEMINI_API_KEY && env.GEMINI_MODEL),
    groqConfigured: Boolean(env.GROQ_API_KEY && env.GROQ_MODEL),
    openaiConfigured: Boolean(env.OPENAI_API_KEY && env.OPENAI_MODEL),
  };
}

export async function updateAIProviderConfig(updates, adminId) {
  if (updates.provider === "openai" && !env.OPENAI_API_KEY) {
    throw new ValidationError(
      "Cannot switch to OpenAI because OPENAI_API_KEY is not configured in environment",
    );
  }

  const ops = [];
  if (updates.provider !== undefined) {
    ops.push({ key: "ai.provider", value: updates.provider });
  }
  if (updates.model !== undefined) {
    ops.push({ key: "ai.model", value: updates.model });
  }
  if (updates.temperature !== undefined) {
    ops.push({ key: "ai.temperature", value: updates.temperature });
  }
  if (updates.systemPrompt !== undefined) {
    ops.push({ key: "ai.systemPrompt", value: updates.systemPrompt });
  }

  await Promise.all(
    ops.map((item) =>
      ChatbotSetting.findOneAndUpdate(
        { key: item.key },
        { $set: { value: item.value, category: "ai", updatedBy: adminId } },
        { upsert: true, new: true },
      ),
    ),
  );

  resetAIProviderCache();

  await recordSystemLog({
    level: "info",
    category: "ai_provider",
    message: "AI provider runtime settings updated",
    actorId: adminId,
    metadata: updates,
  });

  return getAIProviderConfig();
}

export async function checkAIProviderHealth() {
  const cfg = await getAIProviderConfig();
  const provider = getAIProvider(cfg.provider, cfg.model);
  return provider.checkHealth();
}

export async function listUsageLogs({
  page = 1,
  limit = 20,
  provider,
  status,
  startDate,
  endDate,
}) {
  const filter = {};
  if (provider) filter.provider = provider;
  if (status) filter.status = status;
  if (startDate || endDate) {
    filter.createdAt = {};
    if (startDate) filter.createdAt.$gte = new Date(startDate);
    if (endDate) filter.createdAt.$lte = new Date(endDate);
  }

  const skip = (page - 1) * limit;
  const [items, total] = await Promise.all([
    UsageLog.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    UsageLog.countDocuments(filter),
  ]);

  return { items, pagination: buildPagination(page, limit, total) };
}

export async function getUsageSummary({ startDate, endDate }) {
  const match = {};
  if (startDate || endDate) {
    match.createdAt = {};
    if (startDate) match.createdAt.$gte = new Date(startDate);
    if (endDate) match.createdAt.$lte = new Date(endDate);
  }

  const [byProviderModel, dailySeries] = await Promise.all([
    UsageLog.aggregate([
      { $match: match },
      {
        $group: {
          _id: { provider: "$provider", model: "$model" },
          requests: { $sum: 1 },
          promptTokens: { $sum: "$promptTokens" },
          completionTokens: { $sum: "$completionTokens" },
          totalTokens: { $sum: "$totalTokens" },
          avgLatencyMs: { $avg: "$latencyMs" },
          toolCalls: { $sum: "$toolCallsCount" },
        },
      },
      { $sort: { requests: -1 } },
    ]),
    UsageLog.aggregate([
      { $match: match },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
          requests: { $sum: 1 },
          promptTokens: { $sum: "$promptTokens" },
          completionTokens: { $sum: "$completionTokens" },
          totalTokens: { $sum: "$totalTokens" },
          avgLatencyMs: { $avg: "$latencyMs" },
        },
      },
      { $sort: { _id: 1 } },
    ]),
  ]);

  return {
    breakdown: byProviderModel.map((row) => ({
      provider: row._id.provider,
      model: row._id.model,
      requests: row.requests,
      promptTokens: row.promptTokens,
      completionTokens: row.completionTokens,
      totalTokens: row.totalTokens,
      avgLatencyMs: Math.round(row.avgLatencyMs || 0),
      toolCalls: row.toolCalls,
    })),
    dailySeries: dailySeries.map((row) => ({
      date: row._id,
      requests: row.requests,
      promptTokens: row.promptTokens,
      completionTokens: row.completionTokens,
      totalTokens: row.totalTokens,
      avgLatencyMs: Math.round(row.avgLatencyMs || 0),
    })),
  };
}

export async function listSystemLogs({
  page = 1,
  limit = 20,
  level,
  category,
}) {
  const filter = {};
  if (level) filter.level = level;
  if (category) filter.category = category;

  const skip = (page - 1) * limit;
  const [items, total] = await Promise.all([
    SystemLog.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    SystemLog.countDocuments(filter),
  ]);

  return { items, pagination: buildPagination(page, limit, total) };
}

export async function getPerformanceMetrics() {
  const [usagePerf, toolPerf] = await Promise.all([
    UsageLog.aggregate([
      {
        $group: {
          _id: "$status",
          count: { $sum: 1 },
          avgLatencyMs: { $avg: "$latencyMs" },
          maxLatencyMs: { $max: "$latencyMs" },
        },
      },
    ]),
    ToolExecution.aggregate([
      {
        $group: {
          _id: "$toolName",
          executions: { $sum: 1 },
          avgDurationMs: { $avg: "$durationMs" },
          failures: {
            $sum: { $cond: [{ $ne: ["$status", "success"] }, 1, 0] },
          },
          cacheHits: {
            $sum: { $cond: ["$cacheHit", 1, 0] },
          },
        },
      },
      { $sort: { executions: -1 } },
    ]),
  ]);

  return {
    process: {
      uptimeSeconds: Math.floor(process.uptime()),
      memoryUsageMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    },
    chatRequests: usagePerf,
    tools: toolPerf.map((t) => ({
      toolName: t._id,
      executions: t.executions,
      avgDurationMs: Math.round(t.avgDurationMs || 0),
      failures: t.failures,
      cacheHits: t.cacheHits,
    })),
  };
}

export async function getGeneralSettings() {
  const items = await ChatbotSetting.find({ category: "general" }).lean();
  return items;
}

export async function updateGeneralSettings(settingsArray, adminId) {
  await Promise.all(
    settingsArray.map((item) =>
      ChatbotSetting.findOneAndUpdate(
        { key: item.key },
        {
          $set: {
            value: item.value,
            description: item.description || "",
            category: "general",
            updatedBy: adminId,
          },
        },
        { upsert: true, new: true },
      ),
    ),
  );

  await recordSystemLog({
    level: "info",
    category: "settings_update",
    message: "General chatbot settings updated",
    actorId: adminId,
  });

  return getGeneralSettings();
}

export async function getSecuritySettings() {
  const docs = await ChatbotSetting.find({ category: "security" }).lean();
  const map = new Map(docs.map((d) => [d.key, d.value]));

  return {
    rateLimitMaxRequests:
      map.get("security.rateLimitMaxRequests") ?? env.RATE_LIMIT_MAX_REQUESTS,
    rateLimitWindowMs:
      map.get("security.rateLimitWindowMs") ?? env.RATE_LIMIT_WINDOW_MS,
    requireCustomerAuthForOrders:
      map.get("security.requireCustomerAuthForOrders") ?? true,
    maxMessageLength:
      map.get("security.maxMessageLength") ?? env.CHAT_MAX_MESSAGE_LENGTH,
  };
}

export async function updateSecuritySettings(updates, adminId) {
  const entries = Object.entries(updates).map(([k, v]) => ({
    key: `security.${k}`,
    value: v,
  }));

  await Promise.all(
    entries.map((item) =>
      ChatbotSetting.findOneAndUpdate(
        { key: item.key },
        {
          $set: { value: item.value, category: "security", updatedBy: adminId },
        },
        { upsert: true, new: true },
      ),
    ),
  );

  await recordSystemLog({
    level: "info",
    category: "security_settings",
    message: "Security settings updated",
    actorId: adminId,
    metadata: updates,
  });

  return getSecuritySettings();
}
