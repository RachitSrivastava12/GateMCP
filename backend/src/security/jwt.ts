import { randomUUID } from 'node:crypto';
import { SignJWT, errors as joseErrors, jwtVerify } from 'jose';

export const JWT_ALGORITHM = 'HS256';
export const JWT_ISSUER = 'gatemcp';
export const JWT_AUDIENCE = 'gatemcp-admin';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface IssuedToken {
  token: string;
  expiresAt: Date;
}

export interface AdminTokenService {
  issue(adminId: string): Promise<IssuedToken>;
  /** Returns the administrator ID, or null for any invalid, expired or foreign token. */
  verify(token: string): Promise<string | null>;
}

/**
 * Administrator session tokens: HS256-signed JWTs with issuer, audience,
 * subject, issued-at and expiry. Verification pins the algorithm, so tokens
 * using `none` or any other algorithm are rejected.
 */
export function createAdminTokenService(options: {
  secret: string;
  ttlSeconds: number;
}): AdminTokenService {
  const key = new TextEncoder().encode(options.secret);

  return {
    async issue(adminId) {
      const issuedAt = Math.floor(Date.now() / 1000);
      const expiresAtSeconds = issuedAt + options.ttlSeconds;
      const token = await new SignJWT({})
        .setProtectedHeader({ alg: JWT_ALGORITHM, typ: 'JWT' })
        .setIssuer(JWT_ISSUER)
        .setAudience(JWT_AUDIENCE)
        .setSubject(adminId)
        .setJti(randomUUID())
        .setIssuedAt(issuedAt)
        .setExpirationTime(expiresAtSeconds)
        .sign(key);
      return { token, expiresAt: new Date(expiresAtSeconds * 1000) };
    },

    async verify(token) {
      try {
        const { payload } = await jwtVerify(token, key, {
          algorithms: [JWT_ALGORITHM],
          issuer: JWT_ISSUER,
          audience: JWT_AUDIENCE,
          typ: 'JWT',
          requiredClaims: ['sub', 'exp', 'iat'],
          clockTolerance: 5,
        });
        return typeof payload.sub === 'string' && UUID_PATTERN.test(payload.sub)
          ? payload.sub
          : null;
      } catch (error) {
        if (error instanceof joseErrors.JOSEError) return null;
        throw error;
      }
    },
  };
}
