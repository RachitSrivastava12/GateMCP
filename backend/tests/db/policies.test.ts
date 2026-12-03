import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createAgent as createAgentService } from '../../src/agents/agentService.js';
import { createDatabase } from '../../src/db/client.js';
import { authorizeToolCall, type AuthorizationRequest } from '../../src/policy/authorize.js';
import { createTestLogger } from '../helpers/testLogger.js';
import { createAgent, createServer } from './factories.js';
import { buildTestApp, loggedText, loginAsAdmin } from './testApp.js';
import { useTestDatabase } from './testDatabase.js';

const db = useTestDatabase();

interface PolicyBody {
  id: string;
  agentId: string;
  serverId: string;
  toolName: string;
  action: string;
}

async function setup() {
  const built = buildTestApp(db);
  const token = await loginAsAdmin(built.app);
  const admin = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
  return { ...built, admin };
}

async function fixtures() {
  const [agentA, agentB] = await Promise.all([createAgent(db), createAgent(db)]);
  const [serverX, serverY] = await Promise.all([createServer(db), createServer(db)]);
  return { agentA, agentB, serverX, serverY };
}

function policy(
  agentId: string,
  serverId: string,
  toolName: string,
  action: 'ALLOW' | 'DENY' | 'REQUIRE_APPROVAL',
) {
  return db.toolPolicy.create({ data: { agentId, serverId, toolName, action } });
}

const logger = createTestLogger();
const evaluate = (req: AuthorizationRequest) => authorizeToolCall(db, logger, req);

