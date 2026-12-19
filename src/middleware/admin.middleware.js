import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { AdminUser } from '../models/AdminUser.js';
import { ForbiddenError, UnauthorizedError } from '../utils/errors.js';

export async function requireAdminAuth(req, _res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedError('Admin authentication token is required');
    }

    const token = authHeader.slice(7).trim();
    let payload;
    try {
      payload = jwt.verify(token, env.JWT_SECRET);
    } catch {
      throw new UnauthorizedError('Invalid or expired admin token');
    }

    if (!payload?.sub || payload?.type !== 'admin') {
      throw new UnauthorizedError('Invalid admin token payload');
    }

    const admin = await AdminUser.findById(payload.sub);
    if (!admin || !admin.isActive) {
      throw new UnauthorizedError('Admin account is inactive or no longer exists');
    }

    req.admin = admin.toSafeJSON();
    next();
  } catch (err) {
    next(err);
  }
}

export function requireAdminRole(...allowedRoles) {
  return (req, _res, next) => {
    if (!req.admin) {
      return next(new UnauthorizedError('Admin authentication required'));
    }
    if (!allowedRoles.includes(req.admin.role)) {
      return next(new ForbiddenError('Insufficient permissions for this action'));
    }
    return next();
  };
}
