import { createServer } from 'node:http';
import { createApp } from './app.js';
import { ConfigError, loadConfig } from './config/env.js';
import { createDatabase, pingDatabase } from './db/client.js';
import { createLogger, serializeError } from './lib/logger.js';

const SHUTDOWN_GRACE_MS = 10_000;

function main(): void {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }

  const logger = createLogger(config.LOG_LEVEL);
  const db = createDatabase(config.DATABASE_URL);
  const app = createApp({ config, logger, db, checkDatabase: () => pingDatabase(db) });
  const server = createServer(app);

  // Bound how long a client may take to send headers and a full request.
  server.headersTimeout = 15_000;
  server.requestTimeout = 60_000;

  server.on('error', (error) => {
    logger.error('HTTP server error', serializeError(error));
    process.exit(1);
  });

  server.listen(config.PORT, config.HOST, () => {
    logger.info('GateMCP backend listening', {
      host: config.HOST,
      port: config.PORT,
      env: config.NODE_ENV,
    });
  });

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('Shutting down', { signal });
    const forceExit = setTimeout(() => {
      logger.error('Forced shutdown after grace period');
      process.exit(1);
    }, SHUTDOWN_GRACE_MS);
    forceExit.unref();
    server.close((error) => {
      if (error) logger.error('Error during shutdown', serializeError(error));
      db.$disconnect()
        .catch((disconnectError: unknown) => {
          logger.error('Error disconnecting from database', serializeError(disconnectError));
        })
        .finally(() => {
          process.exit(error ? 1 : 0);
        });
    });
    server.closeIdleConnections();
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main();