describe('policy engine (authorizeToolCall)', () => {
  it('applies explicit ALLOW, DENY and REQUIRE_APPROVAL', async () => {
    const { agentA, serverX } = await fixtures();
    const allow = await policy(agentA.id, serverX.id, 'get_customer', 'ALLOW');
    await policy(agentA.id, serverX.id, 'delete_customer', 'DENY');
    await policy(agentA.id, serverX.id, 'update_customer', 'REQUIRE_APPROVAL');
    const call = (toolName: string) =>
      evaluate({ agentId: agentA.id, serverId: serverX.id, toolName });

    expect(await call('get_customer')).toEqual({
      action: 'ALLOW',
      code: 'ALLOWED_BY_POLICY',
      reason: 'A policy allows this tool',
      policyId: allow.id,
      matchedToolName: 'get_customer',
      agentName: agentA.name,
      serverName: serverX.name,
    });
    expect(await call('delete_customer')).toMatchObject({
      action: 'DENY',
      code: 'DENIED_BY_POLICY',
    });
    expect(await call('update_customer')).toMatchObject({
      action: 'REQUIRE_APPROVAL',
      code: 'APPROVAL_REQUIRED_BY_POLICY',
    });
  });

  it('denies by default', async () => {
    const { agentA, serverX } = await fixtures();
    expect(
      await evaluate({ agentId: agentA.id, serverId: serverX.id, toolName: 'get_customer' }),
    ).toMatchObject({
      action: 'DENY',
      code: 'NO_MATCHING_POLICY',
      policyId: null,
    });
    await policy(agentA.id, serverX.id, 'other_tool', 'ALLOW');
    expect(
      (await evaluate({ agentId: agentA.id, serverId: serverX.id, toolName: 'get_customer' })).code,
    ).toBe('NO_MATCHING_POLICY');
  });

  it('resolves conflicting wildcard and exact policies by restrictiveness', async () => {
    const { agentA, agentB, serverX, serverY } = await fixtures();
    // Wildcard ALLOW, exact DENY -> DENY.
    await policy(agentA.id, serverX.id, '*', 'ALLOW');
    await policy(agentA.id, serverX.id, 'delete_customer', 'DENY');
    await policy(agentA.id, serverX.id, 'export_customers', 'REQUIRE_APPROVAL');
    // Wildcard DENY, exact ALLOW -> DENY.
    await policy(agentB.id, serverX.id, '*', 'DENY');
    await policy(agentB.id, serverX.id, 'get_customer', 'ALLOW');
    // Wildcard REQUIRE_APPROVAL, exact ALLOW -> REQUIRE_APPROVAL.
    await policy(agentA.id, serverY.id, '*', 'REQUIRE_APPROVAL');
    await policy(agentA.id, serverY.id, 'get_customer', 'ALLOW');

    const decide = async (agentId: string, serverId: string, toolName: string) =>
      (await evaluate({ agentId, serverId, toolName })).action;
    expect(await decide(agentA.id, serverX.id, 'get_customer')).toBe('ALLOW');
    expect(await decide(agentA.id, serverX.id, 'delete_customer')).toBe('DENY');
    expect(await decide(agentA.id, serverX.id, 'export_customers')).toBe('REQUIRE_APPROVAL');
    expect(await decide(agentB.id, serverX.id, 'get_customer')).toBe('DENY');
    expect(await decide(agentA.id, serverY.id, 'get_customer')).toBe('REQUIRE_APPROVAL');
  });

  it('never authorizes disabled or deleted agents', async () => {
    const { agentA, serverX } = await fixtures();
    await policy(agentA.id, serverX.id, '*', 'ALLOW');
    const req = { agentId: agentA.id, serverId: serverX.id, toolName: 'get_customer' };
    expect((await evaluate(req)).action).toBe('ALLOW');

    await db.agent.update({ where: { id: agentA.id }, data: { status: 'DISABLED' } });
    expect(await evaluate(req)).toMatchObject({ action: 'DENY', code: 'AGENT_DISABLED' });

    await db.agent.delete({ where: { id: agentA.id } });
    expect(await evaluate(req)).toMatchObject({ action: 'DENY', code: 'AGENT_NOT_FOUND' });
    expect(await evaluate({ ...req, agentId: randomUUID() })).toMatchObject({
      code: 'AGENT_NOT_FOUND',
    });
  });

  it('never authorizes disabled or deleted servers', async () => {
    const { agentA, serverX } = await fixtures();
    await policy(agentA.id, serverX.id, 'get_customer', 'ALLOW');
    const req = { agentId: agentA.id, serverId: serverX.id, toolName: 'get_customer' };

    await db.mcpServer.update({ where: { id: serverX.id }, data: { status: 'DISABLED' } });
    expect(await evaluate(req)).toMatchObject({ action: 'DENY', code: 'SERVER_DISABLED' });

    await db.mcpServer.delete({ where: { id: serverX.id } });
    expect(await evaluate(req)).toMatchObject({ action: 'DENY', code: 'SERVER_NOT_FOUND' });
    expect(await db.toolPolicy.count()).toBe(0); // cascaded
  });

  it('isolates agents and servers from each other', async () => {
    const { agentA, agentB, serverX, serverY } = await fixtures();
    await policy(agentA.id, serverX.id, 'get_customer', 'ALLOW');
    await policy(agentB.id, serverY.id, '*', 'ALLOW');

    const decide = async (agentId: string, serverId: string) =>
      (await evaluate({ agentId, serverId, toolName: 'get_customer' })).code;
    expect(await decide(agentA.id, serverX.id)).toBe('ALLOWED_BY_POLICY');
    expect(await decide(agentB.id, serverX.id)).toBe('NO_MATCHING_POLICY');
    expect(await decide(agentA.id, serverY.id)).toBe('NO_MATCHING_POLICY');
    expect(await decide(agentB.id, serverY.id)).toBe('ALLOWED_BY_POLICY');
  });

  it('applies policy changes to the very next evaluation (no caching)', async () => {
    const { agentA, serverX } = await fixtures();
    const req = { agentId: agentA.id, serverId: serverX.id, toolName: 'get_customer' };
    const p = await policy(agentA.id, serverX.id, 'get_customer', 'ALLOW');
    expect((await evaluate(req)).action).toBe('ALLOW');
    await db.toolPolicy.update({ where: { id: p.id }, data: { action: 'REQUIRE_APPROVAL' } });
    expect((await evaluate(req)).action).toBe('REQUIRE_APPROVAL');
    await db.toolPolicy.update({ where: { id: p.id }, data: { action: 'DENY' } });
    expect((await evaluate(req)).action).toBe('DENY');
    await db.toolPolicy.delete({ where: { id: p.id } });
    expect((await evaluate(req)).code).toBe('NO_MATCHING_POLICY');
  });

  it('matches exact, case-sensitive upstream tool names only', async () => {
    const { agentA, serverX } = await fixtures();
    await policy(agentA.id, serverX.id, 'get_customer', 'ALLOW');
    for (const toolName of [
      'Get_Customer',
      'get_customers',
      `${serverX.namespace}__get_customer`,
    ]) {
      expect((await evaluate({ agentId: agentA.id, serverId: serverX.id, toolName })).code).toBe(
        'NO_MATCHING_POLICY',
      );
    }
  });

  it.each([
    ['agent id', { agentId: 'not-a-uuid' }],
    ['server id', { serverId: "x' OR 1=1 --" }],
    ['wildcard tool name', { toolName: '*' }],
    ['empty tool name', { toolName: '' }],
    ['tool name with spaces', { toolName: 'get customer' }],
    ['overlong tool name', { toolName: 'a'.repeat(129) }],
  ])('denies an invalid request (%s) without querying', async (_label, change) => {
    const { agentA, serverX } = await fixtures();
    await policy(agentA.id, serverX.id, '*', 'ALLOW');
    const result = await evaluate({
      agentId: agentA.id,
      serverId: serverX.id,
      toolName: 'get_customer',
      ...change,
    });
    expect(result).toMatchObject({ action: 'DENY', code: 'INVALID_REQUEST' });
  });

  it('denies when the database is unavailable', async () => {
    const broken = createDatabase('postgresql://gatemcp@127.0.0.1:1/unreachable_test');
    const brokenLogger = createTestLogger();
    try {
      const result = await authorizeToolCall(broken, brokenLogger, {
        agentId: randomUUID(),
        serverId: randomUUID(),
        toolName: 'get_customer',
      });
      expect(result).toMatchObject({
        action: 'DENY',
        code: 'EVALUATION_FAILED',
        policyId: null,
      });
      expect(brokenLogger.error).toHaveBeenCalledOnce();
    } finally {
      await broken.$disconnect();
    }
  });

  it('denies when a query fails mid-evaluation', async () => {
    const { agentA, serverX } = await fixtures();
    await policy(agentA.id, serverX.id, '*', 'ALLOW');
    const failing = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === '$transaction') return () => Promise.reject(new Error('connection reset'));
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
    const result = await authorizeToolCall(failing, createTestLogger(), {
      agentId: agentA.id,
      serverId: serverX.id,
      toolName: 'get_customer',
    });
    expect(result).toMatchObject({ action: 'DENY', code: 'EVALUATION_FAILED' });
  });
});

