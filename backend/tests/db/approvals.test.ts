import { describe, expect, it } from 'vitest';
import { hashArguments } from '../../src/lib/canonicalJson.js';
import { HOUR_MS, createAdmin, createAgent, createApproval, createServer } from './factories.js';
import { useTestDatabase } from './testDatabase.js';

const db = useTestDatabase();

async function setup() {
  const [agent, server, admin] = await Promise.all([
    createAgent(db),
    createServer(db),
    createAdmin(db),
  ]);
  return { agent, server, admin, refs: { agentId: agent.id, serverId: server.id } };
}

/** The atomic claim the execution pipeline will use: only an unexpired APPROVED row matches. */
function claim(id: string) {
  return db.approvalRequest.updateMany({
    where: { id, status: 'APPROVED', expiresAt: { gt: new Date() } },
    data: { status: 'EXECUTING', claimedAt: new Date() },
  });
}

function approve(id: string, adminId: string) {
  return db.approvalRequest.update({
    where: { id },
    data: { status: 'APPROVED', decidedAt: new Date(), decidedById: adminId },
  });
}

describe('ApprovalRequest creation', () => {
  it('starts PENDING and stores the exact arguments and their hash', async () => {
    const { refs } = await setup();
    const args = { customerId: 'cus_042', fields: { email: 'new@example.test' } };
    const approval = await createApproval(db, refs, {
      arguments: args,
      argumentsHash: hashArguments(args),
    });
    expect(approval.status).toBe('PENDING');
    expect(approval.arguments).toEqual(args);
    expect(approval.argumentsHash).toBe(hashArguments(args));
  });

  it('requires arguments to be a JSON object', async () => {
    const { refs } = await setup();
    await expect(createApproval(db, refs, { arguments: ['not', 'an', 'object'] })).rejects.toThrow(
      /ApprovalRequest_arguments_object_check/,
    );
  });

  it('requires a SHA-256 hex arguments hash', async () => {
    const { refs } = await setup();
    await expect(createApproval(db, refs, { argumentsHash: 'abc' })).rejects.toThrow(
      /ApprovalRequest_argumentsHash_format_check/,
    );
  });

  it('requires expiry after creation', async () => {
    const { refs } = await setup();
    await expect(
      createApproval(db, refs, { expiresAt: new Date(Date.now() - 1000) }),
    ).rejects.toThrow(/ApprovalRequest_expiry_after_creation_check/);
  });

  it('rejects wildcard tool names', async () => {
    const { refs } = await setup();
    await expect(createApproval(db, refs, { toolName: '*' })).rejects.toThrow(
      /ApprovalRequest_toolName_format_check/,
    );
  });

  it('refuses to start in a non-PENDING state without decision fields', async () => {
    const { refs } = await setup();
    await expect(createApproval(db, refs, { status: 'APPROVED' })).rejects.toThrow(
      /ApprovalRequest_lifecycle_check/,
    );
  });
});

describe('ApprovalRequest binding immutability', () => {
  it.each([
    ['arguments', { arguments: { customerId: 'cus_999' } }],
    ['argumentsHash', { argumentsHash: 'f'.repeat(64) }],
    ['toolName', { toolName: 'delete_customer' }],
    ['expiresAt', { expiresAt: new Date(Date.now() + 10 * HOUR_MS) }],
  ])('rejects changes to %s', async (_field, data) => {
    const { refs } = await setup();
    const approval = await createApproval(db, refs);
    await expect(db.approvalRequest.update({ where: { id: approval.id }, data })).rejects.toThrow(
      /binding fields are immutable/,
    );
  });

  it('rejects moving the request to another agent or server', async () => {
    const { refs } = await setup();
    const [otherAgent, otherServer] = await Promise.all([createAgent(db), createServer(db)]);
    const approval = await createApproval(db, refs);
    await expect(
      db.approvalRequest.update({ where: { id: approval.id }, data: { agentId: otherAgent.id } }),
    ).rejects.toThrow(/binding fields are immutable/);
    await expect(
      db.approvalRequest.update({ where: { id: approval.id }, data: { serverId: otherServer.id } }),
    ).rejects.toThrow(/binding fields are immutable/);
  });
});

