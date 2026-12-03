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
import { recordAdminAction, type AdminAction } from '../audit/auditService.js';
import type { Database } from '../db/client.js';
import type { Logger } from '../lib/logger.js';

/** Administrator-only agent management. Every route requires an admin session. */
export function createAgentsRouter(deps: {
  db: Database;
  logger: Logger;
  requireAdmin: RequestHandler;
}): Router {
  const router = Router();
  const record = (
    locals: { admin?: { id: string } },
    action: AdminAction,
    agent: { id: string; name: string },
    deleted = false,
  ) =>
    recordAdminAction(deps.db, deps.logger, {
      adminId: locals.admin?.id ?? '',
      action,
      agentId: deleted ? null : agent.id,
      agentName: agent.name,
      targetId: agent.id,
    });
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
    const created = await createAgent(deps.db, body);
    await record(res.locals, 'agent.create', created.agent);
    res.status(201).json(created);
  });

  router.get('/api/agents/:id', async (req, res) => {
    const { id } = agentIdParamsSchema.parse(req.params);
    res.json({ agent: await getAgent(deps.db, id) });
  });

  router.patch('/api/agents/:id', async (req, res) => {
    const { id } = agentIdParamsSchema.parse(req.params);
    const body = updateAgentBodySchema.parse(req.body);
    const agent = await updateAgent(deps.db, id, body);
    await record(res.locals, 'agent.update', agent);
    res.json({ agent });
  });

  router.post('/api/agents/:id/disable', async (req, res) => {
    const { id } = agentIdParamsSchema.parse(req.params);
    const agent = await updateAgent(deps.db, id, { status: 'DISABLED' });
    await record(res.locals, 'agent.disable', agent);
    res.json({ agent });
  });

  router.post('/api/agents/:id/enable', async (req, res) => {
    const { id } = agentIdParamsSchema.parse(req.params);
    const agent = await updateAgent(deps.db, id, { status: 'ACTIVE' });
    await record(res.locals, 'agent.enable', agent);
    res.json({ agent });
  });

  router.post('/api/agents/:id/rotate-key', async (req, res) => {
    const { id } = agentIdParamsSchema.parse(req.params);
    const rotated = await rotateAgentKey(deps.db, id);
    await record(res.locals, 'agent.rotate_key', rotated.agent);
    res.json(rotated);
  });

  router.delete('/api/agents/:id', async (req, res) => {
    const { id } = agentIdParamsSchema.parse(req.params);
    const agent = await getAgent(deps.db, id);
    await deleteAgent(deps.db, id);
    await record(res.locals, 'agent.delete', agent, true);
    res.status(204).end();
  });

  return router;
}
