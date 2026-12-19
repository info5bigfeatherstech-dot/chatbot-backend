import { UsageLog } from '../models/UsageLog.js';
import { SystemLog } from '../models/SystemLog.js';
import { logger } from '../utils/logger.js';

export async function recordUsage({
  conversationId,
  requestId = null,
  externalCustomerId = null,
  provider,
  model,
  usage = {},
  latencyMs = 0,
  stream = false,
  toolCallsCount = 0,
  status = 'success',
}) {
  try {
    await UsageLog.create({
      conversationId,
      requestId,
      externalCustomerId,
      provider,
      model,
      promptTokens: Number(usage.promptTokens || 0),
      completionTokens: Number(usage.completionTokens || 0),
      totalTokens: Number(usage.totalTokens || 0),
      latencyMs,
      stream,
      toolCallsCount,
      status,
    });
  } catch (err) {
    logger.warn({ err: err.message, conversationId }, 'Failed to record usage log');
  }
}

export async function recordSystemLog({
  level = 'info',
  category,
  message,
  actorId = null,
  metadata = {},
}) {
  try {
    await SystemLog.create({
      level,
      category,
      message,
      actorId,
      metadata,
    });
  } catch (err) {
    logger.warn({ err: err.message, category }, 'Failed to persist system log');
  }
}
