/**
 * A counting semaphore with a bounded wait queue. In-process only: with
 * several backend instances each one has its own limits.
 *
 * A permit is held until its holder calls `release`, which callers must do
 * only once the guarded work has really finished. In particular, a caller
 * that stops waiting for an operation because of a deadline must keep the
 * permit until the operation itself settles: a timed-out database query or
 * HTTP request is not necessarily cancelled.
 */
export interface ConcurrencyLimiter {
  /**
   * Waits for a permit. Rejects with LimiterBusyError when the queue is full
   * or when `signal` aborts while waiting (the waiter is then removed from
   * the queue and never runs). The returned function releases the permit;
   * calling it more than once has no further effect.
   */
  acquire(signal?: AbortSignal): Promise<() => void>;
  readonly active: number;
  readonly queued: number;
}

export interface ConcurrencyLimits {
  /** Operations allowed to run at the same time. */
  maxConcurrent: number;
  /** Callers allowed to wait for a permit; beyond this, acquire fails at once. */
  maxQueue: number;
}

export class LimiterBusyError extends Error {
  override readonly name = 'LimiterBusyError';
  constructor(message = 'Too many concurrent operations') {
    super(message);
  }
}

interface Waiter {
  grant: () => void;
  reject: (error: unknown) => void;
}

export function createConcurrencyLimiter(limits: ConcurrencyLimits): ConcurrencyLimiter {
  if (!Number.isInteger(limits.maxConcurrent) || limits.maxConcurrent < 1) {
    throw new RangeError('maxConcurrent must be a positive integer');
  }
  if (!Number.isInteger(limits.maxQueue) || limits.maxQueue < 0) {
    throw new RangeError('maxQueue must be a non-negative integer');
  }

  let active = 0;
  const queue: Waiter[] = [];

  const makeRelease = (): (() => void) => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      active--;
      const next = queue.shift();
      if (next) {
        active++;
        next.grant();
      }
    };
  };

  return {
    get active() {
      return active;
    },
    get queued() {
      return queue.length;
    },
    acquire(signal) {
      const abortError = () => new LimiterBusyError('Timed out waiting for capacity');
      if (signal?.aborted) return Promise.reject(abortError());
      if (active < limits.maxConcurrent) {
        active++;
        return Promise.resolve(makeRelease());
      }
      if (queue.length >= limits.maxQueue) return Promise.reject(new LimiterBusyError());

      return new Promise<() => void>((resolve, reject) => {
        const onAbort = () => {
          const index = queue.indexOf(waiter);
          if (index !== -1) queue.splice(index, 1);
          reject(abortError());
        };
        const waiter: Waiter = {
          grant: () => {
            signal?.removeEventListener('abort', onAbort);
            resolve(makeRelease());
          },
          reject,
        };
        queue.push(waiter);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
  };
}

/**
 * Runs `task` while holding a permit. The permit is released when the task's
 * promise settles, never earlier.
 */
export async function withPermit<T>(
  limiter: ConcurrencyLimiter,
  task: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const release = await limiter.acquire(signal);
  try {
    return await task();
  } finally {
    release();
  }
}
