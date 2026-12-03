import type { Request } from 'express';

const MAX_TOKEN_LENGTH = 4096;
const BEARER_PATTERN = /^Bearer ([A-Za-z0-9\-._~+/]+=*)$/i;

/** Extracts a bearer token from the Authorization header, or null if absent or malformed. */
export function getBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || header.length > MAX_TOKEN_LENGTH + 7) return null;
  const match = BEARER_PATTERN.exec(header.trim());
  return match?.[1] ?? null;
}
