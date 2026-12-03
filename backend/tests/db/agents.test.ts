import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { hashApiKey } from '../../src/security/apiKeys.js';
import { createServer } from './factories.js';
import { buildTestApp, loggedText, loginAsAdmin } from './testApp.js';
import { useTestDatabase } from './testDatabase.js';

const db = useTestDatabase();

type App = ReturnType<typeof buildTestApp>['app'];
interface AgentBody {
  agent: {
    id: string;
    name: string;
    status: string;
    apiKeyPrefix: string;
    description: string | null;
  };
  apiKey: string;
}

async function setup() {
  const { app, logger } = buildTestApp(db);
  const token = await loginAsAdmin(app);
  const admin = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
  return { app, logger, token, admin };
}

async function createAgentVia(app: App, token: string, name = 'support-bot') {
  const res = await request(app)
    .post('/api/agents')
    .set('Authorization', `Bearer ${token}`)
    .send({ name, description: 'Handles tickets' })
    .expect(201);
  return res.body as AgentBody;
}

const whoami = (app: App, key: string) =>
  request(app).get('/api/agent/me').set('Authorization', `Bearer ${key}`);

describe('agent management', () => {
  it('creates an agent and returns its key exactly once', async () => {
    const { app, token, admin } = await setup();
    const created = await createAgentVia(app, token);

    expect(created.apiKey).toMatch(/^gmcp_[A-Za-z0-9_-]{43}$/);
    expect(created.agent).toMatchObject({
      name: 'support-bot',
      status: 'ACTIVE',
      description: 'Handles tickets',
    });
    expect(created.apiKey.startsWith(created.agent.apiKeyPrefix)).toBe(true);
    expect(created.agent).not.toHaveProperty('apiKeyHash');

    const stored = await db.agent.findUniqueOrThrow({ where: { id: created.agent.id } });
    expect(stored.apiKeyHash).toBe(hashApiKey(created.apiKey));

    // Later reads never include the key or its hash.
    for (const res of [
      await admin(request(app).get('/api/agents')),
      await admin(request(app).get(`/api/agents/${created.agent.id}`)),
    ]) {
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.text).not.toContain(created.apiKey);
      expect(res.text).not.toContain(stored.apiKeyHash);
      expect(res.text).not.toContain('apiKeyHash');
    }
  });

  it('lists agents with an optional status filter', async () => {
    const { app, token, admin } = await setup();
    const a = await createAgentVia(app, token, 'alpha');
    await createAgentVia(app, token, 'beta');
    await admin(request(app).post(`/api/agents/${a.agent.id}/disable`)).expect(200);

    const all = await admin(request(app).get('/api/agents'));
    expect((all.body as { agents: unknown[] }).agents).toHaveLength(2);
    const disabled = await admin(request(app).get('/api/agents?status=DISABLED'));
    expect((disabled.body as { agents: { name: string }[] }).agents.map((x) => x.name)).toEqual([
      'alpha',
    ]);
    expect((await admin(request(app).get('/api/agents?status=deleted'))).status).toBe(400);
    expect((await admin(request(app).get('/api/agents?unknown=1'))).status).toBe(400);
  });

  it('updates name and description', async () => {
    const { app, token, admin } = await setup();
    const { agent } = await createAgentVia(app, token);
    const res = await admin(request(app).patch(`/api/agents/${agent.id}`)).send({
      name: 'renamed',
      description: null,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ agent: { name: 'renamed', description: null } });

    expect((await admin(request(app).patch(`/api/agents/${agent.id}`)).send({})).status).toBe(400);
    expect(
      (await admin(request(app).patch(`/api/agents/${agent.id}`)).send({ status: 'ACTIVE' }))
        .status,
    ).toBe(400);
    expect(
      (
        await admin(request(app).patch(`/api/agents/${agent.id}`)).send({
          apiKeyHash: 'f'.repeat(64),
        })
      ).status,
    ).toBe(400);
  });

  it('rejects duplicate names and invalid input', async () => {
    const { app, token, admin } = await setup();
    await createAgentVia(app, token, 'dup');
    const dup = await admin(request(app).post('/api/agents')).send({ name: 'dup' });
    expect(dup.status).toBe(409);
    expect((dup.body as { error: { code: string } }).error.code).toBe('AGENT_NAME_TAKEN');

    for (const body of [
      {},
      { name: '' },
      { name: '   ' },
      { name: '<script>' },
      { name: 'x'.repeat(101) },
    ]) {
      expect((await admin(request(app).post('/api/agents')).send(body)).status).toBe(400);
    }
  });

  it('returns 404 for unknown agents and 400 for malformed IDs', async () => {
    const { admin, app } = await setup();
    const missing = '7b2e4c1a-0d3f-4a5b-8c6d-9e0f1a2b3c4d';
    for (const r of [
      request(app).get(`/api/agents/${missing}`),
      request(app).patch(`/api/agents/${missing}`).send({ name: 'x' }),
      request(app).post(`/api/agents/${missing}/disable`),
      request(app).post(`/api/agents/${missing}/rotate-key`),
      request(app).delete(`/api/agents/${missing}`),
    ]) {
      expect((await admin(r)).status).toBe(404);
    }
    expect((await admin(request(app).get('/api/agents/not-a-uuid'))).status).toBe(400);
  });
});

