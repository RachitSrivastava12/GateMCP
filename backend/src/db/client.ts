import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';

export type Database = PrismaClient;

export interface DatabaseOptions {
  /** Maximum pooled connections. */
  maxConnections?: number;
}

/**
 * Creates a Prisma client backed by node-postgres. Connection attempts and
 * individual statements are bounded so a stalled database cannot hang requests.
 *
 * The session time zone is pinned to UTC: the Prisma pg adapter sends
 * DateTime parameters as UTC wall-clock text without an offset, which
 * PostgreSQL would otherwise interpret in the server's local time zone,
 * shifting every stored timestamp (including approval expiry times).
 */
export function createDatabase(databaseUrl: string, options: DatabaseOptions = {}): Database {
  const adapter = new PrismaPg({
    connectionString: databaseUrl,
    max: options.maxConnections ?? 10,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    statement_timeout: 15_000,
    options: '-c TimeZone=UTC',
  });
  return new PrismaClient({ adapter });
}

/** Resolves when the database answers a trivial query within `timeoutMs`. */
export async function pingDatabase(db: Database, timeoutMs = 3_000): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('Database ping timed out'));
    }, timeoutMs);
  });
  try {
    await Promise.race([db.$queryRaw`SELECT 1`, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
