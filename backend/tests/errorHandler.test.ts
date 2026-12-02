import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { HttpError } from '../src/lib/errors.js';
import { createErrorHandler, notFoundHandler } from '../src/middleware/errorHandler.js';
import { requestId } from '../src/middleware/requestId.js';
import { createTestLogger } from './helpers/testLogger.js';

function buildApp() {
  const logger = createTestLogger();
  const app = express();
  app.use(requestId);
  app.use(express.json());

  app.get('/http-error', () => {
    throw HttpError.forbidden('Agent is disabled');
  });
  app.get('/async-http-error', async () => {
    await Promise.resolve();
    throw HttpError.conflict('Already claimed');
  });
  app.post('/validate', (req, res) => {
    const body = z.object({ name: z.string().min(1), count: z.number().int() }).parse(req.body);
    res.json(body);
  });
  app.get('/crash', () => {
    throw new Error('database password=hunter2 rejected');
  });
  app.get('/crash-non-error', () => {
    // eslint-disable-next-line @typescript-eslint/only-throw-error
    throw 'string failure';
  });

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));
  return { app, logger };
}

describe('createErrorHandler', () => {
  it('maps HttpError to its status, code and message', async () => {
    const { app, logger } = buildApp();
    const res = await request(app).get('/http-error');

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ error: { code: 'FORBIDDEN', message: 'Agent is disabled' } });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('handles errors thrown from async handlers', async () => {
    const { app } = buildApp();
    const res = await request(app).get('/async-http-error');

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: { code: 'CONFLICT' } });
  });

  it('maps ZodError to a 400 with paths and messages but not received values', async () => {
    const { app } = buildApp();
    const res = await request(app)
      .post('/validate')
      .send({ name: '', count: 'secret-count-value' });

    expect(res.status).toBe(400);
    const body = res.body as { error: { code: string; details: { path: string }[] } };
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.details.map((d) => d.path).sort()).toEqual(['count', 'name']);
    expect(res.text).not.toContain('secret-count-value');
  });

  it('hides internal error details from clients and logs them server-side', async () => {
    const { app, logger } = buildApp();
    const res = await request(app).get('/crash?token=abc123');

    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred',
        requestId: res.headers['x-request-id'] as string,
      },
    });
    expect(res.text).not.toContain('hunter2');
    expect(res.text).not.toContain('stack');

    expect(logger.error).toHaveBeenCalledTimes(1);
    const [, fields] = logger.error.mock.calls[0] ?? [];
    expect(fields).toMatchObject({
      requestId: res.headers['x-request-id'] as string,
      method: 'GET',
      path: '/crash',
      errorName: 'Error',
    });
    expect(JSON.stringify(fields)).not.toContain('abc123');
  });

  it('handles non-Error throwables as internal errors', async () => {
    const { app, logger } = buildApp();
    const res = await request(app).get('/crash-non-error');

    expect(res.status).toBe(500);
    expect(logger.error).toHaveBeenCalledWith(
      'Unhandled request error',
      expect.objectContaining({ errorName: 'string' }),
    );
  });
});
