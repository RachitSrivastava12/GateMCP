import type { Database } from '../db/client.js';
import type { PolicyAction } from '../generated/prisma/client.js';
import { serializeError, type Logger } from '../lib/logger.js';

/** The wildcard policy tool name: every tool on the server. */
export const ANY_TOOL = '*';

/**
 * Exact upstream tool names a policy (or a tool call) may refer to. Matches
 * the MCP naming guidance (1-128 of A-Z a-z 0-9 _ - .). Names are compared
 * exactly and case-sensitively; nothing is inferred from them.
 */
export const TOOL_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Upper bound on one evaluation. Prisma's transaction timeout does not reject
 * while a query is still pending, so evaluation is raced against this deadline
 * and denied if it is exceeded.
 */
export const EVALUATION_DEADLINE_MS = 5_000;

class EvaluationTimeout extends Error {
  override readonly name = 'EvaluationTimeout';
}

function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new EvaluationTimeout('Authorization evaluation timed out'));
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    clearTimeout(timer);
  });
}

/** Machine-readable decision codes (fit AuditLog.decisionReason). */
export type DecisionCode =
  | 'ALLOWED_BY_POLICY'
  | 'APPROVAL_REQUIRED_BY_POLICY'
  | 'DENIED_BY_POLICY'
  | 'NO_MATCHING_POLICY'
  | 'AGENT_NOT_FOUND'
  | 'AGENT_DISABLED'
  | 'SERVER_NOT_FOUND'
  | 'SERVER_DISABLED'
  | 'INVALID_REQUEST'
  | 'EVALUATION_FAILED';

const REASONS: Record<DecisionCode, string> = {
  ALLOWED_BY_POLICY: 'A policy allows this tool',
  APPROVAL_REQUIRED_BY_POLICY: 'A policy requires human approval for this tool',
  DENIED_BY_POLICY: 'A policy denies this tool',
  NO_MATCHING_POLICY: 'No policy grants access to this tool (default deny)',
  AGENT_NOT_FOUND: 'The agent does not exist',
  AGENT_DISABLED: 'The agent is disabled',
  SERVER_NOT_FOUND: 'The MCP server does not exist',
  SERVER_DISABLED: 'The MCP server is disabled',
  INVALID_REQUEST: 'The agent, server or tool identifier is invalid',
  EVALUATION_FAILED: 'Authorization could not be evaluated; access denied',
};

export interface AuthorizationRequest {
  agentId: string;
  serverId: string;
  /** Exact upstream tool name (not the gateway's namespaced name). */
  toolName: string;
}

export interface AuthorizationDecision {
  /** ALLOW only when the call may proceed immediately. */
  action: PolicyAction;
  code: DecisionCode;
  reason: string;
  /** The policy that determined the outcome, when one did. */
  policyId: string | null;
  /** Tool name of that policy: the exact name or "*". */
  matchedToolName: string | null;
  /** Name snapshots for audit records, when the records exist. */
  agentName: string | null;
  serverName: string | null;
}

export interface MatchingPolicy {
  id: string;
  toolName: string;
  action: PolicyAction;
}

/** Higher wins: DENY > REQUIRE_APPROVAL > ALLOW. */
const RESTRICTIVENESS: Record<PolicyAction, number> = {
  ALLOW: 0,
  REQUIRE_APPROVAL: 1,
  DENY: 2,
};

const CODE_FOR_ACTION: Record<PolicyAction, DecisionCode> = {
  ALLOW: 'ALLOWED_BY_POLICY',
  REQUIRE_APPROVAL: 'APPROVAL_REQUIRED_BY_POLICY',
  DENY: 'DENIED_BY_POLICY',
};

/**
 * Pure precedence rule. Of the policies that match the tool (its exact name
 * or "*"), the most restrictive one wins: DENY over REQUIRE_APPROVAL over
 * ALLOW, regardless of specificity. With none, the result is DENY. Ties are
 * broken by exact name before "*", then by id, so the reported policy is
 * deterministic.
 */
