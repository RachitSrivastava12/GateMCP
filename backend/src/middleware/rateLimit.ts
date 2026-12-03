import type { Request, RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { HttpError } from '../lib/errors.js';

/**
 * In-memory rate limiting. Limits are per process: with several backend
 * instances each one counts separately (documented limitation; no Redis).
 */
export interface RateLimitPolicy {
  windowMs: number;
  limit: number;
}

export const AUTH_RATE_LIMITS = {
  /** All bootstrap attempts per client IP. */
  bootstrapPerIp: { windowMs: 15 * 60_000, limit: 10 },
  /** Failed login attempts per client IP. */
  loginPerIp: { windowMs: 15 * 60_000, limit: 20 },
  /** Failed login attempts per target email, across all IPs. */
  loginPerEmail: { windowMs: 15 * 60_000, limit: 5 },
} as const satisfies Record<string, RateLimitPolicy>;

const clientIp = (req: Request) => ipKeyGenerator(req.ip ?? 'unknown');

function limiter(
  policy: RateLimitPolicy,
  keyGenerator: (req: Request) => string,
  onlyFailures: boolean,
): RequestHandler {
  return rateLimit({
    windowMs: policy.windowMs,
    limit: policy.limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skipSuccessfulRequests: onlyFailures,
    keyGenerator,
    handler: (_req, _res, next) => {
      next(HttpError.tooManyRequests('Too many attempts. Try again later.'));
    },
  });
}

export function createBootstrapRateLimit(): RequestHandler {
  return limiter(AUTH_RATE_LIMITS.bootstrapPerIp, (req) => `bootstrap:${clientIp(req)}`, false);
}

export function createLoginRateLimits(): RequestHandler[] {
  const emailKey = (req: Request) => {
    const email: unknown = (req.body as { email?: unknown } | undefined)?.email;
    return typeof email === 'string'
      ? `login-email:${email.trim().toLowerCase().slice(0, 254)}`
      : `login-email-missing:${clientIp(req)}`;
  };
  return [
    limiter(AUTH_RATE_LIMITS.loginPerIp, (req) => `login-ip:${clientIp(req)}`, true),
    limiter(AUTH_RATE_LIMITS.loginPerEmail, emailKey, true),
  ];
}
