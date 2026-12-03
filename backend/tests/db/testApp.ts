import request from 'supertest';
import { createApp, type AppDependencies } from '../../src/app.js';
import type { Database } from '../../src/db/client.js';
import { TEST_BOOTSTRAP_TOKEN, testConfig } from '../helpers/testConfig.js';
import { createTestLogger } from '../helpers/testLogger.js';
import { getTestDatabaseUrl } from './testDatabase.js';

export const ADMIN_EMAIL = 'owner@example.test';
export const ADMIN_PASSWORD = 'a-long-and-unique-passphrase-42';

/** A full application wired to the test database, with a capturing logger. */
export function buildTestApp(
  db: Database,
  overrides: Record<string, string> = {},
  extra: Pick<
    AppDependencies,
    'connector' | 'gatewayLimits' | 'modelClient' | 'playgroundLimits' | 'onPlayground'
  > = {},
) {
  const logger = createTestLogger();
  const config = testConfig({
    DATABASE_URL: getTestDatabaseUrl(),
    ADMIN_BOOTSTRAP_TOKEN: TEST_BOOTSTRAP_TOKEN,
    ...overrides,
  });
  const app = createApp({ config, logger, db, checkDatabase: () => Promise.resolve(), ...extra });
  return { app, logger, config };
}

export function bootstrap(
  app: ReturnType<typeof buildTestApp>['app'],
  body?: object,
  token?: string,
) {
  return request(app)
    .post('/api/auth/bootstrap')
    .set('X-Bootstrap-Token', token ?? TEST_BOOTSTRAP_TOKEN)
    .send(body ?? { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
}

/** Bootstraps the admin and logs in, returning a bearer token. */
export async function loginAsAdmin(app: ReturnType<typeof buildTestApp>['app']): Promise<string> {
  await bootstrap(app).expect(201);
  const res = await request(app)
    .post('/api/auth/login')
    .send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD })
    .expect(200);
  return (res.body as { token: string }).token;
}

/** Everything the logger received, serialized, for secret-leak assertions. */
export function loggedText(logger: ReturnType<typeof createTestLogger>): string {
  return JSON.stringify([
    logger.error.mock.calls,
    logger.warn.mock.calls,
    logger.info.mock.calls,
    logger.debug.mock.calls,
  ]);
}
