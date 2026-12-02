import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { HttpError, type ErrorDetail } from '../lib/errors.js';
import { serializeError, type Logger } from '../lib/logger.js';

interface ErrorBody {
  error: { code: string; message: string; details?: ErrorDetail[]; requestId?: string };
}

/**
 * Errors raised by Express's body parser carry a `type` and a 4xx `status`.
 * Their messages can contain fragments of the request body, so fixed messages
 * are returned instead.
 */
const BODY_PARSER_ERRORS: Record<string, { status: number; code: string; message: string }> = {
  'entity.parse.failed': {
    status: 400,
    code: 'INVALID_JSON',
    message: 'Request body is not valid JSON',
  },
  'entity.too.large': {
    status: 413,
    code: 'PAYLOAD_TOO_LARGE',
    message: 'Request body is too large',
  },
  'encoding.unsupported': {
    status: 415,
    code: 'UNSUPPORTED_ENCODING',
    message: 'Unsupported content encoding',
  },
  'charset.unsupported': {
    status: 415,
    code: 'UNSUPPORTED_CHARSET',
    message: 'Unsupported charset',
  },
};

function bodyParserError(err: unknown): (typeof BODY_PARSER_ERRORS)[string] | undefined {
  if (typeof err !== 'object' || err === null || !('type' in err)) return undefined;
  const { type } = err;
  return typeof type === 'string' ? BODY_PARSER_ERRORS[type] : undefined;
}

export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(HttpError.notFound('Route not found'));
};

export function createErrorHandler(logger: Logger): ErrorRequestHandler {
  return (err: unknown, req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }

    const requestId = typeof res.locals.requestId === 'string' ? res.locals.requestId : undefined;
    let status: number;
    let body: ErrorBody;

    const parserError = bodyParserError(err);
    if (err instanceof HttpError) {
      status = err.status;
      body = { error: { code: err.code, message: err.message, details: err.details } };
    } else if (err instanceof ZodError) {
      status = 400;
      body = {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed',
          // Only paths and messages are exposed; received values are never echoed.
          details: err.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
      };
    } else if (parserError) {
      status = parserError.status;
      body = { error: { code: parserError.code, message: parserError.message } };
    } else {
      status = 500;
      body = { error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' } };
      // req.path excludes the query string, which may carry sensitive values.
      logger.error('Unhandled request error', {
        requestId,
        method: req.method,
        path: req.path,
        ...serializeError(err),
      });
    }

    if (requestId) body.error.requestId = requestId;
    res.status(status).json(body);
  };
}
