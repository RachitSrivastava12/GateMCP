/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call --
   Assertions read supertest's untyped (any) JSON response bodies. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createAgent as createAgentService,
  rotateAgentKey,
} from '../../src/agents/agentService.js';
import type { GatewayLimits } from '../../src/gateway/limits.js';
import type { PolicyAction } from '../../src/generated/prisma/client.js';
import { hashArguments } from '../../src/lib/canonicalJson.js';
import {
  createUpstreamConnector,
  type UpstreamConnector,
  type UpstreamLimits,
} from '../../src/mcp/upstreamClient.js';
import { startMcpFixture, type McpFixture } from '../helpers/mcpFixture.js';
import { buildTestApp, loginAsAdmin } from './testApp.js';
import { useTestDatabase } from './testDatabase.js';

const db = useTestDatabase();

const UPSTREAM_TOKEN = 'upstream-secret-Approvals-7Hq';
const SECRET_ARGUMENT = 'card-4111-1111-1111-1111';

const recordSchema = {
  type: 'object' as const,
  properties: { id: { type: 'string' }, note: { type: 'string' } },
  required: ['id'],
  additionalProperties: false,
};

let fixtures: McpFixture[] = [];
let httpServers: Server[] = [];
let clients: Client[] = [];
afterEach(async () => {
  await Promise.all(clients.map((c) => c.close().catch(() => undefined)));
  await Promise.all(
    httpServers.map(
      (s) =>
        new Promise<void>((resolve) => {
          s.closeAllConnections();
          s.close(() => {
            resolve();
          });
        }),
    ),
  );
  await Promise.all(fixtures.map((f) => f.close()));
  fixtures = [];
  httpServers = [];
  clients = [];
});

