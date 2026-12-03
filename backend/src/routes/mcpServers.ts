import { Router, type RequestHandler } from 'express';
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
    res.status(201).json({ server: await createServer(deps, body) });
  });

  router.get('/api/mcp-servers/:id', async (req, res) => {
    const { id } = serverIdParamsSchema.parse(req.params);
    res.json({ server: await getServer(deps.db, id) });
  });

  router.patch('/api/mcp-servers/:id', async (req, res) => {
    const { id } = serverIdParamsSchema.parse(req.params);
    const body = updateServerBodySchema.parse(req.body);
    res.json({ server: await updateServer(deps, id, body) });
  });

  router.post('/api/mcp-servers/:id/disable', async (req, res) => {
    const { id } = serverIdParamsSchema.parse(req.params);
    res.json({ server: await setServerStatus(deps.db, id, 'DISABLED') });
  });

  router.post('/api/mcp-servers/:id/enable', async (req, res) => {
    const { id } = serverIdParamsSchema.parse(req.params);
    res.json({ server: await setServerStatus(deps.db, id, 'ACTIVE') });
  });

  router.delete('/api/mcp-servers/:id', async (req, res) => {
    const { id } = serverIdParamsSchema.parse(req.params);
    await deleteServer(deps.db, id);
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