describe('agent API key authentication', () => {
  it('authenticates a valid key and records usage', async () => {
    const { app, token } = await setup();
    const { agent, apiKey } = await createAgentVia(app, token);
    const res = await whoami(app, apiKey);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ agent: { id: agent.id, name: 'support-bot' } });
    const stored = await db.agent.findUniqueOrThrow({ where: { id: agent.id } });
    expect(stored.lastUsedAt).not.toBeNull();
  });

  it('rejects missing, malformed and unknown keys', async () => {
    const { app } = await setup();
    expect((await request(app).get('/api/agent/me')).status).toBe(401);
    for (const key of ['gmcp_short', 'sk-something', `gmcp_${'A'.repeat(43)}`]) {
      const res = await whoami(app, key);
      expect(res.status).toBe(401);
      expect(res.headers['www-authenticate']).toContain('gatemcp-agent');
    }
  });

  it('rejects disabled agents and accepts them again when re-enabled', async () => {
    const { app, token, admin } = await setup();
    const { agent, apiKey } = await createAgentVia(app, token);

    await admin(request(app).post(`/api/agents/${agent.id}/disable`)).expect(200);
    const res = await whoami(app, apiKey);
    expect(res.status).toBe(403);
    expect((res.body as { error: { code: string } }).error.code).toBe('AGENT_DISABLED');

    await admin(request(app).post(`/api/agents/${agent.id}/enable`)).expect(200);
    expect((await whoami(app, apiKey)).status).toBe(200);
  });

  it('rejects keys of deleted agents and preserves their audit history', async () => {
    const { app, token, admin } = await setup();
    const { agent, apiKey } = await createAgentVia(app, token);
    const server = await createServer(db);
    await db.auditLog.create({
      data: {
        eventType: 'TOOL_CALL',
        source: 'GATEWAY',
        agentId: agent.id,
        agentName: agent.name,
        serverId: server.id,
        serverName: server.name,
        toolName: 'list_customers',
        policyDecision: 'ALLOW',
        executionStatus: 'SUCCEEDED',
      },
    });

    await admin(request(app).delete(`/api/agents/${agent.id}`)).expect(204);
    expect((await whoami(app, apiKey)).status).toBe(401);
    expect(await db.agent.count()).toBe(0);

    const [log] = await db.auditLog.findMany({ where: { eventType: 'TOOL_CALL' } });
    expect(log).toMatchObject({
      agentId: null,
      agentName: 'support-bot',
      toolName: 'list_customers',
    });
  });

  it('rotates keys so the old key stops working immediately', async () => {
    const { app, token, admin } = await setup();
    const { agent, apiKey: oldKey } = await createAgentVia(app, token);
    expect((await whoami(app, oldKey)).status).toBe(200);

    const res = await admin(request(app).post(`/api/agents/${agent.id}/rotate-key`));
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const { apiKey: newKey, agent: rotated } = res.body as AgentBody;

    expect(newKey).not.toBe(oldKey);
    expect(rotated.apiKeyPrefix).toBe(newKey.slice(0, rotated.apiKeyPrefix.length));
    expect((await whoami(app, oldKey)).status).toBe(401);
    expect((await whoami(app, newKey)).status).toBe(200);
  });

  it('lets exactly one of several concurrent rotations win', async () => {
    const { app, token, admin } = await setup();
    const { agent } = await createAgentVia(app, token);

    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        admin(request(app).post(`/api/agents/${agent.id}/rotate-key`)),
      ),
    );
    const ok = results.filter((r) => r.status === 200);
    const conflicts = results.filter((r) => r.status === 409);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(ok.length + conflicts.length).toBe(6);

    // Whatever happened, exactly one returned key is valid: the one stored.
    const keys = ok.map((r) => (r.body as AgentBody).apiKey);
    const valid = [];
    for (const key of keys) if ((await whoami(app, key)).status === 200) valid.push(key);
    expect(valid).toHaveLength(1);
    const stored = await db.agent.findUniqueOrThrow({ where: { id: agent.id } });
    expect(stored.apiKeyHash).toBe(hashApiKey(valid[0] ?? ''));
  });
});