describe('policy engine: review regressions', () => {
  type Tx = Parameters<Parameters<typeof db.$transaction>[0]>[0];
  type TxFn = (tx: Tx) => Promise<unknown>;

  /** A db whose interactive transactions pass a modified client to the callback. */
  function withTx(wrap: (tx: Tx) => Tx | Promise<Tx>) {
    return new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== '$transaction') return Reflect.get(target, prop, receiver) as unknown;
        return (fn: TxFn, options: Parameters<typeof db.$transaction>[1]) =>
          target.$transaction(async (tx) => fn(await wrap(tx)), options);
      },
    });
  }

  it('reads agent, server and policies in one REPEATABLE READ transaction', async () => {
    const { agentA, serverX } = await fixtures();
    await policy(agentA.id, serverX.id, 'get_customer', 'ALLOW');
    let isolation: string | undefined;
    const observed = withTx(async (tx) => {
      const [row] = await tx.$queryRaw<{ level: string }[]>`
        SELECT current_setting('transaction_isolation') AS level`;
      isolation = row?.level;
      return tx;
    });
    const result = await authorizeToolCall(observed, createTestLogger(), {
      agentId: agentA.id,
      serverId: serverX.id,
      toolName: 'get_customer',
    });
    expect(result.action).toBe('ALLOW');
    expect(isolation).toBe('repeatable read');
  });

  it.each(['agent', 'mcpServer', 'toolPolicy'] as const)(
    'denies when the %s query fails inside the transaction',
    async (model) => {
      const { agentA, serverX } = await fixtures();
      await policy(agentA.id, serverX.id, '*', 'ALLOW');
      const failing = withTx(
        (tx) =>
          new Proxy(tx, {
            get(target, prop, receiver) {
              if (prop !== model) return Reflect.get(target, prop, receiver) as unknown;
              const fail = () => Promise.reject(new Error(`${model} query failed`));
              return { findUnique: fail, findMany: fail };
            },
          }),
      );
      const result = await authorizeToolCall(failing, createTestLogger(), {
        agentId: agentA.id,
        serverId: serverX.id,
        toolName: 'get_customer',
      });
      expect(result).toMatchObject({ action: 'DENY', code: 'EVALUATION_FAILED', policyId: null });
    },
  );

  it('denies when a query hangs past the transaction timeout', async () => {
    const { agentA, serverX } = await fixtures();
    await policy(agentA.id, serverX.id, '*', 'ALLOW');
    const hanging = withTx(
      (tx) =>
        new Proxy(tx, {
          get(target, prop, receiver) {
            if (prop !== 'toolPolicy') return Reflect.get(target, prop, receiver) as unknown;
            return { findMany: () => new Promise(() => undefined) };
          },
        }),
    );
    const started = Date.now();
    const result = await authorizeToolCall(hanging, createTestLogger(), {
      agentId: agentA.id,
      serverId: serverX.id,
      toolName: 'get_customer',
    });
    expect(result).toMatchObject({ action: 'DENY', code: 'EVALUATION_FAILED' });
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 20_000);

  it('still denies when logging the failure throws', async () => {
    const throwingLogger = createTestLogger();
    throwingLogger.error.mockImplementation(() => {
      throw new Error('log sink unavailable');
    });
    const failing = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === '$transaction') return () => Promise.reject(new Error('connection reset'));
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
    const result = await authorizeToolCall(failing, throwingLogger, {
      agentId: randomUUID(),
      serverId: randomUUID(),
      toolName: 'get_customer',
    });
    expect(result).toMatchObject({ action: 'DENY', code: 'EVALUATION_FAILED' });
    expect(throwingLogger.error).toHaveBeenCalledOnce();
  });
});

