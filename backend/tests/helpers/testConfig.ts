import { loadConfig, type AppConfig } from '../../src/config/env.js';

/** Random-looking test-only secrets (never used outside the test suite). */
export const TEST_JWT_SECRET = 'tJ9#qL2vR8wZ4mN6pX1sB7cF3hK5yD0gUaEoIi';
export const TEST_BOOTSTRAP_TOKEN = 'bT4!rW8nQ2zM6kV0jH3sL9fG1dP5aYcXeUoNi';

export function testConfig(overrides: Record<string, string> = {}): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    CORS_ORIGINS: 'http://localhost:5173',
    DATABASE_URL: 'postgresql://localhost:5432/unused_in_unit_tests',
    JWT_SECRET: TEST_JWT_SECRET,
    ...overrides,
  });
}
