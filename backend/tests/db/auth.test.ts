import { SignJWT } from 'jose';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { JWT_AUDIENCE, JWT_ISSUER } from '../../src/security/jwt.js';
import { TEST_BOOTSTRAP_TOKEN, TEST_JWT_SECRET } from '../helpers/testConfig.js';
import { createAdmin } from './factories.js';
import {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  bootstrap,
  buildTestApp,
  loggedText,
  loginAsAdmin,
} from './testApp.js';
import { useTestDatabase } from './testDatabase.js';

const db = useTestDatabase();

type ErrorBody = { error: { code: string; message: string } };
const code = (res: request.Response) => (res.body as ErrorBody).error.code;

describe('POST /api/auth/bootstrap', () => {
  it('creates the first administrator with a hashed password', async () => {
    const { app } = buildTestApp(db);
    const res = await bootstrap(app, { email: '  Owner@Example.TEST ', password: ADMIN_PASSWORD });

    expect(res.status).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      admin: {
        id: expect.any(String) as string,
        email: ADMIN_EMAIL,
        createdAt: expect.any(String) as string,
      },
    });
    expect(res.text).not.toContain('passwordHash');
    expect(res.text).not.toContain(ADMIN_PASSWORD);

    const stored = await db.admin.findUniqueOrThrow({ where: { email: ADMIN_EMAIL } });
    expect(stored.passwordHash.startsWith('$argon2id$v=19$')).toBe(true);
    expect(stored.passwordHash).not.toContain(ADMIN_PASSWORD);
  });

  it('is refused once an administrator exists', async () => {
    const { app } = buildTestApp(db);
    await bootstrap(app).expect(201);
    const res = await bootstrap(app, { email: 'second@example.test', password: ADMIN_PASSWORD });
    expect(res.status).toBe(409);
    expect(code(res)).toBe('ALREADY_BOOTSTRAPPED');
    expect(await db.admin.count()).toBe(1);
  });

  it.each([
    ['missing token', undefined],
    ['wrong token', 'zR5^nT8wQ1mK4vB7xC0jL3hG6fD9sAyPeUoIa'],
    ['token prefix', TEST_BOOTSTRAP_TOKEN.slice(0, -1)],
  ])('rejects %s without revealing bootstrap state', async (_label, token) => {
    const { app } = buildTestApp(db);
    const req = request(app)
      .post('/api/auth/bootstrap')
      .send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
    if (token) req.set('X-Bootstrap-Token', token);
    const res = await req;
    expect(res.status).toBe(401);
    expect(await db.admin.count()).toBe(0);

    // Even after bootstrap, unauthorized callers get 401, not 409.
    await bootstrap(app).expect(201);
    const after = request(app)
      .post('/api/auth/bootstrap')
      .send({ email: 'x@example.test', password: ADMIN_PASSWORD });
    if (token) after.set('X-Bootstrap-Token', token);
    expect((await after).status).toBe(401);
  });

  it('is disabled when no bootstrap token is configured', async () => {
    const { app } = buildTestApp(db, { ADMIN_BOOTSTRAP_TOKEN: '' });
    const res = await bootstrap(app);
    expect(res.status).toBe(403);
    expect(code(res)).toBe('BOOTSTRAP_DISABLED');
    expect(await db.admin.count()).toBe(0);
  });

  it('validates the body without echoing the password', async () => {
    const { app } = buildTestApp(db);
    const weak = 'short-pw';
    const res = await bootstrap(app, { email: 'not-an-email', password: weak, isAdmin: true });
    expect(res.status).toBe(400);
    expect(res.text).not.toContain(weak);
    expect(await db.admin.count()).toBe(0);
  });

  it('creates exactly one administrator under concurrent requests', async () => {
    const { app } = buildTestApp(db);
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        bootstrap(app, { email: `racer${i}@example.test`, password: ADMIN_PASSWORD }),
      ),
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(7);
    expect(await db.admin.count()).toBe(1);
  });

  it('rate-limits repeated attempts per client', async () => {
    const { app } = buildTestApp(db);
    for (let i = 0; i < 10; i += 1) {
      await request(app).post('/api/auth/bootstrap').set('X-Bootstrap-Token', 'wrong').send({});
    }
    const res = await bootstrap(app);
    expect(res.status).toBe(429);
    expect(code(res)).toBe('RATE_LIMITED');
    expect(await db.admin.count()).toBe(0);
  });
});

