import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { AppConfig } from './config/env.js';
import type { Database } from './db/client.js';
import { createGateway } from './gateway/gatewayService.js';
import { DEFAULT_GATEWAY_LIMITS, type GatewayLimits } from './gateway/limits.js';
import { createConcurrencyLimiter } from './lib/concurrency.js';
import type { Logger } from './lib/logger.js';
import { createRequireAdmin } from './middleware/adminAuth.js';
import { createRequireAgent } from './middleware/agentAuth.js';
import { createErrorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { requestId } from './middleware/requestId.js';
import { createAgentSelfRouter } from './routes/agentSelf.js';
import { createAgentsRouter } from './routes/agents.js';
import { createApprovalsRouter } from './routes/approvals.js';
import { createAuditRouter } from './routes/audit.js';
import { createAuthRouter } from './routes/auth.js';
import { createHealthRouter, type DatabaseCheck } from './routes/health.js';
import { createMcpGatewayRouter } from './routes/mcpGateway.js';
import { createMcpServersRouter } from './routes/mcpServers.js';
import { createPlaygroundRouter } from './routes/playground.js';
import { createPoliciesRouter } from './routes/policies.js';
import { createMaintenanceRouter } from './routes/maintenance.js';
import {
  createBudgetedModelClient,
  createOpenRouterClient,
  type ModelClient,
} from './playground/modelClient.js';
import {
  createPlaygroundService,
  type PlaygroundLimits,
  type PlaygroundService,
} from './playground/playgroundService.js';
import type { RateLimitPolicy } from './middleware/rateLimit.js';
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
  /** Overrides gateway limits (tests only). */
  gatewayLimits?: Partial<GatewayLimits>;
  /** Overrides the playground's model client (tests only). */
  modelClient?: ModelClient;
  /** Overrides playground limits (tests only). */
  playgroundLimits?: Partial<PlaygroundLimits>;
  /** Receives the playground service (tests only, e.g. to await running turns). */
  onPlayground?: (playground: PlaygroundService) => void;
}

/** Playground turns (messages and resumes) per administrator. */
export const PLAYGROUND_TURN_LIMIT: RateLimitPolicy = { windowMs: 60_000, limit: 30 };

export const JSON_BODY_LIMIT = '100kb';

export function createApp({
  config,
  logger,
  db,
  checkDatabase,
  connector,
  gatewayLimits,
  modelClient,
  playgroundLimits,
  onPlayground,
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

  const upstreamConnector = connector ?? createUpstreamConnector({ policy });
  const limits: GatewayLimits = { ...DEFAULT_GATEWAY_LIMITS, ...gatewayLimits };
  // Shared by every authorization evaluation in this process (gateway and
  // policy dry runs), so they cannot exhaust the database pool.
  const authorizationLimiter = createConcurrencyLimiter(limits.authorization);
  const gateway = createGateway({
    db,
    logger,
    cipher,
    connector: upstreamConnector,
    authorizationLimiter,
    upstreamLimiter: createConcurrencyLimiter(limits.upstream),
    limits,
  });

  app.use(createHealthRouter(checkDatabase));
  app.use(createAuthRouter({ config, db, logger, tokens, requireAdmin }));
  app.use(createAgentsRouter({ db, logger, requireAdmin }));
  app.use(createAgentSelfRouter({ requireAgent, db, logger, gateway, limits }));
  app.use(
    createMcpServersRouter({
      db,
      logger,
      cipher,
      policy,
      connector: upstreamConnector,
      requireAdmin,
    }),
  );
  app.use(createPoliciesRouter({ db, logger, requireAdmin, authorizationLimiter }));
  const staleExecutionMs = limits.staleExecutionMs;
  app.use(createApprovalsRouter({ db, logger, requireAdmin, staleExecutionMs }));
  app.use(createAuditRouter({ db, logger, requireAdmin, staleExecutionMs }));
  app.use(createMcpGatewayRouter({ gateway, requireAgent, logger, limits }));
  app.use(
    createMaintenanceRouter({
      db,
      logger,
      token: config.MAINTENANCE_TOKEN,
      auditRetentionDays: config.AUDIT_RETENTION_DAYS,
      staleExecutionMs,
    }),
  );

  const playground = createPlaygroundService({
    db,
    logger,
    gateway,
    model:
      modelClient ??
      (config.OPENROUTER_API_KEY
        ? createBudgetedModelClient(createOpenRouterClient({ apiKey: config.OPENROUTER_API_KEY }), {
            maxCalls: config.PLAYGROUND_MAX_MODEL_CALLS_PER_DAY,
          })
        : null),
    defaultModel: config.OPENROUTER_MODEL,
    extraModels: config.OPENROUTER_MODELS,
    staleExecutionMs,
    limits: playgroundLimits,
  });
  onPlayground?.(playground);
  app.use(createPlaygroundRouter({ playground, requireAdmin, turnLimit: PLAYGROUND_TURN_LIMIT }));

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return app;
}
