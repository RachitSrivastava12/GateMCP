import type { Database } from '../db/client.js';
import { HttpError } from '../lib/errors.js';
import { getDummyPasswordHash, hashPassword, verifyPassword } from '../security/passwords.js';
import type { AuthenticatedAdmin } from './types.js';

export const ALREADY_BOOTSTRAPPED = 'ALREADY_BOOTSTRAPPED';

/**
 * Creates the first administrator. The admin table is locked for the duration
 * of the transaction, so concurrent bootstrap requests are serialized and only
 * one can ever observe an empty table and insert.
 */
export async function bootstrapAdmin(
  db: Database,
  input: { email: string; password: string },
): Promise<AuthenticatedAdmin & { createdAt: Date }> {
  // Hash outside the transaction to keep the lock short.
  const passwordHash = await hashPassword(input.password);
  return db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('LOCK TABLE "Admin" IN SHARE ROW EXCLUSIVE MODE');
    const existing = await tx.admin.count();
    if (existing > 0) {
      throw HttpError.conflict('An administrator already exists', ALREADY_BOOTSTRAPPED);
    }
    return tx.admin.create({
      data: { email: input.email, passwordHash },
      select: { id: true, email: true, createdAt: true },
    });
  });
}

/**
 * Verifies administrator credentials. Unknown emails are checked against a
 * dummy hash so that both failure paths take comparable time, and callers get
 * the same result for "no such account" and "wrong password".
 */
export async function authenticateAdmin(
  db: Database,
  input: { email: string; password: string },
): Promise<AuthenticatedAdmin | null> {
  const admin = await db.admin.findUnique({
    where: { email: input.email },
    select: { id: true, email: true, passwordHash: true },
  });
  const valid = await verifyPassword(
    input.password,
    admin?.passwordHash ?? (await getDummyPasswordHash()),
  );
  if (!admin || !valid) return null;

  await db.admin.update({ where: { id: admin.id }, data: { lastLoginAt: new Date() } });
  return { id: admin.id, email: admin.email };
}
