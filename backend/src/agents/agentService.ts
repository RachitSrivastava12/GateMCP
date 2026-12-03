import type { Database } from '../db/client.js';
import type { AgentStatus, Prisma } from '../generated/prisma/client.js';
import { HttpError } from '../lib/errors.js';
import { isPrismaError } from '../lib/prismaErrors.js';
import { generateApiKey } from '../security/apiKeys.js';

/** Fields that may leave the server. apiKeyHash is deliberately excluded. */
export const publicAgentSelect = {
  id: true,
  name: true,
  description: true,
  status: true,
  apiKeyPrefix: true,
  lastUsedAt: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.AgentSelect;

export type PublicAgent = Prisma.AgentGetPayload<{ select: typeof publicAgentSelect }>;

export interface AgentWithKey {
  agent: PublicAgent;
  /** Plaintext key; returned once and never stored. */
  apiKey: string;
}

const nameTaken = () =>
  HttpError.conflict('An agent with this name already exists', 'AGENT_NAME_TAKEN');
const notFound = () => HttpError.notFound('Agent not found');

export async function createAgent(
  db: Database,
  input: { name: string; description?: string | null | undefined },
): Promise<AgentWithKey> {
  const key = generateApiKey();
  try {
    const agent = await db.agent.create({
      data: {
        name: input.name,
        description: input.description ?? null,
        apiKeyHash: key.hash,
        apiKeyPrefix: key.displayPrefix,
      },
      select: publicAgentSelect,
    });
    return { agent, apiKey: key.key };
  } catch (error) {
    if (isPrismaError(error, 'P2002')) throw nameTaken();
    throw error;
  }
}

export function listAgents(db: Database, filter: { status?: AgentStatus | undefined }) {
  return db.agent.findMany({
    where: filter.status ? { status: filter.status } : {},
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    select: publicAgentSelect,
  });
}

export async function getAgent(db: Database, id: string): Promise<PublicAgent> {
  const agent = await db.agent.findUnique({ where: { id }, select: publicAgentSelect });
  if (!agent) throw notFound();
  return agent;
}

export async function updateAgent(
  db: Database,
  id: string,
  data: {
    name?: string | undefined;
    description?: string | null | undefined;
    status?: AgentStatus;
  },
): Promise<PublicAgent> {
  try {
    return await db.agent.update({ where: { id }, data, select: publicAgentSelect });
  } catch (error) {
    if (isPrismaError(error, 'P2025')) throw notFound();
    if (isPrismaError(error, 'P2002')) throw nameTaken();
    throw error;
  }
}

/**
 * Replaces the agent's key. The update is conditional on the hash read just
 * before it (optimistic concurrency), so of several concurrent rotations
 * exactly one succeeds and the key it returns is the one actually stored.
 * The previous key stops working as soon as the update commits.
 */
export async function rotateAgentKey(db: Database, id: string): Promise<AgentWithKey> {
  const current = await db.agent.findUnique({ where: { id }, select: { apiKeyHash: true } });
  if (!current) throw notFound();

  const key = generateApiKey();
  const { count } = await db.agent.updateMany({
    where: { id, apiKeyHash: current.apiKeyHash },
    data: { apiKeyHash: key.hash, apiKeyPrefix: key.displayPrefix },
  });
  if (count === 0) {
    const stillExists = await db.agent.count({ where: { id } });
    if (stillExists === 0) throw notFound();
    throw HttpError.conflict('The key was rotated concurrently; retry', 'ROTATION_CONFLICT');
  }
  return { agent: await getAgent(db, id), apiKey: key.key };
}

/**
 * Deletes an agent. Its tool policies and approval requests are removed by
 * foreign-key cascades; audit log entries are kept with the agent reference
 * cleared and the agent name snapshot intact.
 */
export async function deleteAgent(db: Database, id: string): Promise<void> {
  try {
    await db.agent.delete({ where: { id } });
  } catch (error) {
    if (isPrismaError(error, 'P2025')) throw notFound();
    throw error;
  }
}
