import type { Request } from 'express';
import { describe, expect, it } from 'vitest';
import { serializeError } from '../src/lib/logger.js';
import { getBearerToken } from '../src/security/bearer.js';
import { secretsEqual } from '../src/security/compare.js';
import { generateApiKey, isWellFormedApiKey } from '../src/security/apiKeys.js';

const req = (authorization?: string) => ({ headers: { authorization } }) as unknown as Request;

describe('getBearerToken', () => {
  it('extracts bearer tokens case-insensitively', () => {
    expect(getBearerToken(req('Bearer abc.def-ghi_jkl'))).toBe('abc.def-ghi_jkl');
    expect(getBearerToken(req('bearer gmcp_xyz'))).toBe('gmcp_xyz');
  });

  it.each([undefined, '', 'Bearer', 'Bearer ', 'Basic dXNlcjpwYXNz', 'Bearer a b', 'Token abc'])(
    'returns null for %j',
    (header) => {
      expect(getBearerToken(req(header))).toBeNull();
    },
  );

  it('rejects oversized headers', () => {
    expect(getBearerToken(req(`Bearer ${'a'.repeat(5000)}`))).toBeNull();
  });
});

describe('secretsEqual', () => {
  it('compares values of any length', () => {
    expect(secretsEqual('same-value', 'same-value')).toBe(true);
    expect(secretsEqual('same-value', 'same-valuE')).toBe(false);
    expect(secretsEqual('short', 'a much longer value')).toBe(false);
  });
});

describe('isWellFormedApiKey', () => {
  it('accepts generated keys and rejects lookalikes', () => {
    expect(isWellFormedApiKey(generateApiKey().key)).toBe(true);
    expect(isWellFormedApiKey('gmcp_short')).toBe(false);
    expect(isWellFormedApiKey(`gmcp_${'a'.repeat(43)}x`)).toBe(false);
    expect(isWellFormedApiKey('eyJhbGciOiJIUzI1NiJ9.e30.sig')).toBe(false);
  });
});

describe('serializeError', () => {
  it('reduces Prisma errors to name and code so query arguments are not logged', () => {
    const prismaLike = Object.assign(
      new Error(
        'Invalid `prisma.admin.create()` invocation: { passwordHash: "$argon2id$v=19$m=65536..." }',
      ),
      { name: 'PrismaClientValidationError', code: 'P2009' },
    );
    const fields = serializeError(prismaLike);
    expect(fields).toEqual({ errorName: 'PrismaClientValidationError', errorCode: 'P2009' });
    expect(JSON.stringify(fields)).not.toContain('argon2id');
  });

  it('keeps message and stack for ordinary errors', () => {
    expect(serializeError(new Error('boom'))).toMatchObject({
      errorName: 'Error',
      errorMessage: 'boom',
    });
  });
});
