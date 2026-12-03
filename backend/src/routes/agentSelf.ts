import { Router, type RequestHandler } from 'express';

/**
 * Routes authenticated with an agent API key. Lets an agent (or an operator
 * configuring an MCP client) confirm which agent a key belongs to.
 */
export function createAgentSelfRouter(deps: { requireAgent: RequestHandler }): Router {
  const router = Router();
  router.get('/api/agent/me', deps.requireAgent, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ agent: res.locals.agent });
  });
  return router;
}