describe('POST /api/auth/login', () => {
  it('returns a bearer token for valid credentials and records the login', async () => {
    const { app } = buildTestApp(db);
    await bootstrap(app).expect(201);
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'OWNER@example.test', password: ADMIN_PASSWORD });

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.body as { token: string; tokenType: string; expiresAt: string; admin: object };
    expect(body.tokenType).toBe('Bearer');
    expect(body.token.split('.')).toHaveLength(3);
    expect(Date.parse(body.expiresAt)).toBeGreaterThan(Date.now());
    expect(body.admin).toEqual({ id: expect.any(String) as string, email: ADMIN_EMAIL });
    expect(res.text).not.toContain('passwordHash');

    const stored = await db.admin.findUniqueOrThrow({ where: { email: ADMIN_EMAIL } });
    expect(stored.lastLoginAt).not.toBeNull();
  });

  it('gives the same generic response for a wrong password and an unknown email', async () => {
    const { app } = buildTestApp(db);
    await bootstrap(app).expect(201);
    const wrongPassword = await request(app)
      .post('/api/auth/login')
      .send({ email: ADMIN_EMAIL, password: 'definitely-not-it' });
    const unknownEmail = await request(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@example.test', password: ADMIN_PASSWORD });

    for (const res of [wrongPassword, unknownEmail]) {
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({
        error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' },
      });
      expect(res.text).not.toContain('definitely-not-it');
    }
  });

  it('locks out an email after repeated failures, from any client', async () => {
    const { app } = buildTestApp(db);
    await bootstrap(app).expect(201);
    for (let i = 0; i < 5; i += 1) {
      await request(app)
        .post('/api/auth/login')
        .send({ email: ADMIN_EMAIL, password: `wrong-${i}` })
        .expect(401);
    }
    // Even the correct password is refused while the limit is active.
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
    expect(res.status).toBe(429);
    expect(code(res)).toBe('RATE_LIMITED');
    expect(res.headers['ratelimit-policy'] ?? res.headers.ratelimit).toBeDefined();
  });

  it('does not count successful logins toward the limit', async () => {
    const { app } = buildTestApp(db);
    await bootstrap(app).expect(201);
    for (let i = 0; i < 8; i += 1) {
      await request(app)
        .post('/api/auth/login')
        .send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD })
        .expect(200);
    }
  });

  it('rejects malformed login bodies', async () => {
    const { app } = buildTestApp(db);
    for (const body of [
      {},
      { email: ADMIN_EMAIL },
      { email: ADMIN_EMAIL, password: '' },
      { email: 5, password: 'x' },
    ]) {
      expect((await request(app).post('/api/auth/login').send(body)).status).toBe(400);
    }
  });
});

describe('administrator session tokens', () => {
  const key = new TextEncoder().encode(TEST_JWT_SECRET);
  const now = () => Math.floor(Date.now() / 1000);

  async function tokenFor(sub: string, exp = now() + 600, secret = key) {
    return new SignJWT({})
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setSubject(sub)
      .setIssuedAt(exp - 1200)
      .setExpirationTime(exp)
      .sign(secret);
  }

  it('grants access to GET /api/auth/me', async () => {
    const { app } = buildTestApp(db);
    const token = await loginAsAdmin(app);
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ admin: { email: ADMIN_EMAIL } });
    expect(res.text).not.toContain('passwordHash');
  });

  it('requires credentials', async () => {
    const { app } = buildTestApp(db);
    const res = await request(app).get('/api/auth/me');
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toContain('Bearer');
  });

  it('rejects expired, malformed and incorrectly signed tokens', async () => {
    const { app } = buildTestApp(db);
    await loginAsAdmin(app);
    const admin = await db.admin.findUniqueOrThrow({ where: { email: ADMIN_EMAIL } });

    const cases = [
      await tokenFor(admin.id, now() - 30),
      await tokenFor(
        admin.id,
        now() + 600,
        new TextEncoder().encode('kP3%vX8qM1zR6nW9bT2yF5hJ0cL4gD7sAeUiOo'),
      ),
      'not.a.jwt',
      'garbage',
    ];
    for (const token of cases) {
      const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
      expect(res.status, token).toBe(401);
    }
    const sanity = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${await tokenFor(admin.id)}`);
    expect(sanity.status).toBe(200);
  });

  it('revokes tokens of a deleted administrator', async () => {
    const { app } = buildTestApp(db);
    const token = await loginAsAdmin(app);
    await db.admin.deleteMany();
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  it('rejects a valid token for a different (unknown) administrator ID', async () => {
    const { app } = buildTestApp(db);
    await createAdmin(db);
    const res = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${await tokenFor('6a1f2b3c-4d5e-4f60-8a1b-2c3d4e5f6a7b')}`);
    expect(res.status).toBe(401);
  });
});

describe('secret redaction', () => {
  it('never logs or returns passwords, tokens or hashes during auth flows', async () => {
    const { app, logger } = buildTestApp(db);
    const token = await loginAsAdmin(app);
    await request(app)
      .post('/api/auth/login')
      .send({ email: ADMIN_EMAIL, password: 'wrong-password-xyz' });
    await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    await request(app).get('/api/auth/me').set('Authorization', 'Bearer forged.token.value');
    const stored = await db.admin.findUniqueOrThrow({ where: { email: ADMIN_EMAIL } });

    const logs = loggedText(logger);
    for (const secret of [
      ADMIN_PASSWORD,
      'wrong-password-xyz',
      token,
      stored.passwordHash,
      TEST_BOOTSTRAP_TOKEN,
      TEST_JWT_SECRET,
    ]) {
      expect(logs).not.toContain(secret);
    }
  });
});
