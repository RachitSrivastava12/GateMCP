import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

/**
 * Assigns a server-generated request ID. Client-supplied IDs are deliberately
 * ignored so that untrusted values never reach logs.
 */
export const requestId: RequestHandler = (_req, res, next) => {
  const id = randomUUID();
  res.locals.requestId = id;
  res.setHeader('X-Request-Id', id);
  next();
};
