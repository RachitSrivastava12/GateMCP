import type { Database } from '../db/client.js';
import type { PolicyAction, Prisma } from '../generated/prisma/client.js';
import { HttpError } from '../lib/errors.js';
import { isPrismaError } from '../lib/prismaErrors.js';

const publicPolicySelect = {
  id: true,
  agentId: true,
  serverId: true,
  toolName: true,
  action: true,
  createdAt: true,
  updatedAt: true,
  agent: { select: { name: true, status: true } },
  server: { select: { name: true, namespace: true, status: true } },
} as const satisfies Prisma.ToolPolicySelect;

export type PublicPolicy = Prisma.ToolPolicyGetPayload<{ select: typeof publicPolicySelect }>;

const notFound = () => HttpError.notFound('Policy not found');

/**
 * Creates a policy. The (agent, server, tool) triple is unique, so at most one
 * policy exists per exact tool name plus at most one "*" policy per agent and
 * server; a duplicate is refused with 409 rather than merged or overwritten.
 */
export async function createPolicy(
  db: Database,
  input: { agentId: string; serverId: string; toolName: string; action: PolicyAction },
): Promise<PublicPolicy> {
  const [agent, server] = await Promise.all([
    db.agent.count({ where: { id: input.agentId } }),
    db.mcpServer.count({ where: { id: input.serverId } }),
  ]);
  if (agent === 0) throw new HttpError(404, 'AGENT_NOT_FOUND', 'Agent not found');
  if (server === 0) throw new HttpError(404, 'SERVER_NOT_FOUND', 'MCP server not found');
  try {
    return await db.toolPolicy.create({ data: input, select: publicPolicySelect });
  } catch (error) {
    if (isPrismaError(error, 'P2002')) {
      throw HttpError.conflict(
        'A policy for this agent, server and tool already exists; update it instead',
        'POLICY_EXISTS',
      );
    }
    // The agent or server was deleted between the check and the insert.
    if (isPrismaError(error, 'P2003')) {
      throw HttpError.notFound('Agent or MCP server not found');
    }
    throw error;
  }
}

export function listPolicies(
  db: Database,
  filter: {
    agentId?: string | undefined;
    serverId?: string | undefined;
    toolName?: string | undefined;
    action?: PolicyAction | undefined;
  },
): Promise<PublicPolicy[]> {
  return db.toolPolicy.findMany({
    where: {
      ...(filter.agentId && { agentId: filter.agentId }),
      ...(filter.serverId && { serverId: filter.serverId }),
      ...(filter.toolName && { toolName: filter.toolName }),
      ...(filter.action && { action: filter.action }),
    },
    orderBy: [{ agentId: 'asc' }, { serverId: 'asc' }, { toolName: 'asc' }, { id: 'asc' }],
    select: publicPolicySelect,
  });
}

export async function getPolicy(db: Database, id: string): Promise<PublicPolicy> {
  const policy = await db.toolPolicy.findUnique({ where: { id }, select: publicPolicySelect });
  if (!policy) throw notFound();
  return policy;
}

export async function updatePolicy(
  db: Database,
  id: string,
  data: { action: PolicyAction },
): Promise<PublicPolicy> {
  try {
    return await db.toolPolicy.update({ where: { id }, data, select: publicPolicySelect });
  } catch (error) {
    if (isPrismaError(error, 'P2025')) throw notFound();
    throw error;
  }
}

export async function deletePolicy(db: Database, id: string): Promise<void> {
  try {
    await db.toolPolicy.delete({ where: { id } });
  } catch (error) {
    if (isPrismaError(error, 'P2025')) throw notFound();
    throw error;
  }
}
