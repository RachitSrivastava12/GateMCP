import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config/env.js';

const DATABASE_URL = 'postgresql://user:pw@localhost:5432/gatemcp_dev';
const JWT_SECRET = 'tJ9#qL2vR8wZ4mN6pX1sB7cF3hK5yD0gUaEoIi';
const BOOTSTRAP = 'bT4!rW8nQ2zM6kV0jH3sL9fG1dP5aYcXeUoNi';
const REQUIRED = { DATABASE_URL, JWT_SECRET };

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
    });
  });

  it('requires DATABASE_URL', () => {
    expect(() => loadConfig({ JWT_SECRET })).toThrow(/DATABASE_URL/);
  });

  it.each(['mysql://localhost/db', 'not a url', 'http://localhost:5432/db'])(
    'rejects non-PostgreSQL DATABASE_URL %j',
    (url) => {
      expect(() => loadConfig({ JWT_SECRET, DATABASE_URL: url })).toThrow(/DATABASE_URL/);
    },
  );

  it('accepts both postgres:// and postgresql:// schemes', () => {
    expect(loadConfig({ JWT_SECRET, DATABASE_URL: 'postgres://localhost/x' }).DATABASE_URL).toBe(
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
      expect(() => loadConfig({ DATABASE_URL })).toThrow(/JWT_SECRET/);
    });

    it.each([
      ['too short', 'aB3$dE6^gH9*jK2'],
      ['placeholder', 'change-me-change-me-change-me-change-me'],
      ['placeholder word', 'my-super-SECRET-value-0123456789-abcdef'],
      ['low variety', 'abababababababababababababababababab'],
    ])('rejects a weak secret (%s)', (_label, secret) => {
      expect(() => loadConfig({ DATABASE_URL, JWT_SECRET: secret })).toThrow(/JWT_SECRET/);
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
});
