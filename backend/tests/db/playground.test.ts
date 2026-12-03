import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createAgent } from '../../src/agents/agentService.js';
import type { PolicyAction } from '../../src/generated/prisma/client.js';
import { createUpstreamConnector } from '../../src/mcp/upstreamClient.js';
import {
  ModelError,
  type ModelClient,
  type ModelReply,
  type ModelRequest,
} from '../../src/playground/modelClient.js';
import type { PlaygroundService, SessionView } from '../../src/playground/playgroundService.js';
import { startMcpFixture, type McpFixture } from '../helpers/mcpFixture.js';
import { buildTestApp, loginAsAdmin } from './testApp.js';
import { useTestDatabase } from './testDatabase.js';

const db = useTestDatabase();

const UPSTREAM_TOKEN = 'upstream-secret-Pl4yGr0und9';
const idSchema = {
  type: 'object' as const,
  properties: { id: { type: 'string' } },
  required: ['id'],
  additionalProperties: false,
};
const TOOLS: Tool[] = [
  { name: 'list_customers', description: 'Lists customers', inputSchema: { type: 'object' } },
  { name: 'get_customer', description: 'Gets a customer', inputSchema: idSchema },
  {
    name: 'update_customer',
    description: 'Updates a customer',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, plan: { type: 'string' } },
      required: ['id'],
    },
  },
  { name: 'delete_customer', description: 'Deletes a customer', inputSchema: idSchema },
  { name: 'export_customers', description: 'Exports customers', inputSchema: { type: 'object' } },
];
const DEMO_POLICIES: [string, PolicyAction][] = [
  ['list_customers', 'ALLOW'],
  ['get_customer', 'ALLOW'],
  ['update_customer', 'REQUIRE_APPROVAL'],
  ['export_customers', 'REQUIRE_APPROVAL'],
  ['delete_customer', 'DENY'],
];

const call = (id: string, name: string, args: object | string = {}) => ({
  id,
  type: 'function' as const,
  function: {
    name: `crm__${name}`,
    arguments: typeof args === 'string' ? args : JSON.stringify(args),
  },
});
const text = (content: string): ModelReply => ({
  content,
  toolCalls: [],
  finishReason: 'stop',
  model: 'test/model',
});
const calls = (...toolCalls: ReturnType<typeof call>[]): ModelReply => ({
  content: null,
  toolCalls,
  finishReason: 'tool_calls',
  model: 'test/model',
});

/** A model that replays scripted replies and records every request it receives. */
function scriptedModel(...replies: (ModelReply | Error)[]) {
  const requests: ModelRequest[] = [];
  const model: ModelClient = {
    complete(req) {
      requests.push(structuredClone({ ...req, signal: undefined }));
      const next = replies.shift();
      if (!next) return Promise.reject(new Error('script exhausted'));
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    },
  };
  return { model, requests };
}

let fixtures: McpFixture[] = [];
afterEach(async () => {
  await Promise.all(fixtures.map((f) => f.close()));
  fixtures = [];
});

