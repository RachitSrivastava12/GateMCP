import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, fetchHealth, request } from './api';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('request', () => {
  it('parses the backend error envelope', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid request body',
            details: [{ path: 'name', message: 'Too short' }],
            requestId: 'req-1',
          },
        },
        400,
      ),
    );
    const error = await request('/api/agents').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Invalid request body',
      details: [{ path: 'name', message: 'Too short' }],
      requestId: 'req-1',
    });
  });

  it('never sends cookies and reports unreachable backends', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fail'));
    await expect(request('/api/agents')).rejects.toThrow('Backend is unreachable');
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ credentials: 'omit' });
  });
});

describe('fetchHealth', () => {
  it('reports HTTP failures and malformed responses', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ status: 'error' }, 503))
      .mockResolvedValueOnce(json({ status: 'maybe' }));
    await expect(fetchHealth()).rejects.toThrow('Health check failed with HTTP 503');
    await expect(fetchHealth()).rejects.toThrow('Backend returned an unexpected health response');
  });
});