async function setup(
  options: {
    gatewayLimits?: Partial<GatewayLimits>;
    upstreamLimits?: Partial<UpstreamLimits>;
    wrapConnector?: (real: UpstreamConnector) => UpstreamConnector;
    slowMs?: number;
  } = {},
) {
  const tools: Tool[] = [
    { name: 'update_record', description: 'Updates a record', inputSchema: recordSchema },
    { name: 'slow_update', description: 'Slow', inputSchema: recordSchema },
  ];
  const mcp = await startMcpFixture({
    tools,
    requireHeader: { name: 'authorization', value: `Bearer ${UPSTREAM_TOKEN}` },
    callTool: async (name, args) => {
      if (name === 'slow_update') await new Promise((r) => setTimeout(r, options.slowMs ?? 2000));
      return { content: [{ type: 'text', text: `updated ${String(args?.id)}` }] };
    },
  });
  fixtures.push(mcp);
  const built = buildTestApp(
    db,
    { MCP_DEV_LOOPBACK_ORIGINS: mcp.origin },
    {
      gatewayLimits: options.gatewayLimits,
      connector: (options.wrapConnector ?? ((real) => real))(
        createUpstreamConnector({
          policy: { devLoopbackOrigins: [mcp.origin] },
          limits: options.upstreamLimits ?? {},
        }),
      ),
    },
  );
  const http = createServer(built.app);
  httpServers.push(http);
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;

  const adminToken = await loginAsAdmin(built.app);
  const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
  const created = await admin(request(built.app).post('/api/mcp-servers')).send({
    name: 'Records',
    namespace: 'records',
    url: mcp.url,
    auth: { type: 'BEARER', token: UPSTREAM_TOKEN },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const serverId = (created.body as { server: { id: string } }).server.id;
  const { agent, apiKey } = await createAgentService(db, { name: 'agent-a' });
  const policy = (toolName: string, action: PolicyAction) =>
    db.toolPolicy.upsert({
      where: { agentId_serverId_toolName: { agentId: agent.id, serverId, toolName } },
      create: { agentId: agent.id, serverId, toolName, action },
      update: { action },
    });
  await policy('update_record', 'REQUIRE_APPROVAL');
  await policy('slow_update', 'REQUIRE_APPROVAL');

  /** Asks for a call over MCP and returns the approval request id. */
  const requestApproval = async (
    args: Record<string, unknown> = { id: 'rec_1', note: SECRET_ARGUMENT },
    tool = 'update_record',
    key = apiKey,
  ) => {
    const client = new Client({ name: 'test-agent', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL('/mcp', baseUrl), {
        requestInit: { headers: { Authorization: `Bearer ${key}` } },
      }),
    );
    clients.push(client);
    const result = (await client.callTool({
      name: `records__${tool}`,
      arguments: args,
    })) as CallToolResult;
    const notice = (result.structuredContent as { gatemcp: { approvalRequestId?: string } })
      .gatemcp;
    expect(notice.approvalRequestId).toBeDefined();
    return notice.approvalRequestId ?? '';
  };
  const approve = (id: string, body: object = {}) =>
    admin(request(built.app).post(`/api/approvals/${id}/approve`)).send(body);
  const reject = (id: string, body: object = {}) =>
    admin(request(built.app).post(`/api/approvals/${id}/reject`)).send(body);
  const execute = (id: string, key = apiKey) =>
    request(built.app)
      .post(`/api/agent/approvals/${id}/execute`)
      .set('Authorization', `Bearer ${key}`);
  const agentGet = (id: string, key = apiKey) =>
    request(built.app).get(`/api/agent/approvals/${id}`).set('Authorization', `Bearer ${key}`);

  return {
    ...built,
    mcp,
    tools,
    admin,
    adminToken,
    serverId,
    agent,
    apiKey,
    policy,
    requestApproval,
    approve,
    reject,
    execute,
    agentGet,
  };
}

const status = async (id: string) =>
  (await db.approvalRequest.findUniqueOrThrow({ where: { id } })).status;

describe('approval workflow', () => {
  it('runs request → review → approve → execute once, binding everything and auditing each step', async () => {
    const { app, admin, mcp, requestApproval, approve, execute, agentGet } = await setup();
    const args = { id: 'rec_1', note: SECRET_ARGUMENT };
    const id = await requestApproval(args);

    const row = await db.approvalRequest.findUniqueOrThrow({ where: { id } });
    expect(row.agentKeyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.serverConfigHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.toolSchemaHash).toMatch(/^[0-9a-f]{64}$/);

    // The agent can check it, but cannot execute it before approval.
    expect((await agentGet(id)).body.approval).toMatchObject({
      status: 'PENDING',
      toolName: 'records__update_record',
    });
    expect((await execute(id)).body.error.code).toBe('APPROVAL_PENDING');

    // The administrator sees the exact arguments; the key hash is never exposed.
    const detail = await admin(request(app).get(`/api/approvals/${id}`)).expect(200);
    expect(detail.body.approval).toMatchObject({
      status: 'PENDING',
      arguments: args,
      argumentsHash: hashArguments(args),
      gatewayToolName: 'records__update_record',
      binding: { executable: true, boundToAgentKey: true },
    });
    expect(JSON.stringify(detail.body)).not.toContain(row.agentKeyHash);
    const list = await admin(request(app).get('/api/approvals?status=PENDING')).expect(200);
    expect(list.body.approvals.map((a: { id: string }) => a.id)).toEqual([id]);
    expect(list.body.approvals[0].arguments).toBeUndefined();

    await approve(id, { note: 'ok', argumentsHash: hashArguments(args) }).expect(200);
    expect(mcp.calls).toHaveLength(0);

    const executed = await execute(id).expect(200);
    expect(executed.body.execution).toMatchObject({
      status: 'EXECUTED',
      outcome: 'SUCCEEDED',
      result: { content: [{ type: 'text', text: 'updated rec_1' }] },
    });
    expect(executed.body.approval).toMatchObject({
      status: 'EXECUTED',
      executionOutcome: 'SUCCEEDED',
    });
    expect(mcp.calls).toEqual([{ name: 'update_record', arguments: args }]);

    // Replay: the approval is spent.
    const replay = await execute(id).expect(409);
    expect(replay.body.error.code).toBe('APPROVAL_ALREADY_EXECUTED');
    expect(mcp.calls).toHaveLength(1);

    const events = await db.auditLog.findMany({
      where: { approvalRequestId: id },
      orderBy: { createdAt: 'asc' },
    });
    // The premature attempt and the replay are refused on state alone.
    expect(events.map((e) => [e.eventType, e.executionStatus])).toEqual([
      ['APPROVAL_REQUESTED', 'NOT_EXECUTED'],
      ['APPROVAL_APPROVED', 'NOT_EXECUTED'],
      ['APPROVED_CALL_EXECUTED', 'SUCCEEDED'],
    ]);
    expect(JSON.stringify(await db.auditLog.findMany())).not.toContain(SECRET_ARGUMENT);
  });

  it('hides other agents’ requests and refuses cross-credential access', async () => {
    const { app, adminToken, apiKey, requestApproval, approve, execute, agentGet } = await setup();
    const id = await requestApproval();
    await approve(id).expect(200);
    const other = await createAgentService(db, { name: 'agent-b' });

    expect((await agentGet(id, other.apiKey)).status).toBe(404);
    expect((await execute(id, other.apiKey)).status).toBe(404);
    // Administrator tokens are not agent keys, and agent keys are not admin tokens.
    expect((await execute(id, adminToken)).status).toBe(401);
    await request(app).get('/api/approvals').set('Authorization', `Bearer ${apiKey}`).expect(401);
    expect(await status(id)).toBe('APPROVED');
  });

  it('lets exactly one of many concurrent executions run', async () => {
    const { mcp, requestApproval, approve, execute } = await setup();
    const id = await requestApproval();
    await approve(id).expect(200);
    const results = await Promise.all(Array.from({ length: 6 }, () => execute(id)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 200)) {
      expect(r.status).toBe(409);
    }
    expect(mcp.calls).toHaveLength(1);
  });

  it('records exactly one of concurrent approve and reject decisions', async () => {
    const { requestApproval, approve, reject } = await setup();
    const id = await requestApproval();
    const results = await Promise.all([approve(id), reject(id), approve(id), reject(id)]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(3);
    const decisions = await db.auditLog.count({
      where: {
        approvalRequestId: id,
        eventType: { in: ['APPROVAL_APPROVED', 'APPROVAL_REJECTED'] },
      },
    });
    expect(decisions).toBe(1);
  });

  it('does not approve arguments other than the reviewed ones, and never executes a rejection', async () => {
    const { requestApproval, approve, reject, execute, mcp } = await setup();
    const id = await requestApproval();
    const mismatch = await approve(id, { argumentsHash: 'f'.repeat(64) }).expect(409);
    expect(mismatch.body.error.code).toBe('ARGUMENTS_MISMATCH');
    await reject(id, { note: 'no' }).expect(200);
    expect((await execute(id).expect(409)).body.error.code).toBe('APPROVAL_REJECTED');
    expect(mcp.calls).toHaveLength(0);
  });

  it('expires requests by the database clock and audits the expiry once', async () => {
    const { requestApproval, approve, agentGet } = await setup({
      gatewayLimits: { approvalTtlMs: 800 },
    });
    const id = await requestApproval();
    await new Promise((r) => setTimeout(r, 1000));
    expect((await approve(id).expect(409)).body.error.code).toBe('APPROVAL_EXPIRED');
    expect((await agentGet(id)).body.approval.status).toBe('EXPIRED');
    expect(
      await db.auditLog.count({ where: { approvalRequestId: id, eventType: 'APPROVAL_EXPIRED' } }),
    ).toBe(1);
  });
});

describe('approved call execution rechecks', () => {
  it('blocks execution while a policy currently denies the tool, leaving the approval usable', async () => {
    const { mcp, policy, requestApproval, approve, execute } = await setup();
    const id = await requestApproval();
    await approve(id).expect(200);

    await policy('*', 'DENY');
    const denied = await execute(id).expect(403);
    expect(denied.body.error.code).toBe('DENIED_BY_POLICY');
    expect(mcp.calls).toHaveLength(0);
    expect(await status(id)).toBe('APPROVED');
    expect(
      await db.auditLog.findFirst({
        where: { approvalRequestId: id, eventType: 'APPROVED_CALL_EXECUTED' },
      }),
    ).toMatchObject({ policyDecision: 'DENY', executionStatus: 'NOT_EXECUTED' });

    await db.toolPolicy.deleteMany({ where: { toolName: '*' } });
    await execute(id).expect(200);
    expect(mcp.calls).toHaveLength(1);
  });

  it('refuses execution with a rotated key (the request is bound to the requesting key)', async () => {
    const { agent, requestApproval, approve, execute, mcp } = await setup();
    const id = await requestApproval();
    await approve(id).expect(200);
    const { apiKey: newKey } = await rotateAgentKey(db, agent.id);
    expect((await execute(id, newKey).expect(403)).body.error.code).toBe('APPROVAL_KEY_MISMATCH');
    expect(mcp.calls).toHaveLength(0);
  });

  it('refuses execution after the server configuration changed', async () => {
    const { app, admin, serverId, requestApproval, approve, execute, mcp } = await setup();
    const id = await requestApproval();
    await approve(id).expect(200);
    await admin(request(app).patch(`/api/mcp-servers/${serverId}`))
      .send({ auth: { type: 'BEARER', token: 'a-different-token-value' } })
      .expect(200);
    expect((await execute(id).expect(409)).body.error.code).toBe('SERVER_CONFIGURATION_CHANGED');
    expect(mcp.calls).toHaveLength(0);
  });

  it('refuses execution after the tool input schema changed', async () => {
    const { tools, requestApproval, approve, execute, mcp } = await setup();
    const id = await requestApproval();
    await approve(id).expect(200);
    tools[0] = {
      name: 'update_record',
      inputSchema: { ...recordSchema, properties: { ...recordSchema.properties, extra: {} } },
    };
    expect((await execute(id).expect(409)).body.error.code).toBe('TOOL_SCHEMA_CHANGED');
    expect(mcp.calls).toHaveLength(0);
  });

  it('spends the approval as NOT_EXECUTED when the final pre-dispatch recheck fails', async () => {
    let denyOnCall: (() => Promise<unknown>) | undefined;
    const ctx = await setup({
      wrapConnector: (real) => ({
        discoverTools: (t) => real.discoverTools(t),
        callTool: async (t, call, opts) => {
          await denyOnCall?.();
          return real.callTool(t, call, opts);
        },
      }),
    });
    const id = await ctx.requestApproval();
    await ctx.approve(id).expect(200);
    denyOnCall = () => ctx.policy('update_record', 'DENY');

    const res = await ctx.execute(id).expect(200);
    expect(res.body.execution).toMatchObject({ status: 'NOT_EXECUTED', code: 'DENIED_BY_POLICY' });
    expect(ctx.mcp.calls).toHaveLength(0);
    expect(await db.approvalRequest.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: 'FAILED',
      executionOutcome: 'NOT_EXECUTED',
    });
    await ctx.policy('update_record', 'REQUIRE_APPROVAL');
    denyOnCall = undefined;
    expect((await ctx.execute(id).expect(409)).body.error.code).toBe('APPROVAL_ALREADY_EXECUTED');
  });

  it('records a dispatched call that timed out as OUTCOME_UNKNOWN and never retries it', async () => {
    const { requestApproval, approve, execute, mcp } = await setup({
      upstreamLimits: { deadlineMs: 700 },
      slowMs: 1500,
    });
    const id = await requestApproval({ id: 'rec_2' }, 'slow_update');
    await approve(id).expect(200);
    const res = await execute(id).expect(200);
    expect(res.body.execution).toMatchObject({
      status: 'OUTCOME_UNKNOWN',
      outcome: 'OUTCOME_UNKNOWN',
    });
    expect(mcp.calls).toHaveLength(1);
    expect(await db.approvalRequest.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: 'FAILED',
      executionOutcome: 'OUTCOME_UNKNOWN',
    });
    expect((await execute(id).expect(409)).body.error.code).toBe('APPROVAL_ALREADY_EXECUTED');
    expect(mcp.calls).toHaveLength(1);
  });

  it('marks an execution that never recorded its outcome as OUTCOME_UNKNOWN (crash recovery)', async () => {
    const { app, admin, requestApproval, approve } = await setup({
      gatewayLimits: { staleExecutionMs: 500 },
    });
    const id = await requestApproval();
    await approve(id).expect(200);
    // Simulates a process that claimed the call and stopped before recording the outcome.
    await db.$executeRaw`UPDATE "ApprovalRequest" SET "status" = 'EXECUTING', "claimedAt" = now(),
      "executionId" = gen_random_uuid() WHERE "id" = ${id}::uuid`;
    await new Promise((r) => setTimeout(r, 700));
    const detail = await admin(request(app).get(`/api/approvals/${id}`)).expect(200);
    expect(detail.body.approval).toMatchObject({
      status: 'FAILED',
      executionOutcome: 'OUTCOME_UNKNOWN',
      errorCode: 'EXECUTION_INTERRUPTED',
    });
  });
});

describe('audit log and statistics', () => {
  it('records admin actions without secrets and filters and paginates entries', async () => {
    const { app, admin, apiKey, requestApproval, approve, execute } = await setup();
    const created = await admin(request(app).post('/api/agents'))
      .send({ name: 'audited' })
      .expect(201);
    const newKey = (created.body as { apiKey: string }).apiKey;
    const id = await requestApproval();
    await approve(id).expect(200);
    await execute(id).expect(200);

    const actions = await admin(request(app).get('/api/audit-logs?eventType=ADMIN_ACTION')).expect(
      200,
    );
    expect(actions.body.entries.map((e: { action: string }) => e.action)).toEqual(
      expect.arrayContaining(['auth.bootstrap', 'auth.login', 'server.create', 'agent.create']),
    );
    const everything = JSON.stringify(await db.auditLog.findMany());
    for (const secret of [newKey, apiKey, UPSTREAM_TOKEN, SECRET_ARGUMENT]) {
      expect(everything).not.toContain(secret);
    }

    const page1 = await admin(request(app).get('/api/audit-logs?limit=2')).expect(200);
    expect(page1.body.entries).toHaveLength(2);
    const page2 = await admin(
      request(app).get(`/api/audit-logs?limit=2&cursor=${page1.body.nextCursor as string}`),
    ).expect(200);
    const ids = [...page1.body.entries, ...page2.body.entries].map((e: { id: string }) => e.id);
    expect(new Set(ids).size).toBe(4);

    const byTool = await admin(
      request(app).get('/api/audit-logs?toolName=update_record&decision=REQUIRE_APPROVAL'),
    ).expect(200);
    expect(byTool.body.entries.length).toBeGreaterThan(0);
    for (const e of byTool.body.entries) {
      expect(e).toMatchObject({ toolName: 'update_record', policyDecision: 'REQUIRE_APPROVAL' });
    }
    const future = await admin(
      request(app).get('/api/audit-logs?from=2999-01-01T00:00:00Z'),
    ).expect(200);
    expect(future.body.entries).toEqual([]);
    await admin(request(app).get('/api/audit-logs?cursor=not-a-cursor')).expect(400);
  });

  it('reports real counts, series and latency', async () => {
    const { app, admin, policy, requestApproval, approve, execute } = await setup();
    const id = await requestApproval();
    await approve(id).expect(200);
    await execute(id).expect(200);
    await requestApproval({ id: 'rec_3' });
    await policy('slow_update', 'DENY');

    const res = await admin(request(app).get('/api/stats?range=24h')).expect(200);
    const stats = res.body.stats;
    expect(stats).toMatchObject({
      agents: { total: 1, active: 1 },
      servers: { total: 1, active: 1 },
      policies: { total: 2, requireApproval: 1, deny: 1, allow: 0 },
      approvals: { pending: 1, executed: 1 },
      activity: { approvalRequested: 2, executions: { succeeded: 1 }, executionFailures: 0 },
    });
    expect(stats.latency.count).toBe(1);
    expect(stats.latency.p50Ms).toBeGreaterThanOrEqual(0);
    expect(stats.series.length).toBeGreaterThanOrEqual(24);
    expect(
      stats.series.reduce(
        (sum: number, b: { approvalRequired: number }) => sum + b.approvalRequired,
        0,
      ),
    ).toBe(2);
    expect(stats.recentActivity.length).toBeGreaterThan(0);
    await admin(request(app).get('/api/stats?range=1y')).expect(400);
  });
});
