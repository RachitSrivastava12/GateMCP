import type { PolicyAction } from '../generated/prisma/client.js';
import { generateApiKey } from '../security/apiKeys.js';
import type { Database } from './client.js';

export const DEMO_SERVER = {
  name: 'Demo CRM',
  namespace: 'demo_crm',
  description: 'Bundled demo MCP server with synthetic customer data (development only).',
  url: 'http://127.0.0.1:4100/mcp',
} as const;

export const DEMO_AGENT_NAME = 'demo-agent';

export const DEMO_POLICIES: readonly { toolName: string; action: PolicyAction }[] = [
  { toolName: 'list_customers', action: 'ALLOW' },
  { toolName: 'get_customer', action: 'ALLOW' },
  { toolName: 'update_customer', action: 'REQUIRE_APPROVAL' },
  { toolName: 'export_customers', action: 'REQUIRE_APPROVAL' },
  { toolName: 'delete_customer', action: 'DENY' },
];

export interface SeedResult {
  serverId: string;
  agentId: string;
  /** Plaintext key, only when the agent was created by this run. */
  newAgentApiKey: string | null;
}

/**
 * Idempotently seeds development data: a demo MCP server record (no
 * credentials), a demo agent and its tool policies. An existing agent keeps its
 * key; the plaintext key is returned only when the agent is first created, and
 * only its hash is stored. No administrator is seeded: admins are created
 * through the bootstrap flow.
 */
export async function seedDevelopmentData(db: Database): Promise<SeedResult> {
  return db.$transaction(async (tx) => {
    const server = await tx.mcpServer.upsert({
      where: { namespace: DEMO_SERVER.namespace },
      create: { ...DEMO_SERVER, authType: 'NONE' },
      update: {},
    });

    let newAgentApiKey: string | null = null;
    let agent = await tx.agent.findUnique({ where: { name: DEMO_AGENT_NAME } });
    if (!agent) {
      const generated = generateApiKey();
      agent = await tx.agent.create({
        data: {
          name: DEMO_AGENT_NAME,
          description: 'Demo agent for the bundled Demo CRM server.',
          apiKeyHash: generated.hash,
          apiKeyPrefix: generated.displayPrefix,
        },
      });
      newAgentApiKey = generated.key;
    }

    for (const policy of DEMO_POLICIES) {
      await tx.toolPolicy.upsert({
        where: {
          agentId_serverId_toolName: {
            agentId: agent.id,
            serverId: server.id,
            toolName: policy.toolName,
          },
        },
        create: { agentId: agent.id, serverId: server.id, ...policy },
        update: { action: policy.action },
      });
    }

    return { serverId: server.id, agentId: agent.id, newAgentApiKey };
  });
}

export function assertSeedAllowed(nodeEnv: string | undefined): void {
  if (nodeEnv === 'production') {
    throw new Error('Refusing to seed development data when NODE_ENV=production');
  }
}
