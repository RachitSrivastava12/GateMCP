import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { sweepApprovals } from '../approvals/approvalService.js';
import type { Database } from '../db/client.js';
import { HttpError } from '../lib/errors.js';
import { serializeError, type Logger } from '../lib/logger.js';
import { getBearerToken } from '../security/bearer.js';
import { secretsEqual } from '../security/compare.js';

/** Audit rows deleted per statement, and the most statements per run. */
const RETENTION_BATCH = 5_000;
const RETENTION_MAX_BATCHES = 20;

/**
 * Scheduled maintenance, for an external scheduler such as cron-job.org:
 *
 *   POST /api/maintenance/run   Authorization: Bearer <MAINTENANCE_TOKEN>
 *
 * Expires overdue approval requests, records executions that never reported
 * an outcome as FAILED (OUTCOME_UNKNOWN), and, when AUDIT_RETENTION_DAYS is
 * set, deletes older audit entries. It never executes an approved call:
 * those run only when their agent claims them. Idempotent, so retries and
 * overlapping runs are harmless. Disabled (404) without MAINTENANCE_TOKEN.
 */
export function createMaintenanceRouter(deps: {
  db: Database;
  logger: Logger;
  token: string | undefined;
  auditRetentionDays: number | undefined;
  staleExecutionMs: number;
}): Router {
  const router = Router();
  const { db, logger, token } = deps;

  const perIp = rateLimit({
    windowMs: 60_000,
    limit: 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, _res, next) => {
      next(HttpError.tooManyRequests());
    },
  });

  router.post('/api/maintenance/run', perIp, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!token) throw HttpError.notFound();
    const supplied = getBearerToken(req);
    if (!supplied || !secretsEqual(supplied, token)) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="gatemcp-maintenance"');
      throw HttpError.unauthorized('Maintenance token required');
    }

    const approvals = await sweepApprovals(db, logger, deps.staleExecutionMs);
    if (!approvals) {
      throw new HttpError(503, 'MAINTENANCE_FAILED', 'The approval sweep failed; see the logs');
    }

    let auditDeleted: number | null = null;
    if (deps.auditRetentionDays !== undefined) {
      auditDeleted = 0;
      try {
        for (let batch = 0; batch < RETENTION_MAX_BATCHES; batch++) {
          const deleted = await db.$executeRaw`
            DELETE FROM "AuditLog" WHERE "id" IN (
              SELECT "id" FROM "AuditLog"
              WHERE "createdAt" < now() - make_interval(days => ${deps.auditRetentionDays}::int)
              LIMIT ${RETENTION_BATCH}
            )`;
          auditDeleted += deleted;
          if (deleted < RETENTION_BATCH) break;
        }
      } catch (error) {
        logger.error('Audit retention failed', serializeError(error));
        throw new HttpError(503, 'MAINTENANCE_FAILED', 'Audit retention failed; see the logs');
      }
    }

    const result = {
      expiredApprovals: approvals.expired,
      interruptedExecutions: approvals.interrupted,
      auditEntriesDeleted: auditDeleted,
    };
    logger.info('Maintenance run completed', result);
    res.json(result);
  });

  return router;
}
