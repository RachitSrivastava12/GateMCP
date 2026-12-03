import { Router, type RequestHandler } from 'express';
import {
  createAgent,
  deleteAgent,
  getAgent,
  listAgents,
  rotateAgentKey,
  updateAgent,
} from '../agents/agentService.js';
import {
  agentIdParamsSchema,
  createAgentBodySchema,
  listAgentsQuerySchema,
  updateAgentBodySchema,
} from '../agents/schemas.js';
import type { Database } from '../db/client.js';

/** Administrator-only agent management. Every route requires an admin session. */
export function createAgentsRouter(deps: { db: Database; requireAdmin: RequestHandler }): Router {
  const router = Router();
  router.use('/api/agents', deps.requireAdmin, (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/api/agents', async (req, res) => {
    const query = listAgentsQuerySchema.parse(req.query);
    res.json({ agents: await listAgents(deps.db, query) });
  });

  router.post('/api/agents', async (req, res) => {
    const body = createAgentBodySchema.parse(req.body);
    res.status(201).json(await createAgent(deps.db, body));
  });

  router.get('/api/agents/:id', async (req, res) => {
    const { id } = agentIdParamsSchema.parse(req.params);
    res.json({ agent: await getAgent(deps.db, id) });
  });

  router.patch('/api/agents/:id', async (req, res) => {
    const { id } = agentIdParamsSchema.parse(req.params);
    const body = updateAgentBodySchema.parse(req.body);
    res.json({ agent: await updateAgent(deps.db, id, body) });
  });

  router.post('/api/agents/:id/disable', async (req, res) => {
    const { id } = agentIdParamsSchema.parse(req.params);
    res.json({ agent: await updateAgent(deps.db, id, { status: 'DISABLED' }) });
  });

  router.post('/api/agents/:id/enable', async (req, res) => {
    const { id } = agentIdParamsSchema.parse(req.params);
    res.json({ agent: await updateAgent(deps.db, id, { status: 'ACTIVE' }) });
  });

  router.post('/api/agents/:id/rotate-key', async (req, res) => {
    const { id } = agentIdParamsSchema.parse(req.params);
    res.json(await rotateAgentKey(deps.db, id));
  });

  router.delete('/api/agents/:id', async (req, res) => {
    const { id } = agentIdParamsSchema.parse(req.params);
    await deleteAgent(deps.db, id);
    res.status(204).end();
  });

  return router;
}
