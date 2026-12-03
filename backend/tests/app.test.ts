import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { Database } from '../src/db/client.js';
import { testConfig } from './helpers/testConfig.js';
import { createTestLogger } from './helpers/testLogger.js';

// These tests never reach a route that queries the database.
const unusedDb = {} as Database;

function buildApp(checkDatabase: () => Promise<void> = () => Promise.resolve()) {
  const logger = createTestLogger();
  const config = testConfig();
  return { app: createApp({ config, logger, db: unusedDb, checkDatabase }), logger };
}

describe('GET /health', () => {
  it('reports service health without caching', async () => {
    const { app } = buildApp();
    const res = await request(app).get('/health');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      status: 'ok',
      timestamp: expect.any(String) as string,
      database: 'ok',
    });
    expect(Number.isNaN(Date.parse((res.body as { timestamp: string }).timestamp))).toBe(false);
  });

  it('returns 503 without driver details when the database is unreachable', async () => {
    const { app, logger } = buildApp(() =>
      Promise.reject(new Error('connect ECONNREFUSED postgres://admin:secretpw@db:5432')),
    );
    const res = await request(app).get('/health');

    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ status: 'unavailable', database: 'unavailable' });
    expect(res.text).not.toContain('secretpw');
    expect(res.text).not.toContain('ECONNREFUSED');
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('sets security headers and a server-generated request ID', async () => {
    const { app } = buildApp();
    const res = await request(app).get('/health').set('X-Request-Id', 'client-supplied');

    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBeDefined();
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.headers['x-request-id']).not.toBe('client-supplied');
  });
});

describe('CORS', () => {
  it('allows configured origins', async () => {
    const { app } = buildApp();
    const res = await request(app).get('/health').set('Origin', 'http://localhost:5173');
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
  });

  it('does not grant access to other origins', async () => {
    const { app } = buildApp();
    const res = await request(app).get('/health').set('Origin', 'https://evil.example');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('error handling', () => {
  it('returns a JSON 404 for unknown routes', async () => {
    const { app } = buildApp();
    const res = await request(app).get('/does-not-exist');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'Route not found',
        requestId: res.headers['x-request-id'] as string,
      },
    });
  });

  it('rejects malformed JSON without echoing the body', async () => {
    const { app, logger } = buildApp();
    const res = await request(app)
      .post('/health')
      .set('Content-Type', 'application/json')
      .send('{"apiKey": "sk-live-secret-value",');

    expect(res.status).toBe(400);
    expect((res.body as { error: { code: string } }).error.code).toBe('INVALID_JSON');
    expect(res.text).not.toContain('sk-live-secret-value');
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('rejects oversized JSON bodies', async () => {
    const { app } = buildApp();
    const res = await request(app)
      .post('/health')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ data: 'x'.repeat(200 * 1024) }));

    expect(res.status).toBe(413);
    expect((res.body as { error: { code: string } }).error.code).toBe('PAYLOAD_TOO_LARGE');
  });
});
