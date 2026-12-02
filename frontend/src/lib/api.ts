import { parseApiBaseUrl } from './env';

export const API_BASE_URL = parseApiBaseUrl(import.meta.env.VITE_API_BASE_URL);
const REQUEST_TIMEOUT_MS = 10_000;

export class ApiError extends Error {
  override readonly name = 'ApiError';

  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

export interface HealthResponse {
  status: 'ok';
  timestamp: string;
}

function isHealthResponse(value: unknown): value is HealthResponse {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return record.status === 'ok' && typeof record.timestamp === 'string';
}

export async function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}/health`, {
      signal: combined,
      headers: { Accept: 'application/json' },
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError('Backend is unreachable');
  }

  if (!response.ok) {
    throw new ApiError(`Health check failed with HTTP ${response.status}`, response.status);
  }

  const body: unknown = await response.json().catch(() => null);
  if (!isHealthResponse(body)) {
    throw new ApiError('Backend returned an unexpected health response');
  }
  return body;
}
