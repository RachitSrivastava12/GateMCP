import { execFileSync } from 'node:child_process';
import { createDatabase } from '../../src/db/client.js';
import { getTestDatabaseUrl, resetDatabase } from './testDatabase.js';

/**
 * Applies the committed migrations to the dedicated test database with
 * `prisma migrate deploy`, which never drops data or creates new migrations.
 * Returns a teardown that empties the test database after the whole run,
 * including runs where tests fail.
 */
export default function setup(): () => Promise<void> {
  const url = getTestDatabaseUrl();
  try {
    execFileSync('node_modules/.bin/prisma', ['migrate', 'deploy'], {
      env: { ...process.env, DATABASE_URL: url },
      stdio: 'pipe',
    });
  } catch (error) {
    const { stdout, stderr } = error as { stdout?: Buffer; stderr?: Buffer };
    throw new Error(
      `Applying migrations to the test database failed:\n${stdout?.toString() ?? ''}\n${stderr?.toString() ?? ''}`,
      { cause: error },
    );
  }

  return async () => {
    const db = createDatabase(url, { maxConnections: 1 });
    try {
      await resetDatabase(db);
    } finally {
      await db.$disconnect();
    }
  };
}
