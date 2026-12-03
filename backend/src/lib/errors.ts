export interface ErrorDetail {
  path: string;
  message: string;
}

/**
 * An error whose status, code and message are safe to return to API clients.
 * Any other thrown error is treated as internal and reported generically.
 */
export class HttpError extends Error {
  override readonly name = 'HttpError';

  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: ErrorDetail[],
  ) {
    super(message);
  }

  static badRequest(message = 'Bad request', details?: ErrorDetail[]): HttpError {
    return new HttpError(400, 'BAD_REQUEST', message, details);
  }

  static unauthorized(message = 'Authentication required'): HttpError {
    return new HttpError(401, 'UNAUTHORIZED', message);
  }

  static forbidden(message = 'Forbidden'): HttpError {
    return new HttpError(403, 'FORBIDDEN', message);
  }

  static notFound(message = 'Resource not found'): HttpError {
    return new HttpError(404, 'NOT_FOUND', message);
  }

  static conflict(message = 'Conflict', code = 'CONFLICT'): HttpError {
    return new HttpError(409, code, message);
  }

  static tooManyRequests(message = 'Too many requests. Try again later.'): HttpError {
    return new HttpError(429, 'RATE_LIMITED', message);
  }
}
