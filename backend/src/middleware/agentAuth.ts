import type { RequestHandler } from 'express';
import type { Database } from '../db/client.js';
import { HttpError } from '../lib/errors.js';
import { serializeError, type Logger } from '../lib/logger.js';
import { hashApiKey, isWellFormedApiKey } from '../security/apiKeys.js';
import { getBearerToken } from '../security/bearer.js';

const LAST_USED_RESOLUTION_MS = 60_000;

/** Best-effort usage timestamp, written at most once per minute per agent. */
export async function recordAgentUsage(
  db: Database,
  logger: Logger,
  agentId: string,
): Promise<void> {
  const threshold = new Date(Date.now() - LAST_USED_RESOLUTION_MS);
  try {
    await db.agent.updateMany({
      where: { id: agentId, OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: threshold } }] },
      data: { lastUsedAt: new Date() },
    });
  } catch (error) {
    logger.warn('Failed to record agent usage', { agentId, ...serializeError(error) });
  }
}

/**
 * Accepts only agent API keys. The presented key is hashed and looked up by
 * its digest, so a rotated or deleted key stops working on the next request.
 * Administrator JWTs never match the key format and are refused.
 */
export function createRequireAgent(deps: { db: Database; logger: Logger }): RequestHandler {
  return async (req, res, next) => {
    res.setHeader('WWW-Authenticate', 'Bearer realm="gatemcp-agent"');
    const key = getBearerToken(req);
    if (!key || !isWellFormedApiKey(key)) {
      next(HttpError.unauthorized('A valid agent API key is required'));
      return;
    }
    const keyHash = hashApiKey(key);
    const agent = await deps.db.agent.findUnique({
      where: { apiKeyHash: keyHash },
      select: { id: true, name: true, status: true },
    });
    if (!agent) {
      next(HttpError.unauthorized('A valid agent API key is required'));
      return;
    }
    if (agent.status !== 'ACTIVE') {
      next(new HttpError(403, 'AGENT_DISABLED', 'This agent is disabled'));
      return;
    }

    await recordAgentUsage(deps.db, deps.logger, agent.id);

    res.removeHeader('WWW-Authenticate');
    res.locals.agent = { id: agent.id, name: agent.name };
    res.locals.agentKeyHash = keyHash;
    next();
  };
}
