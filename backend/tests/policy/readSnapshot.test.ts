import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../../src/db/client.js';
import { createConcurrencyLimiter } from '../../src/lib/concurrency.js';
import {
  authorizeToolCall,
  EVALUATION_DEADLINE_MS,
  readSnapshot,
  EvaluationTimeout,
} from '../../src/policy/authorize.js';
import { createTestLogger } from '../helpers/testLogger.js';

const AGENT = '00000000-0000-4000-8000-000000000001';
const SERVER = '00000000-0000-4000-8000-000000000002';

/** A database whose transactions stay pending until the test settles them. */
function stalledDatabase() {
  const pending: { resolve: (value: unknown) => void; reject: (error: unknown) => void }[] = [];
  const db = {
    $transaction: vi.fn(
      () =>
        new Promise((resolve, reject) => {
          pending.push({ resolve, reject });
        }),
    ),
  };
  return { db: db as unknown as Database, transaction: db.$transaction, pending };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('bounded authorization snapshots', () => {
  it('denies at the deadline but keeps the permit until the abandoned query really settles', async () => {
    vi.useFakeTimers();
    const { db, pending } = stalledDatabase();
    const limiter = createConcurrencyLimiter({ maxConcurrent: 1, maxQueue: 4 });
    const logger = createTestLogger();

    const evaluation = authorizeToolCall(
      db,
      logger,
      { agentId: AGENT, serverId: SERVER, toolName: 'tool' },
      { limiter },
    );
    await vi.advanceTimersByTimeAsync(EVALUATION_DEADLINE_MS);
    const decision = await evaluation;
    expect(decision).toMatchObject({ action: 'DENY', code: 'EVALUATION_FAILED' });

    // The query was not cancelled, so its permit is still held.
    expect(limiter.active).toBe(1);
    pending[0]?.reject(new Error('finished late'));
    await vi.advanceTimersByTimeAsync(0);
    expect(limiter.active).toBe(0);
  });

  it('counts waiting for a permit against the deadline and never runs a waiter that timed out', async () => {
    vi.useFakeTimers();
    const { db, transaction, pending } = stalledDatabase();
    const limiter = createConcurrencyLimiter({ maxConcurrent: 1, maxQueue: 4 });

    const first = readSnapshot(db, () => Promise.resolve('first'), { limiter });
    first.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(10);
    const second = readSnapshot(db, () => Promise.resolve('second'), { limiter });
    second.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(limiter.queued).toBe(1);

    await vi.advanceTimersByTimeAsync(EVALUATION_DEADLINE_MS);
    await expect(first).rejects.toBeInstanceOf(EvaluationTimeout);
    await expect(second).rejects.toBeInstanceOf(EvaluationTimeout);
    expect(limiter.queued).toBe(0);

    pending[0]?.resolve('late');
    await vi.advanceTimersByTimeAsync(0);
    expect(limiter.active).toBe(0);
    // Only the first snapshot ever reached the database.
    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('denies when the authorization queue is full', async () => {
    vi.useFakeTimers();
    const { db } = stalledDatabase();
    const limiter = createConcurrencyLimiter({ maxConcurrent: 1, maxQueue: 0 });
    const logger = createTestLogger();
    const request = { agentId: AGENT, serverId: SERVER, toolName: 'tool' };

    const first = authorizeToolCall(db, logger, request, { limiter });
    const second = await authorizeToolCall(db, logger, request, { limiter });
    expect(second).toMatchObject({ action: 'DENY', code: 'EVALUATION_FAILED' });
    expect(logger.error).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(EVALUATION_DEADLINE_MS);
    await expect(first).resolves.toMatchObject({ action: 'DENY', code: 'EVALUATION_FAILED' });
  });
});
