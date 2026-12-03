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

/**
 * AES-256-GCM key for upstream MCP credentials: exactly 32 random bytes,
 * base64-encoded (`openssl rand -base64 32`). The decoded key is returned.
 */
const encryptionKey = z
  .string()
  .trim()
  .transform((value, ctx) => {
    const isBase64 = /^[A-Za-z0-9+/]{43}=$/.test(value);
    const key = isBase64 ? Buffer.from(value, 'base64') : Buffer.alloc(0);
    if (key.length !== 32) {
      ctx.addIssue({
        code: 'custom',
        message: 'Must be 32 bytes, base64-encoded (generate one with: openssl rand -base64 32)',
      });
      return z.NEVER;
    }
    // A random 32-byte key has ~28 distinct byte values; this rejects
    // hand-typed or repeated-pattern keys such as all zeros.
    if (new Set(key).size < 16) {
      ctx.addIssue({ code: 'custom', message: 'Has too little entropy; generate a random key' });
      return z.NEVER;
    }
    return key;
  });

/**
 * Development-only exception to the upstream SSRF policy: exact loopback
 * origins (http or https, IP literal, explicit port) that may be contacted,
 * e.g. the bundled demo MCP server at http://127.0.0.1:4100.
 */
const loopbackOriginList = z
  .string()
  .trim()
  .transform((value, ctx) => {
    const origins: string[] = [];
    for (const raw of value.split(',')) {
      const candidate = raw.trim();
      if (candidate === '') continue;
      let url: URL | undefined;
      try {
        url = new URL(candidate);
      } catch {
        url = undefined;
      }
      const valid =
        url !== undefined &&
        (url.protocol === 'http:' || url.protocol === 'https:') &&
        (url.hostname === '127.0.0.1' || url.hostname === '[::1]') &&
        url.port !== '' &&
        url.origin === candidate.replace(/\/$/, '');
      if (!valid || url === undefined) {
        ctx.addIssue({
          code: 'custom',
          message:
            'Each entry must be a bare loopback origin with an explicit port, e.g. http://127.0.0.1:4100',
        });
        return z.NEVER;
      }
      origins.push(url.origin);
    }
    return [...new Set(origins)];
  });

/** OpenRouter model ids, e.g. anthropic/claude-haiku-5.5 (provider/model[:variant]). */
const MODEL_ID = /^[a-z0-9][a-z0-9._-]*\/[A-Za-z0-9._:-]{1,100}$/;
const modelId = z
  .string()
  .trim()
  .regex(MODEL_ID, 'Must be an OpenRouter model id like provider/model');
const modelList = z
  .string()
  .trim()
  .transform((value, ctx) => {
    const ids = value
      .split(',')
      .map((id) => id.trim())
      .filter((id) => id !== '');
    if (ids.some((id) => !MODEL_ID.test(id))) {
      ctx.addIssue({ code: 'custom', message: 'Each entry must be an OpenRouter model id' });
      return z.NEVER;
    }
    return [...new Set(ids)];
  });

export const DEFAULT_OPENROUTER_MODEL = 'anthropic/claude-haiku-5.5';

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
  /** Decoded AES-256-GCM key for upstream MCP credentials. Never stored in the database. */
  CREDENTIAL_ENCRYPTION_KEY: encryptionKey,
  /** Identifies CREDENTIAL_ENCRYPTION_KEY; stored next to each ciphertext. */
  CREDENTIAL_ENCRYPTION_KEY_ID: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._-]{1,32}$/, 'Must be 1-32 letters, digits, dots, hyphens or underscores')
    .default('v1'),
  /**
   * Loopback origins exempt from the upstream SSRF policy. Development and
   * test only; refused when NODE_ENV=production.
   */
  MCP_DEV_LOOPBACK_ORIGINS: loopbackOriginList.default([]),
  /**
   * OpenRouter API key for the AI playground. Read only by the backend and
   * never sent to the browser. The playground is disabled when unset.
   */
  OPENROUTER_API_KEY: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().trim().min(20, 'Looks too short for an OpenRouter API key').max(512).optional(),
  ),
  /** Default playground model; it must support tool calling. */
  OPENROUTER_MODEL: modelId.default(DEFAULT_OPENROUTER_MODEL),
  /** Further models an administrator may pick in the playground. */
  OPENROUTER_MODELS: modelList.default([]),
  /**
   * Process-wide cap on OpenRouter requests in any rolling 24 hours, so the
   * key cannot be drained however the playground is used.
   */
  PLAYGROUND_MAX_MODEL_CALLS_PER_DAY: z.coerce.number().int().min(1).max(100_000).default(300),
  /**
   * Bearer token for POST /api/maintenance/run (e.g. called by cron-job.org).
   * The endpoint is disabled when unset.
   */
  MAINTENANCE_TOKEN: z.preprocess(
    (value) => (value === '' ? undefined : value),
    strongSecret
      .regex(
        /^[A-Za-z0-9\-._~+/]+=*$/,
        'Must be usable as a bearer token (generate one with: openssl rand -base64 48)',
      )
      .optional(),
  ),
  /**
   * Audit log entries older than this many days are deleted by scheduled
   * maintenance. Unset keeps them forever.
   */
  AUDIT_RETENTION_DAYS: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.coerce.number().int().min(1).max(3650).optional(),
  ),
});

const configSchema = envSchema.superRefine((config, ctx) => {
  if (config.ADMIN_BOOTSTRAP_TOKEN && config.ADMIN_BOOTSTRAP_TOKEN === config.JWT_SECRET) {
    ctx.addIssue({
      code: 'custom',
      path: ['ADMIN_BOOTSTRAP_TOKEN'],
      message: 'Must differ from JWT_SECRET',
    });
  }
  if (
    config.MAINTENANCE_TOKEN &&
    (config.MAINTENANCE_TOKEN === config.JWT_SECRET ||
      config.MAINTENANCE_TOKEN === config.ADMIN_BOOTSTRAP_TOKEN)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['MAINTENANCE_TOKEN'],
      message: 'Must differ from JWT_SECRET and ADMIN_BOOTSTRAP_TOKEN',
    });
  }
  if (config.NODE_ENV === 'production' && config.MCP_DEV_LOOPBACK_ORIGINS.length > 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['MCP_DEV_LOOPBACK_ORIGINS'],
      message: 'Is a development-only setting and must be empty in production',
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
