import { randomBytes, randomUUID } from 'node:crypto';
import type { Database } from '../../src/db/client.js';
import type { Prisma } from '../../src/generated/prisma/client.js';
import { hashArguments } from '../../src/lib/canonicalJson.js';
import { generateApiKey } from '../../src/security/apiKeys.js';

const unique = () => randomUUID().slice(0, 8);

export function createAdmin(db: Database, data: Partial<Prisma.AdminCreateInput> = {}) {
  return db.admin.create({
    data: { email: `admin-${unique()}@example.test`, passwordHash: 'not-a-real-hash', ...data },
  });
}

export function createAgent(db: Database, data: Partial<Prisma.AgentCreateInput> = {}) {
  const key = generateApiKey();
  return db.agent.create({
    data: {
      name: `agent-${unique()}`,
      apiKeyHash: key.hash,
      apiKeyPrefix: key.displayPrefix,
      ...data,
    },
  });
}

export function createServer(db: Database, data: Partial<Prisma.McpServerCreateInput> = {}) {
  const id = unique();
  return db.mcpServer.create({
    data: {
      name: `server-${id}`,
      namespace: `srv_${id.replace(/[^a-z0-9]/g, '')}`,
      url: 'https://mcp.example.test/mcp',
      ...data,
    },
  });
}

/** Fake ciphertext fields with valid AES-GCM sizes (content is irrelevant to the schema). */
export function encryptedCredentialFields() {
  return {
    credentialCiphertext: new Uint8Array(randomBytes(24)),
    credentialIv: new Uint8Array(randomBytes(12)),
    credentialAuthTag: new Uint8Array(randomBytes(16)),
    credentialKeyId: 'v1',
  };
}

export const HOUR_MS = 60 * 60 * 1000;

export function createApproval(
  db: Database,
  refs: { agentId: string; serverId: string },
  data: Partial<Prisma.ApprovalRequestUncheckedCreateInput> = {},
) {
  const args = { customerId: 'cus_001', fields: { tier: 'gold' } };
  return db.approvalRequest.create({
    data: {
      agentId: refs.agentId,
      serverId: refs.serverId,
      toolName: 'update_customer',
      arguments: args,
      argumentsHash: hashArguments(args),
      expiresAt: new Date(Date.now() + HOUR_MS),
      ...data,
    },
  });
}
