import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { AppConfig } from './config/env.js';
import type { Logger } from './lib/logger.js';
import { createErrorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { requestId } from './middleware/requestId.js';
import { createHealthRouter, type DatabaseCheck } from './routes/health.js';

export interface AppDependencies {
  config: AppConfig;
  logger: Logger;
  /** Resolves when the database is reachable; rejects otherwise. */
  checkDatabase: DatabaseCheck;
}

export const JSON_BODY_LIMIT = '100kb';

export function createApp({ config, logger, checkDatabase }: AppDependencies): Express {
  const app = express();

  app.disable('x-powered-by');
  // The API is not assumed to run behind a proxy unless configured otherwise.
  app.set('trust proxy', false);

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

  app.use(createHealthRouter(checkDatabase));

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return app;
}
