import mongoose from 'mongoose';
import { toolRegistry } from './registry.js';
import { ToolConfiguration } from '../models/ToolConfiguration.js';
import { ToolExecution } from '../models/ToolExecution.js';
import { env } from '../config/env.js';
import { getAuthRequiredToolMessage } from '../utils/i18n.js';
import { logger } from '../utils/logger.js';

export class ToolExecutor {
  constructor(registry = toolRegistry, options = {}) {
    this.registry = registry;
    this.useDbConfig = options.useDbConfig !== false;
    this.recordExecutions = options.recordExecutions !== false;
  }

  async _getToolConfig(toolName) {
    if (!this.useDbConfig || mongoose.connection.readyState !== 1) return null;
    try {
      return await ToolConfiguration.findOne({ toolName }).lean();
    } catch {
      return null;
    }
  }

  async _logExecution(entry) {
    if (!this.recordExecutions || mongoose.connection.readyState !== 1) return;
    try {
      await ToolExecution.create(entry);
    } catch (err) {
      logger.warn({ err: err.message, toolName: entry.toolName }, 'Failed to log tool execution');
    }
  }

  async getEnabledToolDefinitions() {
    if (!this.useDbConfig || mongoose.connection.readyState !== 1) {
      return this.registry.toProviderTools();
    }

    try {
      const configs = await ToolConfiguration.find().lean();
      if (!configs || configs.length === 0) {
        return this.registry.toProviderTools();
      }
      const disabled = new Set(configs.filter((c) => c.enabled === false).map((c) => c.toolName));
      const enabledSet = new Set(
        this.registry
          .list()
          .map((t) => t.name)
          .filter((name) => !disabled.has(name))
      );
      return this.registry.toProviderTools(enabledSet);
    } catch {
      return this.registry.toProviderTools();
    }
  }

  async execute({ toolName, rawArguments = {}, authContext = {}, conversationId = 'unknown', requestId = null, language = 'en', signal = null }) {
    const start = Date.now();
    const tool = this.registry.get(toolName);

    if (!tool) {
      const durationMs = Date.now() - start;
      await this._logExecution({
        conversationId,
        requestId,
        externalCustomerId: authContext.externalCustomerId || null,
        toolName: String(toolName || 'unknown'),
        arguments: rawArguments,
        status: 'failed',
        durationMs,
        errorMessage: `Unregistered tool requested: ${toolName}`,
      });
      return {
        ok: false,
        error: `Tool "${toolName}" is not registered.`,
      };
    }

    const dbConfig = await this._getToolConfig(tool.name);
    if (dbConfig && dbConfig.enabled === false) {
      const durationMs = Date.now() - start;
      await this._logExecution({
        conversationId,
        requestId,
        externalCustomerId: authContext.externalCustomerId || null,
        toolName: tool.name,
        arguments: rawArguments,
        status: 'failed',
        durationMs,
        errorMessage: 'Tool is currently disabled by administrator',
      });
      return {
        ok: false,
        error: `Tool "${tool.name}" is currently disabled.`,
      };
    }

    const requiresAuth = dbConfig?.requiresAuth ?? tool.requiresAuth;
    const hasAuthCredentials =
      Boolean(authContext?.isAuthenticated && authContext?.externalCustomerId) ||
      Boolean(authContext?.customerToken) ||
      Boolean(authContext?.customerCookie);
    if (requiresAuth && !hasAuthCredentials) {
      const durationMs = Date.now() - start;
      await this._logExecution({
        conversationId,
        requestId,
        externalCustomerId: null,
        toolName: tool.name,
        arguments: rawArguments,
        status: 'unauthorized',
        durationMs,
        errorMessage: 'Customer authentication required for this tool',
      });
      return {
        ok: false,
        code: 'AUTH_REQUIRED',
        error: getAuthRequiredToolMessage(language),
      };
    }

    const parsed = tool.schema.safeParse(rawArguments || {});
    if (!parsed.success) {
      const durationMs = Date.now() - start;
      const issueMsg = parsed.error.issues
        .map((i) => `${i.path.join('.') || 'input'}: ${i.message}`)
        .join('; ');
      await this._logExecution({
        conversationId,
        requestId,
        externalCustomerId: authContext.externalCustomerId || null,
        toolName: tool.name,
        arguments: rawArguments,
        status: 'validation_error',
        durationMs,
        errorMessage: issueMsg,
      });
      return {
        ok: false,
        error: `Invalid arguments for ${tool.name}: ${issueMsg}`,
      };
    }

    const timeoutMs = dbConfig?.timeoutMs || env.ECOMMERCE_API_TIMEOUT_MS;

    logger.info(
      {
        stage: 'tool_execution_started',
        toolName: tool.name,
        arguments: parsed.data,
        conversationId,
        requestId,
      },
      'Executing validated tool'
    );

    try {
      const result = await tool.execute(parsed.data, authContext, {
        timeoutMs,
        signal,
        requestId,
      });
      const durationMs = Date.now() - start;
      const data = result?.data !== undefined ? result.data : result;
      const cacheHit = Boolean(result?.cacheHit);

      logger.info(
        {
          stage: 'tool_execution_completed',
          toolName: tool.name,
          durationMs,
          cacheHit,
          conversationId,
          requestId,
        },
        'Tool execution succeeded'
      );

      await this._logExecution({
        conversationId,
        requestId,
        externalCustomerId: authContext.externalCustomerId || null,
        toolName: tool.name,
        arguments: parsed.data,
        status: 'success',
        durationMs,
        cacheHit,
        resultSummary: { hasData: Boolean(data) },
      });

      return {
        ok: true,
        data,
        cacheHit,
      };
    } catch (err) {
      const durationMs = Date.now() - start;
      await this._logExecution({
        conversationId,
        requestId,
        externalCustomerId: authContext.externalCustomerId || null,
        toolName: tool.name,
        arguments: parsed.data,
        status: 'failed',
        durationMs,
        errorMessage: err.message,
      });

      return {
        ok: false,
        code: err.code || 'TOOL_EXECUTION_ERROR',
        error: err.message || 'Tool execution failed',
      };
    }
  }
}

export const toolExecutor = new ToolExecutor();
export default toolExecutor;
