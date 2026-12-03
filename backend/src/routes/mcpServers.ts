import { Router, type RequestHandler } from 'express';
import { recordAdminAction, type AdminAction } from '../audit/auditService.js';
import {
  createServer,
  deleteServer,
  discoverServerTools,
  getServer,
  listServers,
  setServerStatus,
  testServerConnection,
  updateServer,
  type ServerServiceDeps,
} from '../mcpServers/serverService.js';
import {
  createServerBodySchema,
  listServersQuerySchema,
  serverIdParamsSchema,
  updateServerBodySchema,
} from '../mcpServers/schemas.js';

/**
 * Administrator-only upstream MCP server management. Responses never include
 * credentials or ciphertext. Upstream tools are discovered for inspection
 * only; agents cannot execute them through these routes.
 */
export function createMcpServersRouter(
  deps: ServerServiceDeps & { requireAdmin: RequestHandler },
): Router {
  const router = Router();
  const record = (
    locals: { admin?: { id: string } },
    action: AdminAction,
    server: { id: string; name: string },
    deleted = false,
  ) =>
    recordAdminAction(deps.db, deps.logger, {
      adminId: locals.admin?.id ?? '',
      action,
      serverId: deleted ? null : server.id,
      serverName: server.name,
      targetId: server.id,
    });
  router.use('/api/mcp-servers', deps.requireAdmin, (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/api/mcp-servers', async (req, res) => {
    const query = listServersQuerySchema.parse(req.query);
    res.json({ servers: await listServers(deps.db, query) });
  });

  router.post('/api/mcp-servers', async (req, res) => {
    const body = createServerBodySchema.parse(req.body);
    const server = await createServer(deps, body);
    await record(res.locals, 'server.create', server);
    res.status(201).json({ server });
  });

  router.get('/api/mcp-servers/:id', async (req, res) => {
    const { id } = serverIdParamsSchema.parse(req.params);
    res.json({ server: await getServer(deps.db, id) });
  });

  router.patch('/api/mcp-servers/:id', async (req, res) => {
    const { id } = serverIdParamsSchema.parse(req.params);
    const body = updateServerBodySchema.parse(req.body);
    const server = await updateServer(deps, id, body);
    await record(res.locals, 'server.update', server);
    res.json({ server });
  });

  router.post('/api/mcp-servers/:id/disable', async (req, res) => {
    const { id } = serverIdParamsSchema.parse(req.params);
    const server = await setServerStatus(deps.db, id, 'DISABLED');
    await record(res.locals, 'server.disable', server);
    res.json({ server });
  });

  router.post('/api/mcp-servers/:id/enable', async (req, res) => {
    const { id } = serverIdParamsSchema.parse(req.params);
    const server = await setServerStatus(deps.db, id, 'ACTIVE');
    await record(res.locals, 'server.enable', server);
    res.json({ server });
  });

  router.delete('/api/mcp-servers/:id', async (req, res) => {
    const { id } = serverIdParamsSchema.parse(req.params);
    const server = await getServer(deps.db, id);
    await deleteServer(deps.db, id);
    await record(res.locals, 'server.delete', server, true);
    res.status(204).end();
  });

  router.post('/api/mcp-servers/:id/test', async (req, res) => {
    const { id } = serverIdParamsSchema.parse(req.params);
    res.json({ result: await testServerConnection(deps, id) });
  });

  router.get('/api/mcp-servers/:id/tools', async (req, res) => {
    const { id } = serverIdParamsSchema.parse(req.params);
    res.json(await discoverServerTools(deps, id));
  });

  return router;
}
