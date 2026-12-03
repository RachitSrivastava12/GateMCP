import type { Database } from '../db/client.js';
import type { PolicyAction, Prisma } from '../generated/prisma/client.js';
import type { ConcurrencyLimiter } from '../lib/concurrency.js';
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

export class EvaluationTimeout extends Error {
  override readonly name = 'EvaluationTimeout';
}

export interface SnapshotOptions {
  /**
   * Bounds how many snapshots run at once. Waiting for a permit counts
   * against the deadline. A permit is released only when the transaction
   * itself settles, never merely because the deadline passed: a timed-out
   * query keeps its database connection until PostgreSQL finishes or
   * cancels it, so it must keep counting against the limit until then.
   */
  limiter?: ConcurrencyLimiter | undefined;
}

/**
 * Runs read-only queries in one interactive REPEATABLE READ transaction, so
 * they observe a single consistent snapshot. (Prisma applies isolationLevel
 * to interactive transactions but, verified with the pg adapter, not to the
 * array form of $transaction.)
 *
 * The whole operation, including waiting for a limiter permit, is bounded
 * by EVALUATION_DEADLINE_MS: Prisma's transaction timeout does not reject
 * while a query is still pending, so the transaction is raced against the
 * deadline, and the caller gets an EvaluationTimeout. The abandoned
 * transaction is NOT assumed to be cancelled; it keeps running (and keeps
 * its permit) until it settles, and its later outcome is ignored.
 */
export async function readSnapshot<T>(
  db: Database,
  queries: (tx: Prisma.TransactionClient) => Promise<T>,
  options: SnapshotOptions = {},
): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new EvaluationTimeout('Authorization evaluation timed out');
      controller.abort(error);
      reject(error);
    }, EVALUATION_DEADLINE_MS);
  });

  const work = (async () => {
    const release = await options.limiter?.acquire(controller.signal);
    try {
      return await db.$transaction(queries, {
        isolationLevel: 'RepeatableRead',
        maxWait: 2_000,
        timeout: EVALUATION_DEADLINE_MS,
      });
    } finally {
      release?.();
    }
  })();
  // If the deadline wins, a later rejection of the work is ignored.
  work.catch(() => undefined);
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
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
 * The three reads run in one REPEATABLE READ transaction (readSnapshot) so
 * they observe a single consistent snapshot. A decision is only valid at the
 * moment it is made; callers must re-evaluate immediately before executing a
 * call. When the limiter is saturated or the deadline passes, the result is
 * DENY with EVALUATION_FAILED.
 */
export async function authorizeToolCall(
  db: Database,
  logger: Logger,
  request: AuthorizationRequest,
  options: SnapshotOptions = {},
): Promise<AuthorizationDecision> {
  if (
    !UUID_PATTERN.test(request.agentId) ||
    !UUID_PATTERN.test(request.serverId) ||
    !TOOL_NAME_PATTERN.test(request.toolName)
  ) {
    return decision('INVALID_REQUEST', 'DENY');
  }

  try {
    // Sequential: queries in one transaction share one connection, and pg
    // deprecates issuing a query while another is still running on it.
    const { agent, server, policies } = await readSnapshot(
      db,
      async (tx) => ({
        agent: await tx.agent.findUnique({
          where: { id: request.agentId },
          select: { name: true, status: true },
        }),
        server: await tx.mcpServer.findUnique({
          where: { id: request.serverId },
          select: { name: true, status: true },
        }),
        policies: await tx.toolPolicy.findMany({
          where: {
            agentId: request.agentId,
            serverId: request.serverId,
            toolName: { in: [request.toolName, ANY_TOOL] },
          },
          select: { id: true, toolName: true, action: true },
        }),
      }),
      options,
    );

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
