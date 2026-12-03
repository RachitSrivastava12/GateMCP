import { Router, type RequestHandler } from 'express';
import type { AppConfig } from '../config/env.js';
import { recordAdminAction } from '../audit/auditService.js';
import type { Database } from '../db/client.js';
import type { Logger } from '../lib/logger.js';
import { authenticateAdmin, bootstrapAdmin } from '../auth/adminService.js';
import { bootstrapBodySchema, loginBodySchema } from '../auth/schemas.js';
import { HttpError } from '../lib/errors.js';
import { createBootstrapRateLimit, createLoginRateLimits } from '../middleware/rateLimit.js';
import { secretsEqual } from '../security/compare.js';
import type { AdminTokenService } from '../security/jwt.js';

export const BOOTSTRAP_TOKEN_HEADER = 'x-bootstrap-token';

export function createAuthRouter(deps: {
  config: AppConfig;
  db: Database;
  logger: Logger;
  tokens: AdminTokenService;
  requireAdmin: RequestHandler;
}): Router {
  const router = Router();
  const noStore: RequestHandler = (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  };

  /**
   * One-time creation of the first administrator. Requires the operator-held
   * ADMIN_BOOTSTRAP_TOKEN; the token is checked before anything else so
   * unauthorized callers learn nothing about the bootstrap state.
   */
  router.post('/api/auth/bootstrap', noStore, createBootstrapRateLimit(), async (req, res) => {
    const configured = deps.config.ADMIN_BOOTSTRAP_TOKEN;
    if (!configured) {
      throw new HttpError(403, 'BOOTSTRAP_DISABLED', 'Administrator bootstrap is not enabled');
    }
    const presented = req.get(BOOTSTRAP_TOKEN_HEADER);
    if (!presented || !secretsEqual(presented, configured)) {
      throw HttpError.unauthorized('Invalid bootstrap token');
    }
    const body = bootstrapBodySchema.parse(req.body);
    const admin = await bootstrapAdmin(deps.db, body);
    await recordAdminAction(deps.db, deps.logger, { adminId: admin.id, action: 'auth.bootstrap' });
    res.status(201).json({ admin });
  });

  router.post('/api/auth/login', noStore, ...createLoginRateLimits(), async (req, res) => {
    const body = loginBodySchema.parse(req.body);
    const admin = await authenticateAdmin(deps.db, body);
    if (!admin) {
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }
    const { token, expiresAt } = await deps.tokens.issue(admin.id);
    await recordAdminAction(deps.db, deps.logger, { adminId: admin.id, action: 'auth.login' });
    res.json({ token, tokenType: 'Bearer', expiresAt: expiresAt.toISOString(), admin });
  });

  router.get('/api/auth/me', noStore, deps.requireAdmin, async (_req, res) => {
    const id = res.locals.admin?.id ?? '';
    const admin = await deps.db.admin.findUnique({
      where: { id },
      select: { id: true, email: true, lastLoginAt: true, createdAt: true },
    });
    if (!admin) throw HttpError.unauthorized('Administrator authentication required');
    res.json({ admin });
  });

  return router;
}
