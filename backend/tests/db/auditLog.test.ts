import { describe, expect, it } from 'vitest';
import { hashArguments } from '../../src/lib/canonicalJson.js';
import { createAdmin, createAgent, createApproval, createServer } from './factories.js';
import { useTestDatabase } from './testDatabase.js';

const db = useTestDatabase();

async function createLinkedLog() {
  const [agent, server, admin] = await Promise.all([
    createAgent(db, { name: 'billing-bot' }),
    createServer(db, { name: 'Billing', namespace: 'billing' }),
    createAdmin(db),
  ]);
  const approval = await createApproval(db, { agentId: agent.id, serverId: server.id });
  const log = await db.auditLog.create({
    data: {
      eventType: 'APPROVAL_REQUESTED',
      source: 'GATEWAY',
      agentId: agent.id,
      agentName: agent.name,
      serverId: server.id,
      serverName: server.name,
      toolName: 'update_customer',
      approvalRequestId: approval.id,
      adminId: admin.id,
      policyDecision: 'REQUIRE_APPROVAL',
      decisionReason: 'POLICY_MATCH',
      argumentsHash: hashArguments({ customerId: 'cus_001' }),
      latencyMs: 12,
    },
  });
  return { agent, server, admin, approval, log };
}

describe('AuditLog', () => {
  it('records events with defaults', async () => {
    const { log } = await createLinkedLog();
    expect(log.executionStatus).toBe('NOT_EXECUTED');
    expect(log.createdAt).toBeInstanceOf(Date);
  });

  it('is append-only', async () => {
    const { log } = await createLinkedLog();
    for (const data of [
      { executionStatus: 'SUCCEEDED' as const },
      { errorMessage: 'rewritten' },
      { agentName: 'someone-else' },
      { createdAt: new Date(0) },
    ]) {
      await expect(db.auditLog.update({ where: { id: log.id }, data })).rejects.toThrow(
        /append-only/,
      );
    }
  });

  it('does not allow references to be re-pointed', async () => {
    const { log } = await createLinkedLog();
    const other = await createAgent(db);
    await expect(
      db.auditLog.update({ where: { id: log.id }, data: { agentId: other.id } }),
    ).rejects.toThrow(/append-only/);
  });

  it('survives disabling the agent and server unchanged', async () => {
    const { log, agent, server } = await createLinkedLog();
    await db.agent.update({ where: { id: agent.id }, data: { status: 'DISABLED' } });
    await db.mcpServer.update({ where: { id: server.id }, data: { status: 'DISABLED' } });
    expect(await db.auditLog.findUniqueOrThrow({ where: { id: log.id } })).toEqual(log);
  });

  it('preserves history with name snapshots when referenced records are deleted', async () => {
    const { log, agent, server, admin } = await createLinkedLog();
    // Deleting the agent also cascades to its approval request.
    await db.agent.delete({ where: { id: agent.id } });
    await db.mcpServer.delete({ where: { id: server.id } });
    await db.admin.delete({ where: { id: admin.id } });

    const row = await db.auditLog.findUniqueOrThrow({ where: { id: log.id } });
    expect(row).toMatchObject({
      agentId: null,
      serverId: null,
      approvalRequestId: null,
      adminId: null,
      agentName: 'billing-bot',
      serverName: 'Billing',
      toolName: 'update_customer',
      policyDecision: 'REQUIRE_APPROVAL',
      argumentsHash: log.argumentsHash,
      createdAt: log.createdAt,
    });
  });

  it('rejects negative latency and malformed hashes', async () => {
    await expect(
      db.auditLog.create({ data: { eventType: 'TOOL_CALL', source: 'GATEWAY', latencyMs: -1 } }),
    ).rejects.toThrow(/AuditLog_latency_non_negative_check/);
    await expect(
      db.auditLog.create({
        data: { eventType: 'TOOL_CALL', source: 'GATEWAY', argumentsHash: 'plaintext args' },
      }),
    ).rejects.toThrow();
  });

  it('has no columns that could hold raw arguments, results, headers or credentials', async () => {
    const columns = await db.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'AuditLog'
      ORDER BY column_name`;
    // If this list changes, review the new column for secret exposure first.
    expect(columns.map((c) => c.column_name)).toEqual(
      [
        // ADMIN_ACTION name (e.g. agent.create) and the affected record id.
        'action',
        'adminId',
        'agentId',
        'agentName',
        'approvalRequestId',
        'argumentsHash',
        'createdAt',
        'decisionReason',
        'errorCode',
        'errorMessage',
        'eventType',
        'executionStatus',
        'id',
        'latencyMs',
        'policyDecision',
        'serverId',
        'serverName',
        'source',
        'targetId',
        'toolName',
      ].sort(),
    );
  });

  it('bounds free-text error messages', async () => {
    await expect(
      db.auditLog.create({
        data: { eventType: 'TOOL_CALL', source: 'GATEWAY', errorMessage: 'x'.repeat(1001) },
      }),
    ).rejects.toThrow();
  });
});
