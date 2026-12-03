import { describe, expect, it } from 'vitest';
import { createConcurrencyLimiter, LimiterBusyError, withPermit } from '../src/lib/concurrency.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('createConcurrencyLimiter', () => {
  it('rejects invalid limits', () => {
    expect(() => createConcurrencyLimiter({ maxConcurrent: 0, maxQueue: 1 })).toThrow(RangeError);
    expect(() => createConcurrencyLimiter({ maxConcurrent: 1, maxQueue: -1 })).toThrow(RangeError);
  });

  it('grants up to maxConcurrent permits, queues the rest in order and refuses beyond the queue', async () => {
    const limiter = createConcurrencyLimiter({ maxConcurrent: 2, maxQueue: 2 });
    const a = await limiter.acquire();
    const b = await limiter.acquire();
    expect(limiter.active).toBe(2);

    const order: string[] = [];
    const c = limiter.acquire().then((release) => {
      order.push('c');
      return release;
    });
    const d = limiter.acquire().then((release) => {
      order.push('d');
      return release;
    });
    expect(limiter.queued).toBe(2);
    await expect(limiter.acquire()).rejects.toBeInstanceOf(LimiterBusyError);

    a();
    const releaseC = await c;
    expect(order).toEqual(['c']);
    b();
    const releaseD = await d;
    expect(order).toEqual(['c', 'd']);
    expect(limiter.active).toBe(2);
    releaseC();
    releaseD();
    expect(limiter.active).toBe(0);
  });

  it('ignores repeated release calls', async () => {
    const limiter = createConcurrencyLimiter({ maxConcurrent: 1, maxQueue: 0 });
    const release = await limiter.acquire();
    release();
    release();
    expect(limiter.active).toBe(0);
    const again = await limiter.acquire();
    expect(limiter.active).toBe(1);
    again();
  });

  it('removes an aborted waiter from the queue so it never runs', async () => {
    const limiter = createConcurrencyLimiter({ maxConcurrent: 1, maxQueue: 5 });
    const held = await limiter.acquire();
    const controller = new AbortController();
    let ran = false;
    const waiting = withPermit(
      limiter,
      () => {
        ran = true;
        return Promise.resolve();
      },
      controller.signal,
    );
    expect(limiter.queued).toBe(1);
    controller.abort(new Error('deadline'));
    await expect(waiting).rejects.toBeInstanceOf(LimiterBusyError);
    expect(limiter.queued).toBe(0);
    held();
    await flush();
    expect(ran).toBe(false);
    expect(limiter.active).toBe(0);
  });

  it('refuses at once with an already-aborted signal', async () => {
    const limiter = createConcurrencyLimiter({ maxConcurrent: 1, maxQueue: 1 });
    await expect(limiter.acquire(AbortSignal.abort())).rejects.toBeInstanceOf(LimiterBusyError);
    expect(limiter.active).toBe(0);
  });

  it('withPermit releases only when the task settles, including on failure', async () => {
    const limiter = createConcurrencyLimiter({ maxConcurrent: 1, maxQueue: 0 });
    let finish: () => void = () => undefined;
    const running = withPermit(
      limiter,
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await flush();
    expect(limiter.active).toBe(1);
    finish();
    await running;
    expect(limiter.active).toBe(0);

    await expect(withPermit(limiter, () => Promise.reject(new Error('boom')))).rejects.toThrow(
      'boom',
    );
    expect(limiter.active).toBe(0);
  });
});
