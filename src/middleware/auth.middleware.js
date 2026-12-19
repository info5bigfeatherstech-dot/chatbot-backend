import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { UnauthorizedError } from '../utils/errors.js';

function extractCustomerId(payload) {
  const candidate =
    payload?.sub ||
    payload?.customerId ||
    payload?.userId ||
    payload?.id ||
    payload?._id ||
    null;
  return candidate ? String(candidate) : null;
}

/**
 * Optional customer authentication middleware.
 * Never trusts client-supplied customerId in request body or AI arguments.
 * Derives customer identity from the verified/decoded Authorization Bearer token
 * and preserves transient credentials in memory only (never persisted or logged).
 */
export function optionalCustomerAuth(req, _res, next) {
  const authHeader = req.headers.authorization;
  const customToken = req.headers['x-customer-token'];
  const rawToken =
    (authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null) ||
    (typeof customToken === 'string' ? customToken.trim() : null);

  const sessionId =
    (typeof req.headers['x-session-id'] === 'string' && req.headers['x-session-id'].trim()) ||
    (typeof req.body?.sessionId === 'string' && req.body.sessionId.trim()) ||
    null;

  const customerCookie =
    typeof req.headers.cookie === 'string' && req.headers.cookie.trim()
      ? req.headers.cookie
      : null;

  if (!rawToken) {
    req.customerAuth = {
      isAuthenticated: false,
      externalCustomerId: null,
      customerToken: null,
      customerCookie,
      sessionId,
    };
    return next();
  }

  if (!env.CUSTOMER_JWT_SECRET) {
    try {
      const decoded = jwt.decode(rawToken);
      const customerId = extractCustomerId(decoded);
      req.customerAuth = {
        isAuthenticated: Boolean(customerId),
        externalCustomerId: customerId,
        customerToken: rawToken,
        customerCookie,
        sessionId,
      };
      return next();
    } catch {
      return next(new UnauthorizedError('Invalid customer token'));
    }
  }

  try {
    const payload = jwt.verify(rawToken, env.CUSTOMER_JWT_SECRET);
    const customerId = extractCustomerId(payload);
    if (!customerId) {
      return next(new UnauthorizedError('Customer token missing subject identifier'));
    }
    req.customerAuth = {
      isAuthenticated: true,
      externalCustomerId: customerId,
      customerToken: rawToken,
      customerCookie,
      sessionId,
    };
    return next();
  } catch {
    return next(new UnauthorizedError('Invalid or expired customer token'));
  }
}

export default optionalCustomerAuth;