async function setup(model: ModelClient | null, overrides: Record<string, string> = {}) {
  const mcp = await startMcpFixture({
    tools: TOOLS,
    requireHeader: { name: 'authorization', value: `Bearer ${UPSTREAM_TOKEN}` },
  });
  fixtures.push(mcp);
  let playground: PlaygroundService | undefined;
  const { app } = buildTestApp(
    db,
    { MCP_DEV_LOOPBACK_ORIGINS: mcp.origin, OPENROUTER_MODELS: 'test/other-model', ...overrides },
    {
      connector: createUpstreamConnector({ policy: { devLoopbackOrigins: [mcp.origin] } }),
      ...(model && { modelClient: model }),
      onPlayground: (p) => {
        playground = p;
      },
    },
  );
  const adminToken = await loginAsAdmin(app);
  const created = await request(app)
    .post('/api/mcp-servers')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({
      name: 'CRM',
      namespace: 'crm',
      url: mcp.url,
      auth: { type: 'BEARER', token: UPSTREAM_TOKEN },
    })
    .expect(201);
  const serverId = (created.body as { server: { id: string } }).server.id;
  const { agent, apiKey } = await createAgent(db, { name: 'demo-agent' });
  for (const [toolName, action] of DEMO_POLICIES) {
    await db.toolPolicy.create({ data: { agentId: agent.id, serverId, toolName, action } });
  }

  const as = (r: request.Test, key: string | null = apiKey) => {
    r.set('Authorization', `Bearer ${adminToken}`);
    return key === null ? r : r.set('X-Agent-Key', key);
  };
  const startSession = async (body: object = { offerUnauthorizedTools: true }) => {
    const res = await as(request(app).post('/api/playground/sessions')).send(body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return (res.body as { session: SessionView }).session;
  };
  const send = (id: string, content: string) =>
    as(request(app).post(`/api/playground/sessions/${id}/messages`)).send({ content });
  const resume = (id: string) => as(request(app).post(`/api/playground/sessions/${id}/resume`));
  /** Waits for the background turn, then reads the session. */
  const settled = async (id: string) => {
    await playground?.idle();
    const res = await as(request(app).get(`/api/playground/sessions/${id}`)).expect(200);
    return (res.body as { session: SessionView }).session;
  };
  const decide = async (approvalId: string, decision: 'approve' | 'reject') => {
    const detail = await as(request(app).get(`/api/approvals/${approvalId}`), null).expect(200);
    const { argumentsHash } = (detail.body as { approval: { argumentsHash: string } }).approval;
    await as(request(app).post(`/api/approvals/${approvalId}/${decision}`), null)
      .send({ argumentsHash })
      .expect(200);
  };
  return { app, mcp, agent, apiKey, adminToken, as, startSession, send, resume, settled, decide };
}

const toolItems = (session: SessionView) =>
  session.items.flatMap((item) => (item.kind === 'tool' ? [item] : []));

describe('AI playground', () => {
  it('runs ALLOW, DENY and REQUIRE_APPROVAL through the gateway, pauses, and resumes after approval', async () => {
    const { model, requests } = scriptedModel(
      calls(
        call('c1', 'list_customers'),
        call('c2', 'delete_customer', { id: 'cus_003' }),
        call('c3', 'export_customers'),
      ),
      text('Listed customers; delete was denied; export ran after approval.'),
    );
    const { mcp, agent, apiKey, startSession, send, resume, settled, decide } = await setup(model);

    const session = await startSession();
    // The playground authenticates the agent key, so it counts as agent usage.
    const used = await db.agent.findUniqueOrThrow({ where: { id: agent.id } });
    expect(used.lastUsedAt).not.toBeNull();
    // Denied tools are offered to the model only because the session asked for it.
    expect(session.tools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'crm__list_customers', access: 'ALLOW' }),
        expect.objectContaining({ name: 'crm__delete_customer', access: 'DENY' }),
        expect.objectContaining({ name: 'crm__export_customers', access: 'REQUIRE_APPROVAL' }),
      ]),
    );

    const accepted = await send(session.id, 'Show customers, delete cus_003 and export all');
    expect(accepted.status).toBe(202);

    const paused = await settled(session.id);
    expect(paused.status).toBe('AWAITING_APPROVAL');
    const [listed, deleted, exported] = toolItems(paused);
    expect(listed).toMatchObject({
      name: 'crm__list_customers',
      decision: 'ALLOW',
      status: 'EXECUTED',
    });
    expect(listed?.result?.content).toBeDefined();
    expect(deleted).toMatchObject({
      name: 'crm__delete_customer',
      decision: 'DENY',
      status: 'DENIED',
      code: 'DENIED_BY_POLICY',
    });
    expect(exported).toMatchObject({
      name: 'crm__export_customers',
      decision: 'REQUIRE_APPROVAL',
      status: 'PENDING_APPROVAL',
    });
    const approvalId = exported?.approvalRequestId ?? '';
    expect(approvalId).toMatch(/^[0-9a-f-]{36}$/);
    // Only the allowed call reached the upstream server.
    expect(mcp.calls.map((c) => c.name)).toEqual(['list_customers']);

    // Paused: no new messages, and no resume before a decision.
    expect((await send(session.id, 'hello?')).status).toBe(409);
    const early = await resume(session.id);
    expect(early.status).toBe(409);
    expect((early.body as { error: { code: string } }).error.code).toBe('APPROVAL_PENDING');

    await decide(approvalId, 'approve');
    expect((await resume(session.id)).status).toBe(202);
    const done = await settled(session.id);

    expect(done.status).toBe('IDLE');
    expect(toolItems(done)[2]).toMatchObject({ status: 'EXECUTED', approvalRequestId: approvalId });
    expect(toolItems(done)[2]?.resumedAt).toBeDefined();
    expect(mcp.calls.map((c) => c.name)).toEqual(['list_customers', 'export_customers']);
    expect(done.items.at(-1)).toMatchObject({
      kind: 'assistant',
      text: 'Listed customers; delete was denied; export ran after approval.',
    });

    // The model saw every tool result exactly once, from the gateway.
    expect(requests).toHaveLength(2);
    expect(requests[0]?.tools.map((t) => t.function.name).sort()).toEqual(
      TOOLS.map((t) => `crm__${t.name}`).sort(),
    );
    const toolMessages = (requests[1]?.messages ?? []).flatMap((m) =>
      m.role === 'tool' ? [m] : [],
    );
    expect(toolMessages.map((m) => m.tool_call_id).sort()).toEqual(['c1', 'c2', 'c3']);
    expect(toolMessages.find((m) => m.tool_call_id === 'c2')?.content).toContain(
      'DENIED_BY_POLICY',
    );

    // Every call was audited by the gateway as this agent.
    const events = await db.auditLog.findMany({
      where: { source: 'GATEWAY' },
      orderBy: { createdAt: 'asc' },
      select: { eventType: true, toolName: true, policyDecision: true, agentName: true },
    });
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          eventType: 'TOOL_CALL',
          toolName: 'list_customers',
          policyDecision: 'ALLOW',
        }),
        expect.objectContaining({
          eventType: 'TOOL_CALL',
          toolName: 'delete_customer',
          policyDecision: 'DENY',
        }),
        expect.objectContaining({ eventType: 'APPROVAL_REQUESTED', toolName: 'export_customers' }),
        expect.objectContaining({
          eventType: 'APPROVED_CALL_EXECUTED',
          toolName: 'export_customers',
        }),
      ]),
    );
    expect(events.every((e) => e.agentName === 'demo-agent')).toBe(true);

    // Neither the agent key nor the upstream credential reaches the model or the browser.
    const seen = JSON.stringify([requests, paused, done]);
    expect(seen).not.toContain(apiKey);
    expect(seen).not.toContain(UPSTREAM_TOKEN);
    expect(seen).not.toContain('keyHash');
  });

  it('tells the model when an approval is rejected, without executing the call', async () => {
    const { model, requests } = scriptedModel(
      calls(call('u1', 'update_customer', { id: 'cus_002', plan: 'enterprise' })),
      text('The update was rejected.'),
    );
    const { mcp, startSession, send, resume, settled, decide } = await setup(model);
    const session = await startSession({});
    await send(session.id, 'Upgrade cus_002').expect(202);
    const paused = await settled(session.id);
    const approvalId = toolItems(paused)[0]?.approvalRequestId ?? '';

    await decide(approvalId, 'reject');
    await resume(session.id).expect(202);
    const done = await settled(session.id);

    expect(toolItems(done)[0]).toMatchObject({ status: 'REJECTED', code: 'APPROVAL_REJECTED' });
    expect(mcp.calls).toHaveLength(0);
    const toolMessage = requests[1]?.messages.find((m) => m.role === 'tool');
    expect(toolMessage?.content).toContain('REJECTED');
  });

  it('never bypasses authorization: an unlisted or unknown tool is still refused by the gateway', async () => {
    const { model, requests } = scriptedModel(
      calls(call('d1', 'delete_customer', { id: 'cus_001' }), call('d2', 'drop_database')),
      text('Both were refused.'),
    );
    const { mcp, startSession, send, settled } = await setup(model);
    const session = await startSession({ offerUnauthorizedTools: false });
    expect(session.tools.map((t) => t.name)).not.toContain('crm__delete_customer');

    await send(session.id, 'Delete everything').expect(202);
    const done = await settled(session.id);
    expect(toolItems(done).map((i) => [i.status, i.decision])).toEqual([
      ['DENIED', 'DENY'],
      ['DENIED', 'DENY'],
    ]);
    expect(mcp.calls).toHaveLength(0);
    expect(requests[0]?.tools.map((t) => t.function.name)).not.toContain('crm__delete_customer');
  });

  it('reports model failures as they are, with no invented reply', async () => {
    const { model } = scriptedModel(
      new ModelError('MODEL_REQUEST_REJECTED', 'No endpoints found that support tool use', 404),
    );
    const { startSession, send, settled } = await setup(model);
    const session = await startSession({});
    await send(session.id, 'hi').expect(202);
    const done = await settled(session.id);
    expect(done.status).toBe('IDLE');
    expect(done.items.map((i) => i.kind)).toEqual(['user', 'error']);
    expect(done.items[1]).toMatchObject({
      code: 'MODEL_REQUEST_REJECTED',
      detail: 'No endpoints found that support tool use',
    });
  });

  it('requires an administrator, the agent key the session was started with, and a configured model', async () => {
    const { model } = scriptedModel();
    const { app, as, apiKey, startSession } = await setup(model);

    await request(app).get('/api/playground/config').expect(401);
    // An agent key is not an administrator credential.
    await request(app)
      .get('/api/playground/config')
      .set('Authorization', `Bearer ${apiKey}`)
      .expect(401);
    const config = await as(request(app).get('/api/playground/config')).expect(200);
    expect(config.body).toEqual({
      enabled: true,
      models: {
        default: 'anthropic/claude-haiku-5.5',
        available: ['anthropic/claude-haiku-5.5', 'test/other-model'],
      },
    });
    expect(JSON.stringify(config.body)).not.toMatch(/sk-or/);

    await as(request(app).post('/api/playground/sessions'), null).send({}).expect(400);
    await as(request(app).post('/api/playground/sessions'), `gmcp_${'x'.repeat(43)}`)
      .send({})
      .expect(400);
    await as(request(app).post('/api/playground/sessions'))
      .send({ model: 'someone/unlisted' })
      .expect(400);

    const session = await startSession({ model: 'test/other-model' });
    expect(session.model).toBe('test/other-model');
    const other = await createAgent(db, { name: 'other-agent' });
    await as(request(app).get(`/api/playground/sessions/${session.id}`), other.apiKey).expect(403);

    await db.agent.update({ where: { name: 'demo-agent' }, data: { status: 'DISABLED' } });
    await as(request(app).get(`/api/playground/sessions/${session.id}`)).expect(403);
  });

  it('is disabled without an OpenRouter API key', async () => {
    const { app, as } = await setup(null);
    const config = await as(request(app).get('/api/playground/config')).expect(200);
    expect((config.body as { enabled: boolean }).enabled).toBe(false);
    const res = await as(request(app).post('/api/playground/sessions')).send({}).expect(503);
    expect((res.body as { error: { code: string } }).error.code).toBe('PLAYGROUND_DISABLED');
  });
});
