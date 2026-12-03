import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config/env.js';

const DATABASE_URL = 'postgresql://user:pw@localhost:5432/gatemcp_dev';
const JWT_SECRET = 'tJ9#qL2vR8wZ4mN6pX1sB7cF3hK5yD0gUaEoIi';
const BOOTSTRAP = 'bT4!rW8nQ2zM6kV0jH3sL9fG1dP5aYcXeUoNi';
const KEY_BYTES = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 73 + 5) % 256));
const CREDENTIAL_ENCRYPTION_KEY = KEY_BYTES.toString('base64');
const REQUIRED = { DATABASE_URL, JWT_SECRET, CREDENTIAL_ENCRYPTION_KEY };

describe('loadConfig', () => {
  it('applies safe defaults when optional variables are absent', () => {
    expect(loadConfig(REQUIRED)).toEqual({
      NODE_ENV: 'development',
      HOST: '127.0.0.1',
      PORT: 4000,
      CORS_ORIGINS: ['http://localhost:5173'],
      LOG_LEVEL: 'info',
      DATABASE_URL,
      JWT_SECRET,
      JWT_TTL_SECONDS: 3600,
      ADMIN_BOOTSTRAP_TOKEN: undefined,
      TRUST_PROXY: 0,
      CREDENTIAL_ENCRYPTION_KEY: KEY_BYTES,
      CREDENTIAL_ENCRYPTION_KEY_ID: 'v1',
      MCP_DEV_LOOPBACK_ORIGINS: [],
      OPENROUTER_API_KEY: undefined,
      OPENROUTER_MODEL: 'anthropic/claude-haiku-5.5',
      OPENROUTER_MODELS: [],
      PLAYGROUND_MAX_MODEL_CALLS_PER_DAY: 300,
      MAINTENANCE_TOKEN: undefined,
      AUDIT_RETENTION_DAYS: undefined,
    });
  });

  describe('maintenance settings', () => {
    const TOKEN = 'mT7pZ3kW9qR1xV5nB8cJ2hL6fD4gYsAeUoItQw+/';
    it('accepts a bearer-safe token and a retention period', () => {
      const config = loadConfig({
        ...REQUIRED,
        MAINTENANCE_TOKEN: TOKEN,
        AUDIT_RETENTION_DAYS: '90',
      });
      expect(config.MAINTENANCE_TOKEN).toBe(TOKEN);
      expect(config.AUDIT_RETENTION_DAYS).toBe(90);
    });
    it('rejects weak, unusable or reused tokens and invalid retention', () => {
      for (const env of [
        { MAINTENANCE_TOKEN: 'short' },
        { MAINTENANCE_TOKEN: BOOTSTRAP },
        {
          MAINTENANCE_TOKEN: JWT_SECRET.replace('#', 'x'),
          JWT_SECRET: JWT_SECRET.replace('#', 'x'),
        },
        { AUDIT_RETENTION_DAYS: '0' },
      ]) {
        expect(() => loadConfig({ ...REQUIRED, ...env })).toThrow(ConfigError);
      }
    });
  });

  describe('OpenRouter settings', () => {
    it('accepts a key and model ids; empty key means the playground is disabled', () => {
      const config = loadConfig({
        ...REQUIRED,
        OPENROUTER_API_KEY: 'sk-or-v1-0123456789abcdef0123',
        OPENROUTER_MODEL: 'openai/gpt-5-mini',
        OPENROUTER_MODELS: 'anthropic/claude-sonnet-5.5, google/gemini-3.5-flash,openai/gpt-5-mini',
      });
      expect(config.OPENROUTER_API_KEY).toBe('sk-or-v1-0123456789abcdef0123');
      expect(config.OPENROUTER_MODEL).toBe('openai/gpt-5-mini');
      expect(config.OPENROUTER_MODELS).toEqual([
        'anthropic/claude-sonnet-5.5',
        'google/gemini-3.5-flash',
        'openai/gpt-5-mini',
      ]);
      expect(
        loadConfig({ ...REQUIRED, OPENROUTER_API_KEY: '' }).OPENROUTER_API_KEY,
      ).toBeUndefined();
    });

    it('rejects malformed model ids without echoing values', () => {
      for (const env of [
        { OPENROUTER_MODEL: 'no-provider' },
        { OPENROUTER_MODELS: 'ok/model,https://evil.example/x' },
        { OPENROUTER_API_KEY: 'sk-q9Zx' },
      ]) {
        expect(() => loadConfig({ ...REQUIRED, ...env })).toThrow(ConfigError);
      }
      try {
        loadConfig({ ...REQUIRED, OPENROUTER_API_KEY: 'sk-q9Zx' });
      } catch (error) {
        expect((error as Error).message).toContain('OPENROUTER_API_KEY');
        expect((error as Error).message).not.toContain('sk-q9Zx');
      }
    });
  });

  it('requires DATABASE_URL', () => {
    expect(() => loadConfig({ JWT_SECRET, CREDENTIAL_ENCRYPTION_KEY })).toThrow(/DATABASE_URL/);
  });

  it.each(['mysql://localhost/db', 'not a url', 'http://localhost:5432/db'])(
    'rejects non-PostgreSQL DATABASE_URL %j',
    (url) => {
      expect(() => loadConfig({ ...REQUIRED, DATABASE_URL: url })).toThrow(/DATABASE_URL/);
    },
  );

  it('accepts both postgres:// and postgresql:// schemes', () => {
    expect(loadConfig({ ...REQUIRED, DATABASE_URL: 'postgres://localhost/x' }).DATABASE_URL).toBe(
      'postgres://localhost/x',
    );
  });

  it('coerces and normalizes provided values', () => {
    const config = loadConfig({
      ...REQUIRED,
      NODE_ENV: 'production',
      HOST: '0.0.0.0',
      PORT: '8080',
      CORS_ORIGINS: ' https://app.example.com/ , http://localhost:5173,https://app.example.com ',
      LOG_LEVEL: 'warn',
    });
    expect(config.PORT).toBe(8080);
    expect(config.CORS_ORIGINS).toEqual(['https://app.example.com', 'http://localhost:5173']);
  });

  it.each(['0', '65536', 'abc', '80.5'])('rejects invalid PORT %s', (port) => {
    expect(() => loadConfig({ ...REQUIRED, PORT: port })).toThrow(ConfigError);
  });

  it('rejects unknown NODE_ENV and LOG_LEVEL values', () => {
    expect(() => loadConfig({ ...REQUIRED, NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
    expect(() => loadConfig({ ...REQUIRED, LOG_LEVEL: 'verbose' })).toThrow(/LOG_LEVEL/);
  });

  it.each([
    '*',
    'example.com',
    'ftp://example.com',
    'https://example.com/path',
    'https://example.com?x=1',
    'https://user:pass@example.com',
    ' , ',
  ])('rejects unsafe or malformed CORS origin %j', (origins) => {
    expect(() => loadConfig({ ...REQUIRED, CORS_ORIGINS: origins })).toThrow(/CORS_ORIGINS/);
  });

  it('does not include supplied values in error messages', () => {
    const secretLike = 'https://user:supersecretvalue@example.com';
    try {
      loadConfig({
        CORS_ORIGINS: secretLike,
        PORT: 'not-a-port-secret',
        DATABASE_URL: 'mysql://admin:dbpassword123@db/x',
        JWT_SECRET: 'short-jwt-secret-value',
      });
      expect.unreachable('loadConfig should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      const message = (error as Error).message;
      expect(message).toContain('CORS_ORIGINS');
      expect(message).toContain('PORT');
      expect(message).not.toContain('supersecretvalue');
      expect(message).not.toContain('not-a-port-secret');
      expect(message).toContain('DATABASE_URL');
      expect(message).not.toContain('dbpassword123');
      expect(message).toContain('JWT_SECRET');
      expect(message).not.toContain('short-jwt-secret-value');
    }
  });

  describe('JWT_SECRET', () => {
    it('is required', () => {
      expect(() => loadConfig({ DATABASE_URL, CREDENTIAL_ENCRYPTION_KEY })).toThrow(/JWT_SECRET/);
    });

    it.each([
      ['too short', 'aB3$dE6^gH9*jK2'],
      ['placeholder', 'change-me-change-me-change-me-change-me'],
      ['placeholder word', 'my-super-SECRET-value-0123456789-abcdef'],
      ['low variety', 'abababababababababababababababababab'],
    ])('rejects a weak secret (%s)', (_label, secret) => {
      expect(() => loadConfig({ ...REQUIRED, JWT_SECRET: secret })).toThrow(/JWT_SECRET/);
    });

    it('bounds the token lifetime', () => {
      expect(loadConfig({ ...REQUIRED, JWT_TTL_SECONDS: '900' }).JWT_TTL_SECONDS).toBe(900);
      expect(() => loadConfig({ ...REQUIRED, JWT_TTL_SECONDS: '60' })).toThrow(/JWT_TTL_SECONDS/);
      expect(() => loadConfig({ ...REQUIRED, JWT_TTL_SECONDS: '604800' })).toThrow(
        /JWT_TTL_SECONDS/,
      );
    });
  });

  describe('ADMIN_BOOTSTRAP_TOKEN', () => {
    it('is optional, and empty means disabled', () => {
      expect(loadConfig({ ...REQUIRED, ADMIN_BOOTSTRAP_TOKEN: '' }).ADMIN_BOOTSTRAP_TOKEN).toBe(
        undefined,
      );
      expect(
        loadConfig({ ...REQUIRED, ADMIN_BOOTSTRAP_TOKEN: BOOTSTRAP }).ADMIN_BOOTSTRAP_TOKEN,
      ).toBe(BOOTSTRAP);
    });

    it('rejects weak tokens and reuse of the JWT secret', () => {
      expect(() => loadConfig({ ...REQUIRED, ADMIN_BOOTSTRAP_TOKEN: 'letmein' })).toThrow(
        /ADMIN_BOOTSTRAP_TOKEN/,
      );
      expect(() => loadConfig({ ...REQUIRED, ADMIN_BOOTSTRAP_TOKEN: JWT_SECRET })).toThrow(
        /ADMIN_BOOTSTRAP_TOKEN: Must differ from JWT_SECRET/,
      );
    });
  });

  it('validates TRUST_PROXY hop counts', () => {
    expect(loadConfig({ ...REQUIRED, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(() => loadConfig({ ...REQUIRED, TRUST_PROXY: 'true' })).toThrow(/TRUST_PROXY/);
    expect(() => loadConfig({ ...REQUIRED, TRUST_PROXY: '-1' })).toThrow(/TRUST_PROXY/);
  });

  describe('CREDENTIAL_ENCRYPTION_KEY', () => {
    it('is required', () => {
      expect(() => loadConfig({ DATABASE_URL, JWT_SECRET })).toThrow(/CREDENTIAL_ENCRYPTION_KEY/);
    });

    it.each([
      ['empty', ''],
      ['too short', Buffer.alloc(16, 7).toString('base64')],
      ['too long', Buffer.from(Array.from({ length: 48 }, (_, i) => i)).toString('base64')],
      ['not base64', 'x'.repeat(43) + '!'],
      ['hex instead of base64', KEY_BYTES.toString('hex')],
      ['all zeros', Buffer.alloc(32).toString('base64')],
      [
        'repeating pattern',
        Buffer.from(Array.from({ length: 32 }, (_, i) => i % 4)).toString('base64'),
      ],
    ])('rejects a bad key (%s) without echoing it', (_label, key) => {
      try {
        loadConfig({ ...REQUIRED, CREDENTIAL_ENCRYPTION_KEY: key });
        expect.unreachable('loadConfig should have thrown');
      } catch (error) {
        const message = (error as Error).message;
        expect(message).toContain('CREDENTIAL_ENCRYPTION_KEY');
        if (key !== '') expect(message).not.toContain(key);
      }
    });

    it('validates the key id', () => {
      expect(
        loadConfig({ ...REQUIRED, CREDENTIAL_ENCRYPTION_KEY_ID: '2026-12' })
          .CREDENTIAL_ENCRYPTION_KEY_ID,
      ).toBe('2026-12');
      for (const bad of ['', 'has space', 'x'.repeat(33)]) {
        expect(() => loadConfig({ ...REQUIRED, CREDENTIAL_ENCRYPTION_KEY_ID: bad })).toThrow(
          /CREDENTIAL_ENCRYPTION_KEY_ID/,
        );
      }
    });
  });

  describe('MCP_DEV_LOOPBACK_ORIGINS', () => {
    it('accepts exact loopback origins with ports', () => {
      expect(
        loadConfig({
          ...REQUIRED,
          MCP_DEV_LOOPBACK_ORIGINS: 'http://127.0.0.1:4100, http://[::1]:4100/',
        }).MCP_DEV_LOOPBACK_ORIGINS,
      ).toEqual(['http://127.0.0.1:4100', 'http://[::1]:4100']);
    });

    it.each([
      'http://localhost:4100',
      'http://127.0.0.1',
      'http://10.0.0.1:4100',
      'http://169.254.169.254:80',
      'http://127.0.0.1:4100/mcp',
      'http://user:pw@127.0.0.1:4100',
      '*',
    ])('rejects %j', (origin) => {
      expect(() => loadConfig({ ...REQUIRED, MCP_DEV_LOOPBACK_ORIGINS: origin })).toThrow(
        /MCP_DEV_LOOPBACK_ORIGINS/,
      );
    });

    it('is refused in production', () => {
      expect(() =>
        loadConfig({
          ...REQUIRED,
          NODE_ENV: 'production',
          MCP_DEV_LOOPBACK_ORIGINS: 'http://127.0.0.1:4100',
        }),
      ).toThrow(/MCP_DEV_LOOPBACK_ORIGINS: Is a development-only setting/);
      expect(
        loadConfig({ ...REQUIRED, NODE_ENV: 'production', MCP_DEV_LOOPBACK_ORIGINS: '' })
          .MCP_DEV_LOOPBACK_ORIGINS,
      ).toEqual([]);
    });
  });
});
