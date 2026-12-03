import { describe, expect, it } from 'vitest';
import { assertSeedAllowed } from '../src/db/seed.js';

describe('assertSeedAllowed', () => {
  it('refuses to seed in production', () => {
    expect(() => {
      assertSeedAllowed('production');
    }).toThrow(/production/);
  });

  it.each([undefined, 'development', 'test'])('allows seeding when NODE_ENV=%s', (env) => {
    expect(() => {
      assertSeedAllowed(env);
    }).not.toThrow();
  });
});
