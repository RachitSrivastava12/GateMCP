import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Database integration tests run separately: npm run test:db
    exclude: ['tests/db/**'],
    restoreMocks: true,
  },
});
