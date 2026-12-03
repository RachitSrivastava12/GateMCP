import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createAgent as createAgentService } from '../../src/agents/agentService.js';
import { startMcpFixture, type McpFixture, type McpFixtureOptions } from '../helpers/mcpFixture.js';
import { buildTestApp, loggedText, loginAsAdmin } from './testApp.js';
import { useTestDatabase } from './testDatabase.js';

const db = useTestDatabase();

const TOKEN_A = 'upstream-token-AAA-9fK2qLm';
const TOKEN_B = 'upstream-token-BBB-3xV8wPz';

let fixtures: McpFixture[] = [];
afterEach(async () => {
  await Promise.all(fixtures.map((f) => f.close()));
  fixtures = [];
});

async function fixture(options?: McpFixtureOptions) {
  const mcp = await startMcpFixture(options);
  fixtures.push(mcp);
  return mcp;
}

interface ServerBody {
  id: string;
  name: string;
  namespace: string;
  url: string;
  status: string;
  authType: string;
  authHeaderName: string | null;
  hasCredential: boolean;
}

/** An app whose development loopback exception covers the given fixtures. */
async function setup(allowed: McpFixture[] = [], overrides: Record<string, string> = {}) {
  const built = buildTestApp(db, {
    MCP_DEV_LOOPBACK_ORIGINS: allowed.map((f) => f.origin).join(','),
    ...overrides,
  });
  const token = await loginAsAdmin(built.app);
  const admin = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
  const create = async (body: object, expected = 201) => {
    const res = await admin(request(built.app).post('/api/mcp-servers')).send(body);
    expect(res.status, JSON.stringify(res.body)).toBe(expected);
    return res;
  };
  return { ...built, token, admin, create };
}

const serverOf = (res: request.Response) => (res.body as { server: ServerBody }).server;

