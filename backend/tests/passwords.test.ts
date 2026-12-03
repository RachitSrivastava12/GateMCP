import { describe, expect, it } from 'vitest';
import {
  ARGON2_PARAMS,
  getDummyPasswordHash,
  hashPassword,
  verifyPassword,
} from '../src/security/passwords.js';

describe('password hashing', () => {
  it('produces an Argon2id PHC string with the configured parameters', async () => {
    const hash = await hashPassword('correct horse battery staple');
    const { memoryKiB, passes, parallelism } = ARGON2_PARAMS;
    expect(hash).toMatch(
      new RegExp(
        `^\\$argon2id\\$v=19\\$m=${memoryKiB},t=${passes},p=${parallelism}\\$[A-Za-z0-9+/]{22}\\$[A-Za-z0-9+/]{43}$`,
      ),
    );
    expect(hash).not.toContain('correct horse');
  });

  it('salts every hash', async () => {
    const [a, b] = await Promise.all([
      hashPassword('same password!!'),
      hashPassword('same password!!'),
    ]);
    expect(a).not.toBe(b);
  });

  it('verifies the right password and rejects others', async () => {
    const hash = await hashPassword('Tr0ub4dor&3-but-longer');
    expect(await verifyPassword('Tr0ub4dor&3-but-longer', hash)).toBe(true);
    expect(await verifyPassword('Tr0ub4dor&3-but-longeR', hash)).toBe(false);
    expect(await verifyPassword('', hash)).toBe(false);
  });

  it('handles long and non-ASCII passphrases without truncation', async () => {
    const long = `${'ü'.repeat(100)}-tail-A`;
    const hash = await hashPassword(long);
    expect(await verifyPassword(long, hash)).toBe(true);
    expect(await verifyPassword(`${'ü'.repeat(100)}-tail-B`, hash)).toBe(false);
  });

  it.each([
    ['empty', ''],
    ['bcrypt', '$2b$12$abcdefghijklmnopqrstuuJ8q7m1Lr0sQyJ9gX9F0uM0b3dN6mQW'],
    [
      'argon2i',
      '$argon2i$v=19$m=65536,t=3,p=4$c29tZXNhbHRzb21lc2FsdA$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaA',
    ],
    [
      'huge memory',
      '$argon2id$v=19$m=9999999,t=3,p=4$c29tZXNhbHRzb21lc2FsdA$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaA',
    ],
    [
      'zero passes',
      '$argon2id$v=19$m=65536,t=0,p=4$c29tZXNhbHRzb21lc2FsdA$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaA',
    ],
  ])('returns false for unusable stored hashes (%s)', async (_label, stored) => {
    expect(await verifyPassword('anything-at-all', stored)).toBe(false);
  });

  it('verifies hashes created with other in-bounds parameters', async () => {
    // Simulates a stored hash from older, weaker parameters.
    const { argon2Sync } = await import('node:crypto');
    const salt = Buffer.from('0123456789abcdef');
    const tag = argon2Sync('argon2id', {
      message: 'legacy-password-1',
      nonce: salt,
      memory: 19_456,
      passes: 2,
      parallelism: 1,
      tagLength: 32,
    });
    const b64 = (b: Buffer) => b.toString('base64').replace(/=+$/, '');
    const stored = `$argon2id$v=19$m=19456,t=2,p=1$${b64(salt)}$${b64(tag)}`;
    expect(await verifyPassword('legacy-password-1', stored)).toBe(true);
  });

  it('provides a stable, valid dummy hash for timing equalization', async () => {
    const dummy = await getDummyPasswordHash();
    expect(await getDummyPasswordHash()).toBe(dummy);
    expect(dummy.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword('guess', dummy)).toBe(false);
  });
});
