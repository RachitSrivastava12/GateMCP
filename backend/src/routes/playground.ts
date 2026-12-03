import { Router, type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { HttpError } from '../lib/errors.js';
import type { RateLimitPolicy } from '../middleware/rateLimit.js';
import type { PlaygroundService } from '../playground/playgroundService.js';

/** Header that carries the agent API key the playground acts as. */
export const AGENT_KEY_HEADER = 'X-Agent-Key';

export const MAX_MESSAGE_LENGTH = 4_000;

const createSessionSchema = z.strictObject({
  model: z.string().trim().min(1).max(200).optional(),
  offerUnauthorizedTools: z.boolean().default(false),
});
const messageSchema = z.strictObject({
  content: z.string().trim().min(1, 'Enter a message').max(MAX_MESSAGE_LENGTH),
});
const sessionParamsSchema = z.object({ id: z.uuid('Must be a UUID') });

/**
 * The AI playground. Administrators chat with an OpenRouter model that acts
 * as one agent: the agent's API key is sent with every request (it is not
 * stored) and every tool call runs through the gateway's authorization
 * pipeline as that agent. The OpenRouter key never leaves the backend.
 */
export function createPlaygroundRouter(deps: {
  playground: PlaygroundService;
  requireAdmin: RequestHandler;
  /** Turns (messages and resumes) per administrator. */
  turnLimit: RateLimitPolicy;
}): Router {
  const router = Router();
  const { playground } = deps;

  router.use('/api/playground', deps.requireAdmin, (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  const adminId = (locals: { admin?: { id: string } }) => {
    if (!locals.admin) throw new Error('requireAdmin did not run');
    return locals.admin.id;
  };

  const perAdmin = rateLimit({
    windowMs: deps.turnLimit.windowMs,
    limit: deps.turnLimit.limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (_req, res) => `playground:${res.locals.admin?.id ?? 'unknown'}`,
    handler: (_req, _res, next) => {
      next(HttpError.tooManyRequests());
    },
  });

  router.get('/api/playground/config', (_req, res) => {
    res.json({ enabled: playground.enabled, models: playground.models });
  });

  router.post('/api/playground/sessions', perAdmin, async (req, res) => {
    const body = createSessionSchema.parse(req.body ?? {});
    const agent = await playground.authenticateAgent(req.get(AGENT_KEY_HEADER));
    const session = await playground.createSession({
      adminId: adminId(res.locals),
      agent,
      model: body.model,
      offerUnauthorizedTools: body.offerUnauthorizedTools,
    });
    res.status(201).json({ session });
  });

  router.get('/api/playground/sessions/:id', async (req, res) => {
    const { id } = sessionParamsSchema.parse(req.params);
    const agent = await playground.authenticateAgent(req.get(AGENT_KEY_HEADER));
    res.json({ session: playground.getSession(id, adminId(res.locals), agent) });
  });

  router.post('/api/playground/sessions/:id/messages', perAdmin, async (req, res) => {
    const { id } = sessionParamsSchema.parse(req.params);
    const { content } = messageSchema.parse(req.body ?? {});
    const agent = await playground.authenticateAgent(req.get(AGENT_KEY_HEADER));
    res
      .status(202)
      .json({ session: playground.sendMessage(id, adminId(res.locals), agent, content) });
  });

  router.post('/api/playground/sessions/:id/resume', perAdmin, async (req, res) => {
    const { id } = sessionParamsSchema.parse(req.params);
    const agent = await playground.authenticateAgent(req.get(AGENT_KEY_HEADER));
    res.status(202).json({ session: await playground.resume(id, adminId(res.locals), agent) });
  });

  return router;
}