describe('MCP server management', () => {
  it('requires an administrator session on every route', async () => {
    const { app, create } = await setup();
    const server = serverOf(
      await create({ name: 'Remote', namespace: 'remote', url: 'https://mcp.example.com/mcp' }),
    );
    const { apiKey } = await createAgentService(db, { name: 'bot' });

    const routes: [string, string][] = [
      ['get', '/api/mcp-servers'],
      ['post', '/api/mcp-servers'],
      ['get', `/api/mcp-servers/${server.id}`],
      ['patch', `/api/mcp-servers/${server.id}`],
      ['post', `/api/mcp-servers/${server.id}/disable`],
      ['post', `/api/mcp-servers/${server.id}/enable`],
      ['post', `/api/mcp-servers/${server.id}/test`],
      ['get', `/api/mcp-servers/${server.id}/tools`],
      ['delete', `/api/mcp-servers/${server.id}`],
    ];
    for (const [method, path] of routes) {
      const call = (request(app) as unknown as Record<string, (p: string) => request.Test>)[method];
      if (!call) throw new Error(method);
      expect((await call.call(request(app), path)).status, `${method} ${path}`).toBe(401);
      const withAgentKey = await call
        .call(request(app), path)
        .set('Authorization', `Bearer ${apiKey}`);
      expect(withAgentKey.status, `${method} ${path} (agent key)`).toBe(401);
    }
    expect(await db.mcpServer.count()).toBe(1);
  });

  it('creates, lists, gets, updates, disables, enables and deletes a server', async () => {
    const { app, admin, create } = await setup();
    const created = serverOf(
      await create({
        name: 'Remote CRM',
        namespace: 'remote_crm',
        description: 'Customer data',
        url: 'https://mcp.example.com/mcp',
      }),
    );
    expect(created).toMatchObject({
      name: 'Remote CRM',
      namespace: 'remote_crm',
      url: 'https://mcp.example.com/mcp',
      status: 'ACTIVE',
      authType: 'NONE',
      authHeaderName: null,
      hasCredential: false,
    });

    const list = await admin(request(app).get('/api/mcp-servers'));
    expect(list.headers['cache-control']).toBe('no-store');
    expect((list.body as { servers: ServerBody[] }).servers.map((s) => s.id)).toEqual([created.id]);

    const updated = serverOf(
      await admin(request(app).patch(`/api/mcp-servers/${created.id}`))
        .send({ name: 'CRM', description: null })
        .expect(200),
    );
    expect(updated).toMatchObject({ name: 'CRM', description: null, namespace: 'remote_crm' });

    await admin(request(app).post(`/api/mcp-servers/${created.id}/disable`)).expect(200);
    const disabled = await admin(request(app).get('/api/mcp-servers?status=DISABLED'));
    expect((disabled.body as { servers: unknown[] }).servers).toHaveLength(1);
    await admin(request(app).post(`/api/mcp-servers/${created.id}/enable`)).expect(200);
    expect(serverOf(await admin(request(app).get(`/api/mcp-servers/${created.id}`))).status).toBe(
      'ACTIVE',
    );

    await admin(request(app).delete(`/api/mcp-servers/${created.id}`)).expect(204);
    await admin(request(app).get(`/api/mcp-servers/${created.id}`)).expect(404);
    await admin(request(app).delete(`/api/mcp-servers/${created.id}`)).expect(404);
  });

  it('rejects duplicate names and namespaces, and invalid input', async () => {
    const { create, admin, app } = await setup();
    await create({ name: 'One', namespace: 'one', url: 'https://a.example.com/mcp' });
    expect(
      (await create({ name: 'One', namespace: 'two', url: 'https://a.example.com/' }, 409)).body,
    ).toMatchObject({ error: { code: 'SERVER_TAKEN' } });
    await create({ name: 'Two', namespace: 'one', url: 'https://a.example.com/' }, 409);
    for (const namespace of ['One', '1abc', 'a__b', 'a-b', 'x'.repeat(33)]) {
      await create({ name: `ns ${namespace}`, namespace, url: 'https://a.example.com/' }, 400);
    }
    await create(
      { name: 'Three', namespace: 'three', url: 'https://a.example.com/', extra: 1 },
      400,
    );
    await admin(request(app).patch('/api/mcp-servers/not-a-uuid')).send({ name: 'x' }).expect(400);
    await admin(request(app).patch('/api/mcp-servers/00000000-0000-4000-8000-000000000000'))
      .send({ name: 'x' })
      .expect(404);
  });

  it.each([
    'http://mcp.example.com/mcp',
    'https://user:pass@mcp.example.com/mcp',
    'https://127.0.0.1/mcp',
    'https://[::1]/mcp',
    'https://[::ffff:169.254.169.254]/mcp',
    'https://169.254.169.254/latest/meta-data/',
    'https://10.0.0.1/mcp',
    'https://localhost/mcp',
    'http://127.0.0.1:4100/mcp',
    'file:///etc/passwd',
    'gopher://mcp.example.com/',
  ])('refuses to register %s', async (url) => {
    const { create } = await setup();
    const res = await create({ name: 'Bad', namespace: 'bad', url }, 400);
    expect(res.body).toMatchObject({ error: { code: 'UNSAFE_URL' } });
    expect(res.text).not.toContain('pass@');
    expect(await db.mcpServer.count()).toBe(0);
  });

  it.each([
    'Host',
    'Content-Length',
    'Transfer-Encoding',
    'Authorization',
    'Cookie',
    'Mcp-Session-Id',
    'MCP-Protocol-Version',
    'Proxy-Authorization',
    'X-Forwarded-For',
    'Sec-Fetch-Site',
    'X Api Key',
    'X-Api-Key\r\nX-Injected',
    'X_Api_Key',
    '',
  ])('rejects the unsafe custom header name %j', async (headerName) => {
    const { create } = await setup();
    await create(
      {
        name: 'Hdr',
        namespace: 'hdr',
        url: 'https://mcp.example.com/mcp',
        auth: { type: 'CUSTOM_HEADER', headerName, value: 'abc' },
      },
      400,
    );
  });

  it.each(['line\r\nbreak', 'tab\tinside', 'nul\u0000', ' leading', 'trailing ', 'ünïcode', ''])(
    'rejects the unsafe credential value %j without echoing it',
    async (token) => {
      const { create } = await setup();
      const res = await create(
        {
          name: 'Cred',
          namespace: 'cred',
          url: 'https://mcp.example.com/mcp',
          auth: { type: 'BEARER', token },
        },
        400,
      );
      if (token.trim() !== '') expect(res.text).not.toContain(token);
    },
  );
});

