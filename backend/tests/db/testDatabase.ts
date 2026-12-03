import { existsSync } from 'node:fs';
import { afterAll, beforeEach } from 'vitest';
import { createDatabase, type Database } from '../../src/db/client.js';

const TEST_DATABASE_NAME = /_test$/;

interface DatabaseIdentity {
  host: string;
  port: string;
  database: string;
}

function identify(url: string): DatabaseIdentity {
  const parsed = new URL(url);
  return {
    host: parsed.hostname.toLowerCase(),
    port: parsed.port || '5432',
    database: decodeURIComponent(parsed.pathname.replace(/^\//, '')),
  };
}

/**
 * Refuses any database that is not clearly a disposable test database: the
 * name must end in "_test" and it must not be the configured DATABASE_URL.
 * Database tests truncate tables, so this guard protects unrelated data.
 */
export function assertSafeTestDatabaseUrl(testUrl: string, appUrl: string | undefined): void {
  const test = identify(testUrl);
  if (!TEST_DATABASE_NAME.test(test.database)) {
    throw new Error('TEST_DATABASE_URL must point to a database whose name ends with "_test"');
  }
  if (appUrl) {
    const app = identify(appUrl);
    if (app.host === test.host && app.port === test.port && app.database === test.database) {
      throw new Error('TEST_DATABASE_URL must not be the same database as DATABASE_URL');
    }
  }
}

export function getTestDatabaseUrl(): string {
  if (!process.env.TEST_DATABASE_URL && existsSync('.env')) process.loadEnvFile('.env');
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      'TEST_DATABASE_URL is not set. Create a dedicated database (e.g. `createdb gatemcp_test`) ' +
        'and set TEST_DATABASE_URL in backend/.env.',
    );
  }
  assertSafeTestDatabaseUrl(url, process.env.DATABASE_URL);
  return url;
}

export function createTestDatabase(): Database {
  return createDatabase(getTestDatabaseUrl(), { maxConnections: 20 });
}

/** Empties every GateMCP table after re-checking, server-side, which database is connected. */
export async function resetDatabase(db: Database): Promise<void> {
  const [row] = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
  if (!row || !TEST_DATABASE_NAME.test(row.name)) {
    throw new Error('Refusing to reset a database whose name does not end with "_test"');
  }
  await db.$executeRawUnsafe(
    'TRUNCATE TABLE "AuditLog", "ApprovalRequest", "ToolPolicy", "Agent", "McpServer", "Admin" CASCADE',
  );
}

/**
 * Registers per-file lifecycle hooks: tables are emptied before every test and
 * again after the file finishes (afterAll runs even when tests fail), so no
 * fixtures outlive the suite.
 */
export function useTestDatabase(): Database {
  const db = createTestDatabase();
  beforeEach(async () => {
    await resetDatabase(db);
  });
  afterAll(async () => {
    try {
      await resetDatabase(db);
    } finally {
      await db.$disconnect();
    }
  });
  return db;
}
