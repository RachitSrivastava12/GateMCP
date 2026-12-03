import { Router, type RequestHandler } from 'express';
import type { Database } from '../db/client.js';
import type { ConcurrencyLimiter } from '../lib/concurrency.js';
import type { Logger } from '../lib/logger.js';
import { authorizeToolCall } from '../policy/authorize.js';
import {
  createPolicy,
  deletePolicy,
  getPolicy,
  listPolicies,
  updatePolicy,
} from '../policy/policyService.js';
import {
  createPolicyBodySchema,
  evaluatePolicyBodySchema,
  listPoliciesQuerySchema,
  policyIdParamsSchema,
  updatePolicyBodySchema,
} from '../policy/schemas.js';

/**
 * Administrator-only tool policy management. Agents cannot reach these
 * routes: requireAdmin refuses agent API keys, so no agent can create or
 * change its own (or any) policy.
 */
export function createPoliciesRouter(deps: {
  db: Database;
  logger: Logger;
  requireAdmin: RequestHandler;
  authorizationLimiter?: ConcurrencyLimiter;
}): Router {
  const router = Router();
  router.use('/api/policies', deps.requireAdmin, (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/api/policies', async (req, res) => {
    const query = listPoliciesQuerySchema.parse(req.query);
    res.json({ policies: await listPolicies(deps.db, query) });
  });

  router.post('/api/policies', async (req, res) => {
    const body = createPolicyBodySchema.parse(req.body);
    res.status(201).json({ policy: await createPolicy(deps.db, body) });
  });

  // Registered before /:id so "evaluate" is never parsed as an id.
  router.post('/api/policies/evaluate', async (req, res) => {
    const body = evaluatePolicyBodySchema.parse(req.body);
    res.json({
      decision: await authorizeToolCall(deps.db, deps.logger, body, {
        limiter: deps.authorizationLimiter,
      }),
    });
  });

  router.get('/api/policies/:id', async (req, res) => {
    const { id } = policyIdParamsSchema.parse(req.params);
    res.json({ policy: await getPolicy(deps.db, id) });
  });

  router.patch('/api/policies/:id', async (req, res) => {
    const { id } = policyIdParamsSchema.parse(req.params);
    const body = updatePolicyBodySchema.parse(req.body);
    res.json({ policy: await updatePolicy(deps.db, id, body) });
  });

  router.delete('/api/policies/:id', async (req, res) => {
    const { id } = policyIdParamsSchema.parse(req.params);
    await deletePolicy(deps.db, id);
    res.status(204).end();
  });

  return router;
}