describe('credential storage and redaction', () => {
  it('stores only ciphertext and never returns or logs the credential', async () => {
    const { app, admin, create, logger } = await setup();
    const res = await create({
      name: 'Secured',
      namespace: 'secured',
      url: 'https://mcp.example.com/mcp',
      auth: { type: 'CUSTOM_HEADER', headerName: 'X-Api-Key', value: TOKEN_A },
    });
    const server = serverOf(res);
    expect(server).toMatchObject({
      authType: 'CUSTOM_HEADER',
      authHeaderName: 'X-Api-Key',
      hasCredential: true,
    });

    const row = await db.mcpServer.findUniqueOrThrow({ where: { id: server.id } });
    expect(row.credentialCiphertext).not.toBeNull();
    expect(row.credentialIv).toHaveLength(12);
    expect(row.credentialAuthTag).toHaveLength(16);
    expect(row.credentialKeyId).toBe('v1');
    expect(Buffer.from(row.credentialCiphertext ?? []).toString('utf8')).not.toContain(TOKEN_A);

    const forbidden = [
      TOKEN_A,
      Buffer.from(row.credentialCiphertext ?? []).toString('base64'),
      Buffer.from(row.credentialCiphertext ?? []).toString('hex'),
      'credentialCiphertext',
      'credentialIv',
      'credentialAuthTag',
      'credentialKeyId',
    ];
    for (const r of [
      res,
      await admin(request(app).get('/api/mcp-servers')),
      await admin(request(app).get(`/api/mcp-servers/${server.id}`)),
      await admin(request(app).patch(`/api/mcp-servers/${server.id}`)).send({ name: 'Renamed' }),
      await admin(request(app).post(`/api/mcp-servers/${server.id}/disable`)),
    ]) {
      for (const value of forbidden) expect(r.text).not.toContain(value);
    }
    expect(loggedText(logger)).not.toContain(TOKEN_A);
  });

  it('uses a new IV each time a credential is set', async () => {
    const { app, admin, create } = await setup();
    const server = serverOf(
      await create({
        name: 'S',
        namespace: 's',
        url: 'https://mcp.example.com/mcp',
        auth: { type: 'BEARER', token: TOKEN_A },
      }),
    );
    const before = await db.mcpServer.findUniqueOrThrow({ where: { id: server.id } });
    await admin(request(app).patch(`/api/mcp-servers/${server.id}`))
      .send({ auth: { type: 'BEARER', token: TOKEN_A } })
      .expect(200);
    const after = await db.mcpServer.findUniqueOrThrow({ where: { id: server.id } });
    expect(
      Buffer.from(after.credentialIv ?? []).equals(Buffer.from(before.credentialIv ?? [])),
    ).toBe(false);
  });

  it('clears the credential when authentication is set to NONE', async () => {
    const { app, admin, create } = await setup();
    const server = serverOf(
      await create({
        name: 'S',
        namespace: 's',
        url: 'https://mcp.example.com/mcp',
        auth: { type: 'BEARER', token: TOKEN_A },
      }),
    );
    const res = await admin(request(app).patch(`/api/mcp-servers/${server.id}`))
      .send({ auth: { type: 'NONE' } })
      .expect(200);
    expect(serverOf(res)).toMatchObject({ authType: 'NONE', hasCredential: false });
    const row = await db.mcpServer.findUniqueOrThrow({ where: { id: server.id } });
    expect(row.credentialCiphertext).toBeNull();
    expect(row.credentialKeyId).toBeNull();
  });
});

