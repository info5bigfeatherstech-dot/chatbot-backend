export class AppError extends Error {
  constructor(message, statusCode = 500, code = 'INTERNAL_ERROR', details = null) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }
}

export class ValidationError extends AppError {
  constructor(message = 'Validation failed', details = null) {
    super(message, 400, 'VALIDATION_ERROR', details);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required', details = null) {
    super(message, 401, 'UNAUTHORIZED', details);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Access denied', details = null) {
    super(message, 403, 'FORBIDDEN', details);
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Resource not found', details = null) {
    super(message, 404, 'NOT_FOUND', details);
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Resource conflict', details = null) {
    super(message, 409, 'CONFLICT', details);
  }
}

export class SessionExpiredError extends AppError {
  constructor(message = 'Chat session expired due to inactivity') {
    super(message, 410, 'SESSION_EXPIRED', { expired: true });
  }
}

export class RateLimitError extends AppError {
  constructor(message = 'Too many requests, please try again later', details = null) {
    super(message, 429, 'RATE_LIMIT_EXCEEDED', details);
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(message = 'Service temporarily unavailable', details = null) {
    super(message, 503, 'SERVICE_UNAVAILABLE', details);
  }
}

export class ExternalServiceError extends AppError {
  constructor(message = 'External service error', statusCode = 502, details = null) {
    super(message, statusCode, 'EXTERNAL_SERVICE_ERROR', details);
  }
}

export class ToolExecutionError extends AppError {
  constructor(message = 'Tool execution failed', details = null) {
    super(message, 500, 'TOOL_EXECUTION_ERROR', details);
  }
}

export class GatewayTimeoutError extends AppError {
  constructor(message = 'Upstream request timed out', details = null) {
    super(message, 504, 'GATEWAY_TIMEOUT', details);
  }
}

export class ClientClosedError extends AppError {
  constructor(message = 'Client closed the connection before response completed', details = null) {
    super(message, 499, 'CLIENT_CLOSED_REQUEST', details);
  }
}
