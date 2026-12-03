import type { LogLevel } from '../config/env.js';

type LogFields = Record<string, unknown>;

export interface Logger {
  error(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  debug(message: string, fields?: LogFields): void;
}

const SEVERITY: Record<LogLevel, number> = { silent: 0, error: 1, warn: 2, info: 3, debug: 4 };

/**
 * Minimal structured JSON logger. Callers are responsible for passing only
 * non-sensitive fields: never request headers, bodies, tokens or API keys.
 */
export function createLogger(level: LogLevel): Logger {
  const threshold = SEVERITY[level];

  const write = (lvl: Exclude<LogLevel, 'silent'>, message: string, fields?: LogFields): void => {
    if (SEVERITY[lvl] > threshold) return;
    const line = JSON.stringify({ time: new Date().toISOString(), level: lvl, message, ...fields });
    if (lvl === 'error' || lvl === 'warn') process.stderr.write(`${line}\n`);
    else process.stdout.write(`${line}\n`);
  };

  return {
    error: (message, fields) => {
      write('error', message, fields);
    },
    warn: (message, fields) => {
      write('warn', message, fields);
    },
    info: (message, fields) => {
      write('info', message, fields);
    },
    debug: (message, fields) => {
      write('debug', message, fields);
    },
  };
}

/**
 * Serializes an error for internal logs without copying arbitrary enumerable
 * properties. Prisma errors are reduced to their name and code: their messages
 * can quote query arguments (such as password or API key hashes).
 */
export function serializeError(error: unknown): LogFields {
  if (error instanceof Error) {
    if (error.name.startsWith('PrismaClient')) {
      const code = (error as { code?: unknown }).code;
      return { errorName: error.name, ...(typeof code === 'string' ? { errorCode: code } : {}) };
    }
    return { errorName: error.name, errorMessage: error.message, stack: error.stack };
  }
  return { errorName: typeof error };
}
