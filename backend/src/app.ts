import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { AppConfig } from './config/env.js';
import type { Database } from './db/client.js';
import type { Logger } from './lib/logger.js';
import { createRequireAdmin } from './middleware/adminAuth.js';
import { createRequireAgent } from './middleware/agentAuth.js';
import { createErrorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { requestId } from './middleware/requestId.js';
import { createAgentSelfRouter } from './routes/agentSelf.js';
import { createAgentsRouter } from './routes/agents.js';
import { createAuthRouter } from './routes/auth.js';
import { createHealthRouter, type DatabaseCheck } from './routes/health.js';
import { createMcpServersRouter } from './routes/mcpServers.js';
import { createPoliciesRouter } from './routes/policies.js';
import { createUpstreamConnector, type UpstreamConnector } from './mcp/upstreamClient.js';
import { createCredentialCipher } from './security/credentialCipher.js';
import { createAdminTokenService } from './security/jwt.js';

export interface AppDependencies {
  config: AppConfig;
  logger: Logger;
  db: Database;
  /** Resolves when the database is reachable; rejects otherwise. */
  checkDatabase: DatabaseCheck;
  /** Overrides the upstream MCP connector (tests only). */
  connector?: UpstreamConnector;
}

export const JSON_BODY_LIMIT = '100kb';

export function createApp({
  config,
  logger,
  db,
  checkDatabase,
  connector,
}: AppDependencies): Express {
  const app = express();

  app.disable('x-powered-by');
  // Client IPs (used for rate limiting) come from X-Forwarded-For only for the
  // configured number of trusted proxy hops.
  app.set('trust proxy', config.TRUST_PROXY === 0 ? false : config.TRUST_PROXY);

  app.use(requestId);
  app.use(helmet());
  app.use(
    cors({
      origin: config.CORS_ORIGINS,
      // Authentication uses bearer tokens, not cookies.
      credentials: false,
      maxAge: 600,
    }),
  );
  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  const tokens = createAdminTokenService({
    secret: config.JWT_SECRET,
    ttlSeconds: config.JWT_TTL_SECONDS,
  });
  const requireAdmin = createRequireAdmin({ db, tokens });
  const requireAgent = createRequireAgent({ db, logger });
  const policy = { devLoopbackOrigins: config.MCP_DEV_LOOPBACK_ORIGINS };
  const cipher = createCredentialCipher(
    config.CREDENTIAL_ENCRYPTION_KEY,
    config.CREDENTIAL_ENCRYPTION_KEY_ID,
  );

  app.use(createHealthRouter(checkDatabase));
  app.use(createAuthRouter({ config, db, tokens, requireAdmin }));
  app.use(createAgentsRouter({ db, requireAdmin }));
  app.use(createAgentSelfRouter({ requireAgent }));
  app.use(
    createMcpServersRouter({
      db,
      logger,
      cipher,
      policy,
      connector: connector ?? createUpstreamConnector({ policy }),
      requireAdmin,
    }),
  );
  app.use(createPoliciesRouter({ db, logger, requireAdmin }));

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return app;
}
