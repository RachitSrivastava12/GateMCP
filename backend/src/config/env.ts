import { z } from 'zod';

const LOG_LEVELS = ['silent', 'error', 'warn', 'info', 'debug'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/**
 * Parses a comma-separated list of browser origins (scheme + host + optional port).
 * Wildcards and URLs carrying paths, query strings or credentials are rejected so
 * that CORS configuration stays explicit.
 */
const originList = z
  .string()
  .trim()
  .min(1, 'At least one origin is required')
  .transform((value, ctx) => {
    const origins: string[] = [];
    for (const raw of value.split(',')) {
      const candidate = raw.trim();
      if (candidate === '') continue;
      let url: URL;
      try {
        url = new URL(candidate);
      } catch {
        ctx.addIssue({ code: 'custom', message: 'Each origin must be an absolute http(s) URL' });
        return z.NEVER;
      }
      const isHttp = url.protocol === 'http:' || url.protocol === 'https:';
      const isBareOrigin =
        url.origin === candidate.replace(/\/$/, '') && url.username === '' && url.password === '';
      if (!isHttp || !isBareOrigin) {
        ctx.addIssue({
          code: 'custom',
          message: 'Each origin must be a bare http(s) origin without path, query or credentials',
        });
        return z.NEVER;
      }
      origins.push(url.origin);
    }
    if (origins.length === 0) {
      ctx.addIssue({ code: 'custom', message: 'At least one origin is required' });
      return z.NEVER;
    }
    return [...new Set(origins)];
  });

const postgresUrl = z
  .string()
  .trim()
  .min(1)
  .refine((value) => {
    try {
      const { protocol } = new URL(value);
      return protocol === 'postgresql:' || protocol === 'postgres:';
    } catch {
      return false;
    }
  }, 'Must be a postgresql:// connection URL');

const PLACEHOLDER_PATTERN = /change|replace|example|placeholder|secret|password|xxxx/i;

/**
 * A high-entropy secret supplied by the operator (e.g. `openssl rand -base64 48`).
 * Rejects short values, obvious placeholders and low-variety strings.
 */
const strongSecret = z
  .string()
  .min(32, 'Must be at least 32 characters (generate one with: openssl rand -base64 48)')
  .max(512)
  .refine((value) => !PLACEHOLDER_PATTERN.test(value), 'Looks like a placeholder value')
  .refine((value) => new Set(value).size >= 12, 'Has too little character variety');

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  CORS_ORIGINS: originList.default(['http://localhost:5173']),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  DATABASE_URL: postgresUrl,
  /** HMAC-SHA256 key for administrator session tokens. */
  JWT_SECRET: strongSecret,
  /** Administrator session lifetime in seconds (5 minutes to 24 hours). */
  JWT_TTL_SECONDS: z.coerce.number().int().min(300).max(86_400).default(3600),
  /**
   * One-time token that authorizes creating the first administrator. Bootstrap
   * is disabled when unset; it is refused anyway once an administrator exists.
   */
  ADMIN_BOOTSTRAP_TOKEN: z.preprocess(
    (value) => (value === '' ? undefined : value),
    strongSecret.optional(),
  ),
  /** Number of trusted reverse-proxy hops in front of the API (0 = none). */
  TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),
});

const configSchema = envSchema.superRefine((config, ctx) => {
  if (config.ADMIN_BOOTSTRAP_TOKEN && config.ADMIN_BOOTSTRAP_TOKEN === config.JWT_SECRET) {
    ctx.addIssue({
      code: 'custom',
      path: ['ADMIN_BOOTSTRAP_TOKEN'],
      message: 'Must differ from JWT_SECRET',
    });
  }
});

export type AppConfig = z.infer<typeof envSchema>;

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

/**
 * Validates configuration from an environment-like object. Error messages list
 * variable names and problems only, never the supplied values, so secrets that
 * are added to the environment later cannot leak through startup failures.
 */
export function loadConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  const result = configSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => {
      const key = issue.path.join('.') || '(root)';
      return `  - ${key}: ${issue.message}`;
    });
    throw new ConfigError(`Invalid environment configuration:\n${problems.join('\n')}`);
  }
  return result.data;
}
