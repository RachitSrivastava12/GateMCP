import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config/env.js';

describe('loadConfig', () => {
  it('applies safe defaults when variables are absent', () => {
    expect(loadConfig({})).toEqual({
      NODE_ENV: 'development',
      HOST: '127.0.0.1',
      PORT: 4000,
      CORS_ORIGINS: ['http://localhost:5173'],
      LOG_LEVEL: 'info',
    });
  });

  it('coerces and normalizes provided values', () => {
    const config = loadConfig({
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
    expect(() => loadConfig({ PORT: port })).toThrow(ConfigError);
  });

  it('rejects unknown NODE_ENV and LOG_LEVEL values', () => {
    expect(() => loadConfig({ NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
    expect(() => loadConfig({ LOG_LEVEL: 'verbose' })).toThrow(/LOG_LEVEL/);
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
    expect(() => loadConfig({ CORS_ORIGINS: origins })).toThrow(/CORS_ORIGINS/);
  });

  it('does not include supplied values in error messages', () => {
    const secretLike = 'https://user:supersecretvalue@example.com';
    try {
      loadConfig({ CORS_ORIGINS: secretLike, PORT: 'not-a-port-secret' });
      expect.unreachable('loadConfig should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      const message = (error as Error).message;
      expect(message).toContain('CORS_ORIGINS');
      expect(message).toContain('PORT');
      expect(message).not.toContain('supersecretvalue');
      expect(message).not.toContain('not-a-port-secret');
    }
  });
});
