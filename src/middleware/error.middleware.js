import { logger } from '../utils/logger.js';
import { env } from '../config/env.js';
import { getLocalizedErrorMessage } from '../utils/i18n.js';

export function notFoundHandler(req, res) {
  res.status(404).json({
    success: false,
    error: {
      code: 'NOT_FOUND',
      message: `Route not found: ${req.method} ${req.originalUrl}`,
    },
  });
}

export function errorHandler(err, req, res, _next) {
  const statusCode = err.statusCode || 500;
  const code = err.code || (statusCode >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST');

  if (statusCode >= 500) {
    logger.error(
      {
        err: err.message,
        stack: env.NODE_ENV === 'development' ? err.stack : undefined,
        path: req.originalUrl,
        method: req.method,
      },
      'Unhandled server error'
    );
  } else {
    logger.warn(
      {
        code,
        message: err.message,
        path: req.originalUrl,
        method: req.method,
      },
      'Request error'
    );
  }

  if (res.headersSent) {
    return;
  }

  const rawMessage =
    statusCode >= 500 && env.NODE_ENV === 'production'
      ? 'An internal server error occurred'
      : err.message;
  const language = req.chatLanguage || req.body?.language || null;
  const localizedMessage = getLocalizedErrorMessage(code, rawMessage, language);

  res.status(statusCode).json({
    success: false,
    error: {
      code,
      message: localizedMessage,
      ...(err.details ? { details: err.details } : {}),
    },
  });
}
