import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { JWT_AUDIENCE, JWT_ISSUER, createAdminTokenService } from '../src/security/jwt.js';
import { TEST_JWT_SECRET } from './helpers/testConfig.js';

const ADMIN_ID = '5f0c6f1e-8a2b-4c3d-9e4f-0a1b2c3d4e5f';
const service = createAdminTokenService({ secret: TEST_JWT_SECRET, ttlSeconds: 3600 });
const key = new TextEncoder().encode(TEST_JWT_SECRET);
const now = () => Math.floor(Date.now() / 1000);

function craft(
  overrides: {
    alg?: string;
    typ?: string;
    iss?: string;
    aud?: string;
    sub?: string | null;
    iat?: number | null;
    exp?: number | null;
    secret?: string;
  } = {},
) {
  const jwt = new SignJWT({})
    .setProtectedHeader({ alg: overrides.alg ?? 'HS256', typ: overrides.typ ?? 'JWT' })
    .setIssuer(overrides.iss ?? JWT_ISSUER)
    .setAudience(overrides.aud ?? JWT_AUDIENCE);
  if (overrides.sub !== null) jwt.setSubject(overrides.sub ?? ADMIN_ID);
  if (overrides.iat !== null) jwt.setIssuedAt(overrides.iat ?? now());
  if (overrides.exp !== null) jwt.setExpirationTime(overrides.exp ?? now() + 600);
  return jwt.sign(overrides.secret ? new TextEncoder().encode(overrides.secret) : key);
}

function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

describe('admin token service', () => {
  it('issues tokens that verify to the admin ID', async () => {
    const { token, expiresAt } = await service.issue(ADMIN_ID);
    expect(await service.verify(token)).toBe(ADMIN_ID);
    expect(expiresAt.getTime() - Date.now()).toBeGreaterThan(3590_000);
    expect(expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(3600_000);

    const [header] = token.split('.');
    expect(JSON.parse(Buffer.from(header ?? '', 'base64url').toString())).toEqual({
      alg: 'HS256',
      typ: 'JWT',
    });
  });

  it('accepts a correctly crafted token (sanity check for the cases below)', async () => {
    expect(await service.verify(await craft())).toBe(ADMIN_ID);
  });

  it('rejects expired tokens', async () => {
    expect(await service.verify(await craft({ iat: now() - 7200, exp: now() - 60 }))).toBeNull();
  });

  it('rejects tokens signed with a different secret', async () => {
    const forged = await craft({ secret: 'xQ7#mV2kL9pR4wZ8nB1cF6hT3yD5gJ0sAeUiOo' });
    expect(await service.verify(forged)).toBeNull();
  });

  it('rejects other HMAC algorithms even with the right secret', async () => {
    expect(await service.verify(await craft({ alg: 'HS512' }))).toBeNull();
  });

  it('rejects unsigned "alg: none" tokens', async () => {
    const payload = {
      iss: JWT_ISSUER,
      aud: JWT_AUDIENCE,
      sub: ADMIN_ID,
      iat: now(),
      exp: now() + 600,
    };
    const unsigned = `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url(payload)}.`;
    expect(await service.verify(unsigned)).toBeNull();
  });

  it('rejects tampered payloads', async () => {
    const token = await craft();
    const [header, , signature] = token.split('.');
    const otherPayload = b64url({
      iss: JWT_ISSUER,
      aud: JWT_AUDIENCE,
      sub: '00000000-0000-4000-8000-000000000000',
      iat: now(),
      exp: now() + 600,
    });
    expect(await service.verify(`${header ?? ''}.${otherPayload}.${signature ?? ''}`)).toBeNull();
  });

  it.each([
    ['wrong issuer', { iss: 'someone-else' }],
    ['wrong audience', { aud: 'gatemcp-agent' }],
    ['wrong typ', { typ: 'at+jwt' }],
    ['missing subject', { sub: null }],
    ['missing expiry', { exp: null }],
    ['missing issued-at', { iat: null }],
    ['non-UUID subject', { sub: 'admin' }],
  ] as const)('rejects tokens with %s', async (_label, overrides) => {
    expect(await service.verify(await craft(overrides))).toBeNull();
  });

  it.each([
    '',
    'not-a-jwt',
    'a.b.c',
    'a.b',
    `${'x'.repeat(50)}.${'y'.repeat(50)}.${'z'.repeat(43)}`,
  ])('rejects malformed token %j', async (token) => {
    expect(await service.verify(token)).toBeNull();
  });
});
