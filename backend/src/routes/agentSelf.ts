import { Router, type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import {
  getAgentApproval,
  listAgentApprovals,
  sweepApprovals,
} from '../approvals/approvalService.js';
import { agentListApprovalsQuerySchema, approvalIdParamsSchema } from '../approvals/schemas.js';
import type { Database } from '../db/client.js';
import type { Gateway } from '../gateway/gatewayService.js';
import type { GatewayLimits } from '../gateway/limits.js';
import { HttpError } from '../lib/errors.js';
import type { Logger } from '../lib/logger.js';

/**
 * Routes authenticated with an agent API key: confirm which agent a key
 * belongs to, and check and execute the agent's own approval requests.
 * Another agent's request is reported as not found.
 */
export function createAgentSelfRouter(deps: {
  requireAgent: RequestHandler;
  db: Database;
  logger: Logger;
  gateway: Gateway;
  limits: GatewayLimits;
}): Router {
  const router = Router();
  const noStore: RequestHandler = (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  };

  router.get('/api/agent/me', noStore, deps.requireAgent, (_req, res) => {
    res.json({ agent: res.locals.agent });
  });

  const perAgent = rateLimit({
    windowMs: deps.limits.perAgent.windowMs,
    limit: deps.limits.perAgent.limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (_req, res) => `agent-approvals:${res.locals.agent?.id ?? 'unknown'}`,
    handler: (_req, _res, next) => {
      next(HttpError.tooManyRequests());
    },
  });
  router.use(
    '/api/agent/approvals',
    noStore,
    deps.requireAgent,
    perAgent,
    async (_req, _res, next) => {
      await sweepApprovals(deps.db, deps.logger, deps.limits.staleExecutionMs);
      next();
    },
  );

  const agentOf = (locals: { agent?: { id: string; name: string }; agentKeyHash?: string }) => {
    if (!locals.agent || !locals.agentKeyHash) throw new Error('requireAgent did not run');
    return { id: locals.agent.id, name: locals.agent.name, keyHash: locals.agentKeyHash };
  };

  router.get('/api/agent/approvals', async (req, res) => {
    const { status } = agentListApprovalsQuerySchema.parse(req.query);
    res.json({ approvals: await listAgentApprovals(deps.db, agentOf(res.locals).id, status) });
  });

  router.get('/api/agent/approvals/:id', async (req, res) => {
    const { id } = approvalIdParamsSchema.parse(req.params);
    res.json({ approval: await getAgentApproval(deps.db, id, agentOf(res.locals).id) });
  });

  router.post('/api/agent/approvals/:id/execute', async (req, res) => {
    const { id } = approvalIdParamsSchema.parse(req.params);
    res.json(await deps.gateway.executeApproval(agentOf(res.locals), id));
  });

  return router;
}
