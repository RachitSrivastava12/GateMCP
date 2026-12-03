import { describe, expect, it } from 'vitest';
import {
  DEMO_AGENT_NAME,
  DEMO_POLICIES,
  DEMO_SERVER,
  seedDevelopmentData,
} from '../../src/db/seed.js';
import { hashApiKey } from '../../src/security/apiKeys.js';
import { useTestDatabase } from './testDatabase.js';

const db = useTestDatabase();

describe('seedDevelopmentData', () => {
  it('creates the demo server, agent and policies, storing only the key hash', async () => {
    const result = await seedDevelopmentData(db);
    expect(result.newAgentApiKey).toMatch(/^gmcp_/);
    const key = result.newAgentApiKey ?? '';

    const agent = await db.agent.findUniqueOrThrow({ where: { name: DEMO_AGENT_NAME } });
    expect(agent.apiKeyHash).toBe(hashApiKey(key));
    expect(key.startsWith(agent.apiKeyPrefix)).toBe(true);

    // The plaintext key must not appear anywhere in the agent table.
    const [{ hits } = { hits: -1n }] = await db.$queryRaw<{ hits: bigint }[]>`
      SELECT count(*) AS hits FROM "Agent" a WHERE strpos(row_to_json(a)::text, ${key}) > 0`;
    expect(hits).toBe(0n);

    const server = await db.mcpServer.findUniqueOrThrow({
      where: { namespace: DEMO_SERVER.namespace },
    });
    expect(server).toMatchObject({
      authType: 'NONE',
      credentialCiphertext: null,
      credentialIv: null,
      credentialAuthTag: null,
      credentialKeyId: null,
    });

    const policies = await db.toolPolicy.findMany({
      where: { agentId: agent.id, serverId: server.id },
    });
    expect(Object.fromEntries(policies.map((p) => [p.toolName, p.action]))).toEqual(
      Object.fromEntries(DEMO_POLICIES.map((p) => [p.toolName, p.action])),
    );
  });

  it('is idempotent and never rotates or re-reveals an existing key', async () => {
    const first = await seedDevelopmentData(db);
    const agentBefore = await db.agent.findUniqueOrThrow({ where: { name: DEMO_AGENT_NAME } });

    const second = await seedDevelopmentData(db);
    expect(second.newAgentApiKey).toBeNull();
    expect(second.agentId).toBe(first.agentId);
    expect(second.serverId).toBe(first.serverId);

    const agentAfter = await db.agent.findUniqueOrThrow({ where: { name: DEMO_AGENT_NAME } });
    expect(agentAfter.apiKeyHash).toBe(agentBefore.apiKeyHash);
    expect(await db.agent.count()).toBe(1);
    expect(await db.mcpServer.count()).toBe(1);
    expect(await db.toolPolicy.count()).toBe(DEMO_POLICIES.length);
  });

  it('creates no administrators, approvals or audit records', async () => {
    await seedDevelopmentData(db);
    expect(await db.admin.count()).toBe(0);
    expect(await db.approvalRequest.count()).toBe(0);
    expect(await db.auditLog.count()).toBe(0);
  });

  it('never changes an existing policy unless explicitly asked to', async () => {
    const first = await seedDevelopmentData(db);
    expect(first.differingPolicies).toEqual([]);
    const where = {
      agentId_serverId_toolName: {
        agentId: first.agentId,
        serverId: first.serverId,
        toolName: 'export_customers',
      },
    };
    await db.toolPolicy.update({ where, data: { action: 'ALLOW' } });

    const second = await seedDevelopmentData(db);
    expect(second.differingPolicies).toEqual([
      { toolName: 'export_customers', current: 'ALLOW', demo: 'DENY' },
    ]);
    expect((await db.toolPolicy.findUniqueOrThrow({ where })).action).toBe('ALLOW');

    await seedDevelopmentData(db, { updateDemoPolicies: true });
    expect((await db.toolPolicy.findUniqueOrThrow({ where })).action).toBe('DENY');
    expect(await db.toolPolicy.count()).toBe(DEMO_POLICIES.length);
  });
});
