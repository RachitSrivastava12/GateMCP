import type { RequestHandler } from 'express';
import type { Database } from '../db/client.js';
import { HttpError } from '../lib/errors.js';
import { API_KEY_PREFIX } from '../security/apiKeys.js';
import { getBearerToken } from '../security/bearer.js';
import type { AdminTokenService } from '../security/jwt.js';

const UNAUTHORIZED = 'Administrator authentication required';

/**
 * Accepts only administrator session JWTs. Agent API keys are refused
 * explicitly, and the administrator must still exist, so deleting an account
 * revokes its outstanding tokens.
 */
export function createRequireAdmin(deps: {
  db: Database;
  tokens: AdminTokenService;
}): RequestHandler {
  return async (req, res, next) => {
    res.setHeader('WWW-Authenticate', 'Bearer realm="gatemcp-admin"');
    const token = getBearerToken(req);
    if (!token || token.startsWith(API_KEY_PREFIX)) {
      next(HttpError.unauthorized(UNAUTHORIZED));
      return;
    }
    const adminId = await deps.tokens.verify(token);
    if (!adminId) {
      next(HttpError.unauthorized(UNAUTHORIZED));
      return;
    }
    const admin = await deps.db.admin.findUnique({
      where: { id: adminId },
      select: { id: true, email: true },
    });
    if (!admin) {
      next(HttpError.unauthorized(UNAUTHORIZED));
      return;
    }
    res.removeHeader('WWW-Authenticate');
    res.locals.admin = admin;
    next();
  };
}