describe('credential separation', () => {
  it('never lets an agent key reach administrator routes', async () => {
    const { app, token } = await setup();
    const { agent, apiKey } = await createAgentVia(app, token);
    const asAgent = (r: request.Test) => r.set('Authorization', `Bearer ${apiKey}`);

    for (const r of [
      request(app).get('/api/auth/me'),
      request(app).get('/api/agents'),
      request(app).post('/api/agents').send({ name: 'evil' }),
      request(app).post(`/api/agents/${agent.id}/rotate-key`),
      request(app).post(`/api/agents/${agent.id}/disable`),
      request(app).delete(`/api/agents/${agent.id}`),
    ]) {
      expect((await asAgent(r)).status).toBe(401);
    }
    expect(await db.agent.count()).toBe(1);
    expect((await whoami(app, apiKey)).status).toBe(200);
  });

  it('never lets an administrator token authenticate as an agent', async () => {
    const { app, token } = await setup();
    expect((await whoami(app, token)).status).toBe(401);
  });

  it('requires authentication for every agent management route', async () => {
    const { app } = await setup();
    const id = '7b2e4c1a-0d3f-4a5b-8c6d-9e0f1a2b3c4d';
    for (const r of [
      request(app).get('/api/agents'),
      request(app).post('/api/agents').send({ name: 'x' }),
      request(app).get(`/api/agents/${id}`),
      request(app).patch(`/api/agents/${id}`).send({ name: 'x' }),
      request(app).post(`/api/agents/${id}/enable`),
      request(app).post(`/api/agents/${id}/rotate-key`),
      request(app).delete(`/api/agents/${id}`),
    ]) {
      expect((await r).status).toBe(401);
    }
  });
});

describe('secret redaction', () => {
  it('never logs API keys, key hashes or admin tokens', async () => {
    const { app, token, admin, logger } = await setup();
    const { agent, apiKey } = await createAgentVia(app, token);
    await whoami(app, apiKey);
    const rotated = (await admin(request(app).post(`/api/agents/${agent.id}/rotate-key`)))
      .body as AgentBody;
    await whoami(app, apiKey);
    await whoami(app, rotated.apiKey);

    const logs = loggedText(logger);
    for (const secret of [
      apiKey,
      rotated.apiKey,
      hashApiKey(apiKey),
      hashApiKey(rotated.apiKey),
      token,
    ]) {
      expect(logs).not.toContain(secret);
    }
  });
});