describe('ApprovalRequest lifecycle', () => {
  it('follows PENDING -> APPROVED -> EXECUTING -> EXECUTED', async () => {
    const { refs, admin } = await setup();
    const approval = await createApproval(db, refs);
    await approve(approval.id, admin.id);
    expect((await claim(approval.id)).count).toBe(1);
    const done = await db.approvalRequest.update({
      where: { id: approval.id },
      data: { status: 'EXECUTED', completedAt: new Date(), result: { ok: true } },
    });
    expect(done.status).toBe('EXECUTED');
  });

  it.each([
    ['PENDING', 'EXECUTING'],
    ['PENDING', 'EXECUTED'],
    ['PENDING', 'FAILED'],
  ] as const)('rejects %s -> %s', async (_from, to) => {
    const { refs } = await setup();
    const approval = await createApproval(db, refs);
    await expect(
      db.approvalRequest.update({
        where: { id: approval.id },
        data: { status: to, decidedAt: new Date(), claimedAt: new Date(), completedAt: new Date() },
      }),
    ).rejects.toThrow(/invalid approval status transition/);
  });

  it('never allows a terminal request to be re-approved or re-claimed', async () => {
    const { refs, admin } = await setup();

    const rejected = await createApproval(db, refs);
    await db.approvalRequest.update({
      where: { id: rejected.id },
      data: { status: 'REJECTED', decidedAt: new Date(), decidedById: admin.id },
    });
    await expect(
      db.approvalRequest.update({ where: { id: rejected.id }, data: { status: 'APPROVED' } }),
    ).rejects.toThrow(/invalid approval status transition from REJECTED to APPROVED/);

    const executed = await createApproval(db, refs);
    await approve(executed.id, admin.id);
    await claim(executed.id);
    await db.approvalRequest.update({
      where: { id: executed.id },
      data: { status: 'FAILED', completedAt: new Date(), errorMessage: 'Upstream timed out' },
    });
    for (const status of ['APPROVED', 'EXECUTING', 'PENDING'] as const) {
      await expect(
        db.approvalRequest.update({ where: { id: executed.id }, data: { status } }),
      ).rejects.toThrow(/invalid approval status transition/);
    }
    expect((await claim(executed.id)).count).toBe(0);
  });

  it('refuses approval and claiming after expiry, judged by the database clock', async () => {
    const { refs, admin } = await setup();
    const now = Date.now();
    const expired = await createApproval(db, refs, {
      createdAt: new Date(now - 2 * HOUR_MS),
      expiresAt: new Date(now - HOUR_MS),
    });
    await expect(approve(expired.id, admin.id)).rejects.toThrow(/approval request has expired/);

    // Expiring a pending request is allowed.
    const marked = await db.approvalRequest.update({
      where: { id: expired.id },
      data: { status: 'EXPIRED' },
    });
    expect(marked.status).toBe('EXPIRED');
  });

  it('blocks claiming an approved request whose expiry has passed, even via raw SQL', async () => {
    const { refs, admin } = await setup();
    const approval = await createApproval(db, refs, {
      expiresAt: new Date(Date.now() + 1500),
    });
    await approve(approval.id, admin.id);
    await new Promise((resolve) => setTimeout(resolve, 1600));
    // Bypasses the application-level expiresAt filter to prove the trigger enforces expiry.
    await expect(
      db.$executeRaw`UPDATE "ApprovalRequest" SET "status" = 'EXECUTING', "claimedAt" = now() WHERE "id" = ${approval.id}::uuid`,
    ).rejects.toThrow(/approval request has expired/);
  });

  it('refuses marking a request EXPIRED before its expiry', async () => {
    const { refs } = await setup();
    const approval = await createApproval(db, refs);
    await expect(
      db.approvalRequest.update({ where: { id: approval.id }, data: { status: 'EXPIRED' } }),
    ).rejects.toThrow(/has not expired yet/);
  });

  it('makes the key, server-configuration and schema bindings and the execution id immutable', async () => {
    const { refs, admin } = await setup();
    const hash = (c: string) => c.repeat(64);
    const approval = await createApproval(db, refs, {
      agentKeyHash: hash('a'),
      serverConfigHash: hash('b'),
      toolSchemaHash: hash('c'),
    });
    for (const field of ['agentKeyHash', 'serverConfigHash', 'toolSchemaHash'] as const) {
      await expect(
        db.approvalRequest.update({ where: { id: approval.id }, data: { [field]: hash('d') } }),
      ).rejects.toThrow(/binding fields are immutable/);
    }
    await approve(approval.id, admin.id);
    await db.$executeRaw`UPDATE "ApprovalRequest" SET "status" = 'EXECUTING', "claimedAt" = now(),
      "executionId" = gen_random_uuid() WHERE "id" = ${approval.id}::uuid`;
    await expect(
      db.$executeRaw`UPDATE "ApprovalRequest" SET "executionId" = gen_random_uuid() WHERE "id" = ${approval.id}::uuid`,
    ).rejects.toThrow(/claim is immutable/);
    // An outcome must match the final status.
    await expect(
      db.approvalRequest.update({
        where: { id: approval.id },
        data: { status: 'EXECUTED', completedAt: new Date(), executionOutcome: 'OUTCOME_UNKNOWN' },
      }),
    ).rejects.toThrow(/ApprovalRequest_execution_outcome_check/);
  });

  it('allows exactly one of many concurrent claims to succeed', async () => {
    const { refs, admin } = await setup();
    const approval = await createApproval(db, refs);
    await approve(approval.id, admin.id);

    const results = await Promise.all(Array.from({ length: 10 }, () => claim(approval.id)));
    const winners = results.filter((r) => r.count === 1).length;
    expect(winners).toBe(1);
    expect(results.reduce((sum, r) => sum + r.count, 0)).toBe(1);

    const row = await db.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
    expect(row.status).toBe('EXECUTING');
  });

  it('allows exactly one of many concurrent decisions to succeed', async () => {
    const { refs, admin } = await setup();
    const approval = await createApproval(db, refs);
    const decide = (status: 'APPROVED' | 'REJECTED') =>
      db.approvalRequest.updateMany({
        where: { id: approval.id, status: 'PENDING' },
        data: { status, decidedAt: new Date(), decidedById: admin.id },
      });
    const results = await Promise.all([
      decide('APPROVED'),
      decide('REJECTED'),
      decide('APPROVED'),
      decide('REJECTED'),
    ]);
    expect(results.reduce((sum, r) => sum + r.count, 0)).toBe(1);
  });

  it('makes decision, claim and outcome fields immutable once set', async () => {
    const { refs, admin } = await setup();
    const approval = await createApproval(db, refs);
    await db.approvalRequest.update({
      where: { id: approval.id },
      data: {
        status: 'APPROVED',
        decidedAt: new Date(),
        decidedById: admin.id,
        decisionNote: 'ok',
      },
    });
    await expect(
      db.approvalRequest.update({ where: { id: approval.id }, data: { decisionNote: 'edited' } }),
    ).rejects.toThrow(/decision is immutable/);

    await claim(approval.id);
    await expect(
      db.approvalRequest.update({ where: { id: approval.id }, data: { claimedAt: new Date() } }),
    ).rejects.toThrow(/claim is immutable/);

    await db.approvalRequest.update({
      where: { id: approval.id },
      data: { status: 'EXECUTED', completedAt: new Date(), result: { ok: true } },
    });
    await expect(
      db.approvalRequest.update({ where: { id: approval.id }, data: { result: { ok: false } } }),
    ).rejects.toThrow(/outcome is immutable/);
  });

  it('keeps the decision when the deciding admin is deleted', async () => {
    const { refs, admin } = await setup();
    const approval = await createApproval(db, refs);
    await approve(approval.id, admin.id);
    await db.admin.delete({ where: { id: admin.id } });

    const row = await db.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
    expect(row.status).toBe('APPROVED');
    expect(row.decidedById).toBeNull();
    expect(row.decidedAt).not.toBeNull();
  });

  it('is removed with its agent, so no orphaned request can be executed', async () => {
    const { refs, agent } = await setup();
    await createApproval(db, refs);
    await db.agent.delete({ where: { id: agent.id } });
    expect(await db.approvalRequest.count()).toBe(0);
  });
});
