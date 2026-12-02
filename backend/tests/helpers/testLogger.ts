import { vi } from 'vitest';
import type { Logger } from '../../src/lib/logger.js';

export function createTestLogger() {
  return {
    error: vi.fn<Logger['error']>(),
    warn: vi.fn<Logger['warn']>(),
    info: vi.fn<Logger['info']>(),
    debug: vi.fn<Logger['debug']>(),
  } satisfies Logger;
}
