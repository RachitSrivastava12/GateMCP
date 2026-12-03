import { Router, type RequestHandler } from 'express';
import { sweepApprovals } from '../approvals/approvalService.js';
import {
  getDashboardStats,
  listAuditLogs,
  listAuditQuerySchema,
  statsQuerySchema,
} from '../audit/auditService.js';
import type { Database } from '../db/client.js';
import type { Logger } from '../lib/logger.js';

/**
 * Administrator-only audit log and dashboard statistics. Audit entries hold
 * no raw arguments, results, headers or credentials, only hashes, names,
 * decisions, outcomes and sanitized error messages.
 */
export function createAuditRouter(deps: {
  db: Database;
  logger: Logger;
  requireAdmin: RequestHandler;
  staleExecutionMs: number;
}): Router {
  const router = Router();
  const guard: RequestHandler[] = [
    deps.requireAdmin,
    (_req, res, next) => {
      res.setHeader('Cache-Control', 'no-store');
      next();
    },
  ];

  router.get('/api/audit-logs', ...guard, async (req, res) => {
    const query = listAuditQuerySchema.parse(req.query);
    res.json(await listAuditLogs(deps.db, query));
  });

  router.get('/api/stats', ...guard, async (req, res) => {
    const { range } = statsQuerySchema.parse(req.query);
    // Expiry transitions are recorded before counting, so they are not missed.
    await sweepApprovals(deps.db, deps.logger, deps.staleExecutionMs);
    res.json({ stats: await getDashboardStats(deps.db, range) });
  });

  return router;
}
