import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { HOUR_MS, createAdmin, createAgent, createApproval, createServer } from './factories.js';
import { buildTestApp } from './testApp.js';
import { useTestDatabase } from './testDatabase.js';

const db = useTestDatabase();
const TOKEN = 'mT7pZ3kW9qR1xV5nB8cJ2hL6fD4gYsAeUoItQw+/';
const DAY_MS = 24 * HOUR_MS;

function run(app: ReturnType<typeof buildTestApp>['app'], token?: string) {
  const req = request(app).post('/api/maintenance/run');
  return token ? req.set('Authorization', `Bearer ${token}`) : req;
}

describe('POST /api/maintenance/run', () => {
  it('is disabled without MAINTENANCE_TOKEN', async () => {
    const { app } = buildTestApp(db);
    await run(app, TOKEN).expect(404);
  });

  it('requires the maintenance token, not an admin session', async () => {
    const { app } = buildTestApp(db, { MAINTENANCE_TOKEN: TOKEN });
    await run(app).expect(401);
    await run(app, `${TOKEN}x`).expect(401);
  });

  it('expires and reconciles approvals, never executes approved calls, and applies retention', async () => {
    const { app, logger } = buildTestApp(db, {
      MAINTENANCE_TOKEN: TOKEN,
      AUDIT_RETENTION_DAYS: '30',
    });
    const [agent, server, admin] = await Promise.all([
      createAgent(db),
      createServer(db),
      createAdmin(db),
    ]);
    const refs = { agentId: agent.id, serverId: server.id };
    const now = Date.now();
    const overdue = await createApproval(db, refs, {
      createdAt: new Date(now - 2 * HOUR_MS),
      expiresAt: new Date(now - HOUR_MS),
    });
    const approved = await createApproval(db, refs, {
      status: 'APPROVED',
      decidedAt: new Date(),
      decidedById: admin.id,
    });
    const stale = await createApproval(db, refs, {
      createdAt: new Date(now - 3 * HOUR_MS),
      status: 'APPROVED',
      decidedAt: new Date(now - 2 * HOUR_MS),
      decidedById: admin.id,
    });
    await db.$executeRaw`UPDATE "ApprovalRequest" SET "status" = 'EXECUTING',
      "claimedAt" = now() - interval '1 hour', "executionId" = gen_random_uuid()
      WHERE "id" = ${stale.id}::uuid`;
    await db.auditLog.createMany({
      data: [
        { eventType: 'TOOL_CALL', source: 'GATEWAY', createdAt: new Date(now - 40 * DAY_MS) },
        { eventType: 'TOOL_CALL', source: 'GATEWAY', createdAt: new Date(now - 31 * DAY_MS) },
        { eventType: 'TOOL_CALL', source: 'GATEWAY', createdAt: new Date(now - 29 * DAY_MS) },
      ],
    });

    const res = await run(app, TOKEN).expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      expiredApprovals: 1,
      interruptedExecutions: 1,
      auditEntriesDeleted: 2,
    });

    const byId = async (id: string) => db.approvalRequest.findUniqueOrThrow({ where: { id } });
    expect((await byId(overdue.id)).status).toBe('EXPIRED');
    const stillApproved = await byId(approved.id);
    expect(stillApproved.status).toBe('APPROVED');
    expect(stillApproved.claimedAt).toBeNull();
    expect(stillApproved.executionId).toBeNull();
    expect(await byId(stale.id)).toMatchObject({
      status: 'FAILED',
      executionOutcome: 'OUTCOME_UNKNOWN',
    });
    // Retention kept the recent entry and the audit entries the sweep wrote.
    const remaining = await db.auditLog.findMany({ select: { eventType: true } });
    expect(remaining.map((r) => r.eventType).sort()).toEqual([
      'APPROVAL_EXPIRED',
      'APPROVED_CALL_EXECUTED',
      'TOOL_CALL',
    ]);

    // Idempotent.
    expect((await run(app, TOKEN).expect(200)).body).toEqual({
      expiredApprovals: 0,
      interruptedExecutions: 0,
      auditEntriesDeleted: 0,
    });
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain(TOKEN);
  });

  it('keeps audit entries when no retention is configured', async () => {
    const { app } = buildTestApp(db, { MAINTENANCE_TOKEN: TOKEN });
    await db.auditLog.create({
      data: {
        eventType: 'TOOL_CALL',
        source: 'GATEWAY',
        createdAt: new Date(Date.now() - 3650 * DAY_MS),
      },
    });
    const res = await run(app, TOKEN).expect(200);
    expect((res.body as { auditEntriesDeleted: unknown }).auditEntriesDeleted).toBeNull();
    expect(await db.auditLog.count()).toBe(1);
  });
});
