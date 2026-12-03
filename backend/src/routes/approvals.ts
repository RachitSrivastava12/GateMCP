import { Router, type RequestHandler } from 'express';
import {
  decideApproval,
  getApproval,
  listApprovals,
  sweepApprovals,
} from '../approvals/approvalService.js';
import {
  approvalIdParamsSchema,
  decideApprovalBodySchema,
  listApprovalsQuerySchema,
} from '../approvals/schemas.js';
import type { Database } from '../db/client.js';
import type { Logger } from '../lib/logger.js';

/**
 * Administrator review of approval requests. The detail view includes the
 * exact stored arguments (what will run) and, after execution, the stored
 * result: both are untrusted data and must be displayed escaped.
 */
export function createApprovalsRouter(deps: {
  db: Database;
  logger: Logger;
  requireAdmin: RequestHandler;
  staleExecutionMs: number;
}): Router {
  const router = Router();
  router.use('/api/approvals', deps.requireAdmin, async (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    await sweepApprovals(deps.db, deps.logger, deps.staleExecutionMs);
    next();
  });

  router.get('/api/approvals', async (req, res) => {
    const query = listApprovalsQuerySchema.parse(req.query);
    res.json(await listApprovals(deps.db, query));
  });

  router.get('/api/approvals/:id', async (req, res) => {
    const { id } = approvalIdParamsSchema.parse(req.params);
    res.json({ approval: await getApproval(deps.db, id) });
  });

  for (const [path, decision] of [
    ['approve', 'APPROVED'],
    ['reject', 'REJECTED'],
  ] as const) {
    router.post(`/api/approvals/:id/${path}`, async (req, res) => {
      const { id } = approvalIdParamsSchema.parse(req.params);
      const body = decideApprovalBodySchema.parse(req.body ?? {});
      const adminId = res.locals.admin?.id;
      if (!adminId) throw new Error('requireAdmin did not run');
      res.json({
        approval: await decideApproval(deps.db, {
          id,
          adminId,
          decision,
          note: body.note || undefined,
          argumentsHash: body.argumentsHash,
        }),
      });
    });
  }

  return router;
}