export function decideFromPolicies(
  policies: readonly MatchingPolicy[],
  toolName: string,
): { action: PolicyAction; code: DecisionCode; policy: MatchingPolicy | null } {
  const matching = policies.filter((p) => p.toolName === toolName || p.toolName === ANY_TOOL);
  let winner: MatchingPolicy | null = null;
  for (const policy of matching) {
    if (
      winner === null ||
      RESTRICTIVENESS[policy.action] > RESTRICTIVENESS[winner.action] ||
      (RESTRICTIVENESS[policy.action] === RESTRICTIVENESS[winner.action] &&
        rankTieBreak(policy, winner) < 0)
    ) {
      winner = policy;
    }
  }
  if (!winner) return { action: 'DENY', code: 'NO_MATCHING_POLICY', policy: null };
  return { action: winner.action, code: CODE_FOR_ACTION[winner.action], policy: winner };
}

function rankTieBreak(a: MatchingPolicy, b: MatchingPolicy): number {
  const exactA = a.toolName === ANY_TOOL ? 1 : 0;
  const exactB = b.toolName === ANY_TOOL ? 1 : 0;
  if (exactA !== exactB) return exactA - exactB;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function decision(
  code: DecisionCode,
  action: PolicyAction,
  extra: Partial<AuthorizationDecision> = {},
): AuthorizationDecision {
  return {
    action,
    code,
    reason: REASONS[code],
    policyId: null,
    matchedToolName: null,
    agentName: null,
    serverName: null,
    ...extra,
  };
}

/**
 * Decides whether an agent may call a tool on an MCP server. Deterministic
 * and based only on database state: agent and server status and the tool
 * policies. Nothing is cached, so every evaluation sees the latest policies.
 * Any failure (invalid input, database error) results in DENY.
 *
 * The three reads run in one REPEATABLE READ transaction so they observe a
 * single consistent snapshot. A decision is only valid at the moment it is
 * made; callers must re-evaluate immediately before executing a call.
 */
export async function authorizeToolCall(
  db: Database,
  logger: Logger,
  request: AuthorizationRequest,
): Promise<AuthorizationDecision> {
  if (
    !UUID_PATTERN.test(request.agentId) ||
    !UUID_PATTERN.test(request.serverId) ||
    !TOOL_NAME_PATTERN.test(request.toolName)
  ) {
    return decision('INVALID_REQUEST', 'DENY');
  }

  try {
    // An interactive transaction: Prisma applies isolationLevel to these but
    // (verified with the pg adapter) not to the array form of $transaction.
    const transaction = db.$transaction(
      (tx) =>
        Promise.all([
          tx.agent.findUnique({
            where: { id: request.agentId },
            select: { name: true, status: true },
          }),
          tx.mcpServer.findUnique({
            where: { id: request.serverId },
            select: { name: true, status: true },
          }),
          tx.toolPolicy.findMany({
            where: {
              agentId: request.agentId,
              serverId: request.serverId,
              toolName: { in: [request.toolName, ANY_TOOL] },
            },
            select: { id: true, toolName: true, action: true },
          }),
        ]),
      { isolationLevel: 'RepeatableRead', maxWait: 2_000, timeout: EVALUATION_DEADLINE_MS },
    );
    // If the deadline wins, a later rejection of the transaction is ignored.
    transaction.catch(() => undefined);
    const [agent, server, policies] = await withDeadline(transaction, EVALUATION_DEADLINE_MS);

    const names = { agentName: agent?.name ?? null, serverName: server?.name ?? null };
    if (!agent) return decision('AGENT_NOT_FOUND', 'DENY', names);
    if (agent.status !== 'ACTIVE') return decision('AGENT_DISABLED', 'DENY', names);
    if (!server) return decision('SERVER_NOT_FOUND', 'DENY', names);
    if (server.status !== 'ACTIVE') return decision('SERVER_DISABLED', 'DENY', names);

    const result = decideFromPolicies(policies, request.toolName);
    return decision(result.code, result.action, {
      ...names,
      policyId: result.policy?.id ?? null,
      matchedToolName: result.policy?.toolName ?? null,
    });
  } catch (error) {
    try {
      logger.error('Authorization evaluation failed; denying', {
        agentId: request.agentId,
        serverId: request.serverId,
        ...serializeError(error),
      });
    } catch {
      // Logging must never turn a denial into an exception.
    }
    return decision('EVALUATION_FAILED', 'DENY');
  }
}