describe('upstream connectivity through the API', () => {
  it('tests the connection and discovers tools from a real MCP server', async () => {
    const mcp = await fixture({
      requireHeader: { name: 'Authorization', value: `Bearer ${TOKEN_A}` },
    });
    const { app, admin, create, logger } = await setup([mcp]);
    const server = serverOf(
      await create({
        name: 'Fixture',
        namespace: 'fixture',
        url: mcp.url,
        auth: { type: 'BEARER', token: TOKEN_A },
      }),
    );

    const test = await admin(request(app).post(`/api/mcp-servers/${server.id}/test`)).expect(200);
    expect(test.body).toMatchObject({
      result: {
        ok: true,
        serverInfo: { name: 'fixture-mcp', version: '1.2.3' },
        toolCount: 3,
      },
    });

    const tools = await admin(request(app).get(`/api/mcp-servers/${server.id}/tools`)).expect(200);
    const body = tools.body as {
      tools: { name: string; inputSchema: object }[];
      latencyMs: number;
    };
    expect(body.tools.map((t) => t.name)).toEqual(['tool_000', 'tool_001', 'tool_002']);
    expect(body.tools[0]?.inputSchema).toMatchObject({ type: 'object', required: ['id'] });
    expect(tools.headers['cache-control']).toBe('no-store');

    for (const r of [test, tools]) expect(r.text).not.toContain(TOKEN_A);
    expect(loggedText(logger)).not.toContain(TOKEN_A);
    expect(mcp.activeSessions()).toBe(0);
    await mcp.waitForNoSockets();
  });

  it('reports upstream failures with safe codes', async () => {
    const mcp = await fixture({ requireHeader: { name: 'X-Api-Key', value: 'expected' } });
    const { app, admin, create, logger } = await setup([mcp]);
    const server = serverOf(
      await create({
        name: 'Fixture',
        namespace: 'fixture',
        url: mcp.url,
        auth: { type: 'CUSTOM_HEADER', headerName: 'X-Api-Key', value: TOKEN_B },
      }),
    );
    const test = await admin(request(app).post(`/api/mcp-servers/${server.id}/test`)).expect(200);
    expect(test.body).toMatchObject({
      result: { ok: false, error: { code: 'UPSTREAM_AUTH_REJECTED', upstreamStatus: 401 } },
    });
    const tools = await admin(request(app).get(`/api/mcp-servers/${server.id}/tools`)).expect(502);
    expect(tools.body).toMatchObject({ error: { code: 'UPSTREAM_AUTH_REJECTED' } });
    for (const r of [test, tools]) expect(r.text).not.toContain(TOKEN_B);
    const logs = loggedText(logger);
    expect(logs).toContain('AUTH_REJECTED');
    expect(logs).not.toContain(TOKEN_B);
    expect(logs).not.toContain('X-Api-Key');
  });

  it('does not contact a disabled server', async () => {
    const mcp = await fixture();
    const { app, admin, create } = await setup([mcp]);
    const server = serverOf(await create({ name: 'F', namespace: 'f', url: mcp.url }));
    await admin(request(app).post(`/api/mcp-servers/${server.id}/disable`)).expect(200);

    const test = await admin(request(app).post(`/api/mcp-servers/${server.id}/test`)).expect(409);
    expect(test.body).toMatchObject({ error: { code: 'SERVER_DISABLED' } });
    await admin(request(app).get(`/api/mcp-servers/${server.id}/tools`)).expect(409);
    expect(mcp.requests).toHaveLength(0);

    await admin(request(app).post(`/api/mcp-servers/${server.id}/enable`)).expect(200);
    await admin(request(app).get(`/api/mcp-servers/${server.id}/tools`)).expect(200);
  });

  it('re-applies the SSRF policy at connection time, not just at registration', async () => {
    const mcp = await fixture();
    // Registered while the development exception was configured...
    const first = await setup([mcp]);
    const server = serverOf(await first.create({ name: 'F', namespace: 'f', url: mcp.url }));
    // ...then used by an instance without it.
    const strict = buildTestApp(db);
    const token = await (async () => {
      const res = await request(strict.app)
        .post('/api/auth/login')
        .send({ email: 'owner@example.test', password: 'a-long-and-unique-passphrase-42' })
        .expect(200);
      return (res.body as { token: string }).token;
    })();
    const res = await request(strict.app)
      .post(`/api/mcp-servers/${server.id}/test`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(res.body).toMatchObject({
      result: { ok: false, error: { code: 'UPSTREAM_INVALID_URL' } },
    });
    expect(mcp.requests).toHaveLength(0);
  });

  it('isolates credentials between servers', async () => {
    const mcpA = await fixture({
      requireHeader: { name: 'Authorization', value: `Bearer ${TOKEN_A}` },
    });
    const mcpB = await fixture({
      requireHeader: { name: 'Authorization', value: `Bearer ${TOKEN_B}` },
    });
    const { app, admin, create } = await setup([mcpA, mcpB]);
    const a = serverOf(
      await create({
        name: 'A',
        namespace: 'a',
        url: mcpA.url,
        auth: { type: 'BEARER', token: TOKEN_A },
      }),
    );
    const b = serverOf(
      await create({
        name: 'B',
        namespace: 'b',
        url: mcpB.url,
        auth: { type: 'BEARER', token: TOKEN_B },
      }),
    );
    await admin(request(app).get(`/api/mcp-servers/${a.id}/tools`)).expect(200);
    await admin(request(app).get(`/api/mcp-servers/${b.id}/tools`)).expect(200);
    const authHeaders = (m: McpFixture) => new Set(m.requests.map((r) => r.headers.authorization));
    expect(authHeaders(mcpA)).toEqual(new Set([`Bearer ${TOKEN_A}`]));
    expect(authHeaders(mcpB)).toEqual(new Set([`Bearer ${TOKEN_B}`]));

    // Copying A's encrypted credential onto B (e.g. by a database edit) does
    // not let B use it: the ciphertext is bound to A's id.
    const rowA = await db.mcpServer.findUniqueOrThrow({ where: { id: a.id } });
    await db.mcpServer.update({
      where: { id: b.id },
      data: {
        credentialCiphertext: rowA.credentialCiphertext,
        credentialIv: rowA.credentialIv,
        credentialAuthTag: rowA.credentialAuthTag,
      },
    });
    const before = mcpB.requests.length;
    const res = await admin(request(app).post(`/api/mcp-servers/${b.id}/test`)).expect(200);
    expect(res.body).toMatchObject({
      result: { ok: false, error: { code: 'UPSTREAM_CREDENTIAL_UNAVAILABLE' } },
    });
    expect(mcpB.requests).toHaveLength(before);
  });

  it('detects tampered ciphertext and a wrong encryption key', async () => {
    const mcp = await fixture({
      requireHeader: { name: 'Authorization', value: `Bearer ${TOKEN_A}` },
    });
    const { app, admin, create } = await setup([mcp]);
    const server = serverOf(
      await create({
        name: 'F',
        namespace: 'f',
        url: mcp.url,
        auth: { type: 'BEARER', token: TOKEN_A },
      }),
    );

    // Another instance configured with a different key cannot decrypt it.
    const otherKey = buildTestApp(db, {
      MCP_DEV_LOOPBACK_ORIGINS: mcp.origin,
      CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    });
    const login = await request(otherKey.app)
      .post('/api/auth/login')
      .send({ email: 'owner@example.test', password: 'a-long-and-unique-passphrase-42' })
      .expect(200);
    const wrongKey = await request(otherKey.app)
      .post(`/api/mcp-servers/${server.id}/test`)
      .set('Authorization', `Bearer ${(login.body as { token: string }).token}`)
      .expect(200);
    expect(wrongKey.body).toMatchObject({
      result: { ok: false, error: { code: 'UPSTREAM_CREDENTIAL_UNAVAILABLE' } },
    });

    const row = await db.mcpServer.findUniqueOrThrow({ where: { id: server.id } });
    const tampered = Buffer.from(row.credentialCiphertext ?? []);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    await db.mcpServer.update({
      where: { id: server.id },
      data: { credentialCiphertext: tampered },
    });
    const res = await admin(request(app).get(`/api/mcp-servers/${server.id}/tools`)).expect(409);
    expect(res.body).toMatchObject({ error: { code: 'UPSTREAM_CREDENTIAL_UNAVAILABLE' } });
    expect(mcp.requests).toHaveLength(0);
  });

  it('never forwards an existing credential to a different origin', async () => {
    const mcpA = await fixture({
      requireHeader: { name: 'Authorization', value: `Bearer ${TOKEN_A}` },
    });
    const mcpB = await fixture();
    const { app, admin, create } = await setup([mcpA, mcpB]);
    const server = serverOf(
      await create({
        name: 'F',
        namespace: 'f',
        url: mcpA.url,
        auth: { type: 'BEARER', token: TOKEN_A },
      }),
    );

    // Same origin, different path: the credential is kept.
    const samePath = `${mcpA.origin}/mcp?tenant=1`;
    const moved = await admin(request(app).patch(`/api/mcp-servers/${server.id}`))
      .send({ url: samePath })
      .expect(200);
    expect(serverOf(moved)).toMatchObject({ url: samePath, hasCredential: true });

    // Different origin without re-entering auth: refused, nothing changes.
    const refused = await admin(request(app).patch(`/api/mcp-servers/${server.id}`))
      .send({ url: mcpB.url, name: 'Moved' })
      .expect(409);
    expect(refused.body).toMatchObject({ error: { code: 'CREDENTIAL_REENTRY_REQUIRED' } });
    const unchanged = await db.mcpServer.findUniqueOrThrow({ where: { id: server.id } });
    expect(unchanged).toMatchObject({ url: samePath, name: 'F' });

    // A direct database edit of the URL cannot reuse the credential either.
    await db.mcpServer.update({ where: { id: server.id }, data: { url: mcpB.url } });
    const res = await admin(request(app).post(`/api/mcp-servers/${server.id}/test`)).expect(200);
    expect(res.body).toMatchObject({
      result: { ok: false, error: { code: 'UPSTREAM_CREDENTIAL_UNAVAILABLE' } },
    });
    expect(mcpB.requests).toHaveLength(0);

    // Moving with new authentication works and sends only the new credential.
    await db.mcpServer.update({ where: { id: server.id }, data: { url: mcpA.url } });
    await admin(request(app).patch(`/api/mcp-servers/${server.id}`))
      .send({
        url: mcpB.url,
        auth: { type: 'CUSTOM_HEADER', headerName: 'X-Api-Key', value: TOKEN_B },
      })
      .expect(200);
    await admin(request(app).get(`/api/mcp-servers/${server.id}/tools`)).expect(200);
    expect(mcpB.requests.length).toBeGreaterThan(0);
    for (const r of mcpB.requests) {
      expect(r.headers.authorization).toBeUndefined();
      expect(r.headers['x-api-key']).toBe(TOKEN_B);
    }

    // Moving a server without credentials to another origin is fine.
    const open = serverOf(await create({ name: 'Open', namespace: 'open', url: mcpA.url }));
    await admin(request(app).patch(`/api/mcp-servers/${open.id}`))
      .send({ url: mcpB.url })
      .expect(200);
  });
});