describe('policy management API', () => {
  it('rejects unauthenticated requests and agent keys on every route', async () => {
    const { app } = await setup();
    const { agentA, serverX } = await fixtures();
    const p = await policy(agentA.id, serverX.id, 'get_customer', 'ALLOW');
    const { apiKey } = await createAgentService(db, { name: 'self-promoter' });
    const body = { agentId: agentA.id, serverId: serverX.id, toolName: '*', action: 'ALLOW' };

    const calls: [string, () => request.Test][] = [
      ['list', () => request(app).get('/api/policies')],
      ['create', () => request(app).post('/api/policies').send(body)],
      ['get', () => request(app).get(`/api/policies/${p.id}`)],
      ['update', () => request(app).patch(`/api/policies/${p.id}`).send({ action: 'DENY' })],
      ['delete', () => request(app).delete(`/api/policies/${p.id}`)],
      ['evaluate', () => request(app).post('/api/policies/evaluate').send(body)],
    ];
    for (const [label, call] of calls) {
      expect((await call()).status, label).toBe(401);
      expect(
        (await call().set('Authorization', `Bearer ${apiKey}`)).status,
        `${label} (agent)`,
      ).toBe(401);
    }
    // Nothing changed.
    expect(await db.toolPolicy.findMany()).toEqual([
      expect.objectContaining({ id: p.id, action: 'ALLOW' }),
    ]);
  });

  it('creates, lists, gets, updates and deletes policies', async () => {
    const { app, admin } = await setup();
    const { agentA, agentB, serverX } = await fixtures();

    const created = await admin(request(app).post('/api/policies'))
      .send({ agentId: agentA.id, serverId: serverX.id, toolName: 'get_customer', action: 'ALLOW' })
      .expect(201);
    const p = (created.body as { policy: PolicyBody }).policy;
    expect(created.body).toMatchObject({
      policy: {
        agentId: agentA.id,
        serverId: serverX.id,
        toolName: 'get_customer',
        action: 'ALLOW',
        agent: { name: agentA.name, status: 'ACTIVE' },
        server: { name: serverX.name, namespace: serverX.namespace, status: 'ACTIVE' },
      },
    });
    await admin(request(app).post('/api/policies'))
      .send({ agentId: agentB.id, serverId: serverX.id, toolName: '*', action: 'DENY' })
      .expect(201);

    const all = await admin(request(app).get('/api/policies')).expect(200);
    expect(all.headers['cache-control']).toBe('no-store');
    expect((all.body as { policies: unknown[] }).policies).toHaveLength(2);
    const filtered = await admin(
      request(app).get(`/api/policies?agentId=${agentA.id}&action=ALLOW`),
    );
    expect((filtered.body as { policies: PolicyBody[] }).policies.map((x) => x.id)).toEqual([p.id]);

    await admin(request(app).get(`/api/policies/${p.id}`)).expect(200);
    const updated = await admin(request(app).patch(`/api/policies/${p.id}`))
      .send({ action: 'REQUIRE_APPROVAL' })
      .expect(200);
    expect((updated.body as { policy: PolicyBody }).policy.action).toBe('REQUIRE_APPROVAL');

    const decision = await admin(request(app).post('/api/policies/evaluate'))
      .send({ agentId: agentA.id, serverId: serverX.id, toolName: 'get_customer' })
      .expect(200);
    expect(decision.body).toMatchObject({
      decision: { action: 'REQUIRE_APPROVAL', code: 'APPROVAL_REQUIRED_BY_POLICY', policyId: p.id },
    });

    await admin(request(app).delete(`/api/policies/${p.id}`)).expect(204);
    await admin(request(app).get(`/api/policies/${p.id}`)).expect(404);
    await admin(request(app).delete(`/api/policies/${p.id}`)).expect(404);
    await admin(request(app).patch(`/api/policies/${p.id}`))
      .send({ action: 'DENY' })
      .expect(404);
  });

  it('refuses duplicate policies instead of overwriting them', async () => {
    const { app, admin } = await setup();
    const { agentA, serverX } = await fixtures();
    const body = {
      agentId: agentA.id,
      serverId: serverX.id,
      toolName: 'get_customer',
      action: 'ALLOW',
    };
    await admin(request(app).post('/api/policies')).send(body).expect(201);
    const dup = await admin(request(app).post('/api/policies'))
      .send({ ...body, action: 'DENY' })
      .expect(409);
    expect(dup.body).toMatchObject({ error: { code: 'POLICY_EXISTS' } });
    await admin(request(app).post('/api/policies'))
      .send({ ...body, toolName: '*' })
      .expect(201);
    await admin(request(app).post('/api/policies'))
      .send({ ...body, toolName: '*' })
      .expect(409);
    expect(await db.toolPolicy.count()).toBe(2);
    expect(
      (await db.toolPolicy.findFirstOrThrow({ where: { toolName: 'get_customer' } })).action,
    ).toBe('ALLOW');
  });

  it('validates input and references', async () => {
    const { app, admin } = await setup();
    const { agentA, serverX } = await fixtures();
    const base = {
      agentId: agentA.id,
      serverId: serverX.id,
      toolName: 'get_customer',
      action: 'ALLOW',
    };
    const post = (body: object) => admin(request(app).post('/api/policies')).send(body);

    for (const toolName of [
      '',
      ' ',
      'get customer',
      'get_customer\n',
      '**',
      'get_*',
      'a'.repeat(129),
      'tööl',
      42,
    ]) {
      expect((await post({ ...base, toolName })).status, JSON.stringify(toolName)).toBe(400);
    }
    for (const action of ['allow', 'PERMIT', '', null]) {
      expect((await post({ ...base, action })).status).toBe(400);
    }
    expect((await post({ ...base, agentId: 'nope' })).status).toBe(400);
    expect((await post({ ...base, extra: true })).status).toBe(400);
    expect((await post({ ...base, agentId: randomUUID() })).body).toMatchObject({
      error: { code: 'AGENT_NOT_FOUND' },
    });
    expect((await post({ ...base, serverId: randomUUID() })).body).toMatchObject({
      error: { code: 'SERVER_NOT_FOUND' },
    });

    const created = await post(base).expect(201);
    const id = (created.body as { policy: PolicyBody }).policy.id;
    // Identity fields cannot be changed; only the action.
    for (const change of [
      { toolName: 'other' },
      { agentId: randomUUID() },
      {},
      { action: 'NOPE' },
    ]) {
      await admin(request(app).patch(`/api/policies/${id}`))
        .send(change)
        .expect(400);
    }
    await admin(request(app).get('/api/policies/not-a-uuid')).expect(400);
    await admin(request(app).get('/api/policies?toolName=bad%20name')).expect(400);
    expect(await db.toolPolicy.count()).toBe(1);
  });

  it('never exposes credentials or ciphertext in policy responses or logs', async () => {
    const { app, admin, logger: appLogger } = await setup();
    const secret = 'upstream-secret-Pq7xLm2';
    const created = await admin(request(app).post('/api/mcp-servers'))
      .send({
        name: 'Secured',
        namespace: 'secured',
        url: 'https://mcp.example.com/mcp',
        auth: { type: 'BEARER', token: secret },
      })
      .expect(201);
    const serverId = (created.body as { server: { id: string } }).server.id;
    const agent = await createAgent(db);
    const row = await db.mcpServer.findUniqueOrThrow({ where: { id: serverId } });
    const ciphertext = Buffer.from(row.credentialCiphertext ?? []);

    const responses = [
      await admin(request(app).post('/api/policies')).send({
        agentId: agent.id,
        serverId,
        toolName: '*',
        action: 'ALLOW',
      }),
      await admin(request(app).get('/api/policies')),
      await admin(request(app).post('/api/policies/evaluate')).send({
        agentId: agent.id,
        serverId,
        toolName: 'get_customer',
      }),
    ];
    for (const res of responses) {
      expect(res.status).toBeLessThan(300);
      for (const forbidden of [
        secret,
        ciphertext.toString('base64'),
        ciphertext.toString('hex'),
        'credential',
        'apiKeyHash',
        agent.apiKeyHash,
      ]) {
        expect(res.text).not.toContain(forbidden);
      }
    }
    expect(loggedText(appLogger)).not.toContain(secret);
  });
});
