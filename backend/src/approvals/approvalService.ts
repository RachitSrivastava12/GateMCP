import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Database } from '../db/client.js';
import type { ApprovalStatus, Prisma } from '../generated/prisma/client.js';
import { gatewayToolName } from '../gateway/toolNames.js';
import { HttpError } from '../lib/errors.js';
import { serializeError, type Logger } from '../lib/logger.js';
import { decodeCursor, encodeCursor } from '../lib/cursor.js';

/**
 * Approval request persistence. Every state change is a single conditional
 * UPDATE judged by the database clock (now()), so concurrent decisions,
 * claims and expiry sweeps cannot both succeed; the guard trigger enforces
 * the same rules again underneath.
 */

export const INTERRUPTED_MESSAGE =
  'The execution was interrupted before its outcome was recorded. The tool may or may not have run; it was not retried.';

/**
 * Marks overdue requests EXPIRED, and executions that never recorded an
 * outcome (the process stopped or the database was unreachable mid-call) as
 * FAILED with outcome OUTCOME_UNKNOWN. Each transition and its audit entry
 * are written by one statement, so they commit together.
 */
export interface SweepResult {
  expired: number;
  interrupted: number;
}

/**
 * Never executes anything: approved calls run only when their agent claims
 * them. Returns the number of rows changed, or null if the sweep failed.
 */
export async function sweepApprovals(
  db: Database,
  logger: Logger,
  staleExecutionMs: number,
): Promise<SweepResult | null> {
  try {
    const expired = await db.$executeRaw`
      WITH expired AS (
        UPDATE "ApprovalRequest"
        SET "status" = 'EXPIRED', "updatedAt" = now()
        WHERE "status" IN ('PENDING', 'APPROVED') AND "expiresAt" <= now()
        RETURNING "id", "agentId", "serverId", "toolName", "argumentsHash"
      )
      INSERT INTO "AuditLog" ("eventType", "source", "agentId", "agentName", "serverId",
        "serverName", "toolName", "approvalRequestId", "argumentsHash", "executionStatus")
      SELECT 'APPROVAL_EXPIRED', 'GATEWAY', e."agentId", a."name", e."serverId", s."name",
        e."toolName", e."id", e."argumentsHash", 'NOT_EXECUTED'
      FROM expired e
      LEFT JOIN "Agent" a ON a."id" = e."agentId"
      LEFT JOIN "McpServer" s ON s."id" = e."serverId"`;
    const interrupted = await db.$executeRaw`
      WITH stale AS (
        UPDATE "ApprovalRequest"
        SET "status" = 'FAILED', "completedAt" = now(), "executionOutcome" = 'OUTCOME_UNKNOWN',
            "errorCode" = 'EXECUTION_INTERRUPTED', "errorMessage" = ${INTERRUPTED_MESSAGE},
            "updatedAt" = now()
        WHERE "status" = 'EXECUTING'
          AND "claimedAt" <= now() - make_interval(secs => ${staleExecutionMs / 1000}::double precision)
        RETURNING "id", "agentId", "serverId", "toolName", "argumentsHash"
      )
      INSERT INTO "AuditLog" ("eventType", "source", "agentId", "agentName", "serverId",
        "serverName", "toolName", "approvalRequestId", "argumentsHash", "executionStatus",
        "errorCode", "errorMessage")
      SELECT 'APPROVED_CALL_EXECUTED', 'GATEWAY', e."agentId", a."name", e."serverId", s."name",
        e."toolName", e."id", e."argumentsHash", 'FAILED', 'EXECUTION_INTERRUPTED',
        ${INTERRUPTED_MESSAGE}
      FROM stale e
      LEFT JOIN "Agent" a ON a."id" = e."agentId"
      LEFT JOIN "McpServer" s ON s."id" = e."serverId"`;
    return { expired, interrupted };
  } catch (error) {
    // Reads still treat an overdue request as expired: every transition
    // re-checks expiresAt against now().
    logger.warn('Approval sweep failed', serializeError(error));
    return null;
  }
}

const listSelect = {
  id: true,
  status: true,
  toolName: true,
  argumentsHash: true,
  expiresAt: true,
  createdAt: true,
  decidedAt: true,
  decisionNote: true,
  claimedAt: true,
  completedAt: true,
  executionOutcome: true,
  errorCode: true,
  errorMessage: true,
  agent: { select: { id: true, name: true } },
  server: { select: { id: true, name: true, namespace: true } },
  decidedBy: { select: { id: true, email: true } },
} as const satisfies Prisma.ApprovalRequestSelect;

const detailSelect = {
  ...listSelect,
  arguments: true,
  result: true,
  agentKeyHash: true,
  serverConfigHash: true,
  toolSchemaHash: true,
  executionId: true,
} as const satisfies Prisma.ApprovalRequestSelect;

type ListRow = Prisma.ApprovalRequestGetPayload<{ select: typeof listSelect }>;
type DetailRow = Prisma.ApprovalRequestGetPayload<{ select: typeof detailSelect }>;

function toListView(row: ListRow) {
  return { ...row, gatewayToolName: gatewayToolName(row.server.namespace, row.toolName) };
}

function toDetailView(row: DetailRow) {
  const { agentKeyHash, serverConfigHash, toolSchemaHash, ...rest } = row;
  return {
    ...toListView(rest),
    // Hashes identify the binding; the key hash itself is never returned.
    binding: {
      boundToAgentKey: agentKeyHash !== null,
      serverConfigHash,
      toolSchemaHash,
      executable: agentKeyHash !== null && serverConfigHash !== null && toolSchemaHash !== null,
    },
  };
}

export type ApprovalListView = ReturnType<typeof toListView>;
export type ApprovalDetailView = ReturnType<typeof toDetailView>;

export interface ApprovalFilter {
  status?: ApprovalStatus | undefined;
  agentId?: string | undefined;
  serverId?: string | undefined;
  limit: number;
  cursor?: string | undefined;
}

/** Newest first, keyset-paginated on (createdAt, id). */
export async function listApprovals(
  db: Database,
  filter: ApprovalFilter,
): Promise<{ approvals: ApprovalListView[]; nextCursor: string | null }> {
  const after = filter.cursor ? decodeCursor(filter.cursor) : null;
  const rows = await db.approvalRequest.findMany({
    where: {
      ...(filter.status && { status: filter.status }),
      ...(filter.agentId && { agentId: filter.agentId }),
      ...(filter.serverId && { serverId: filter.serverId }),
      ...(after && {
        OR: [
          { createdAt: { lt: after.createdAt } },
          { createdAt: after.createdAt, id: { gt: after.id } },
        ],
      }),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    take: filter.limit + 1,
    select: listSelect,
  });
  const page = rows.slice(0, filter.limit);
  const last = page.at(-1);
  return {
    approvals: page.map(toListView),
    nextCursor: rows.length > filter.limit && last ? encodeCursor(last.createdAt, last.id) : null,
  };
}

const notFound = () => new HttpError(404, 'APPROVAL_NOT_FOUND', 'Approval request not found');

export async function getApproval(db: Database, id: string): Promise<ApprovalDetailView> {
  const row = await db.approvalRequest.findUnique({ where: { id }, select: detailSelect });
  if (!row) throw notFound();
  return toDetailView(row);
}

/** The 409 for a request that is not in the state an operation needs. */
export function approvalStateError(status: ApprovalStatus, expired: boolean): HttpError {
  if (expired || status === 'EXPIRED') {
    return HttpError.conflict('The approval request has expired', 'APPROVAL_EXPIRED');
  }
  switch (status) {
    case 'PENDING':
      return HttpError.conflict('The approval request has not been approved', 'APPROVAL_PENDING');
    case 'REJECTED':
      return HttpError.conflict('The approval request was rejected', 'APPROVAL_REJECTED');
    case 'APPROVED':
      return HttpError.conflict('The approval request was already approved', 'APPROVAL_DECIDED');
    default:
      // EXECUTING, EXECUTED, FAILED: the single execution was already claimed.
      return HttpError.conflict(
        'The approved call was already executed or claimed; it can run at most once',
        'APPROVAL_ALREADY_EXECUTED',
      );
  }
}

/** Re-reads a request after a conditional update matched nothing, and explains why. */
export async function explainApprovalMiss(
  db: Database,
  id: string,
  agentId?: string,
): Promise<HttpError> {
  const [row] = await db.$queryRaw<{ status: ApprovalStatus; expired: boolean }[]>`
    SELECT "status", "expiresAt" <= now() AS "expired" FROM "ApprovalRequest"
    WHERE "id" = ${id}::uuid AND (${agentId ?? null}::uuid IS NULL OR "agentId" = ${agentId ?? null}::uuid)`;
  if (!row) return notFound();
  const final = !['PENDING', 'APPROVED'].includes(row.status);
  return approvalStateError(row.status, row.expired && !final);
}

/**
 * Approves or rejects a PENDING, unexpired request. The decision and its
 * audit entry are one statement: both are recorded or neither is. When
 * `argumentsHash` is given, the decision applies only if it still matches,
 * so an administrator never approves arguments other than those reviewed.
 */
export async function decideApproval(
  db: Database,
  input: {
    id: string;
    adminId: string;
    decision: 'APPROVED' | 'REJECTED';
    note?: string | undefined;
    argumentsHash?: string | undefined;
  },
): Promise<ApprovalDetailView> {
  const eventType = input.decision === 'APPROVED' ? 'APPROVAL_APPROVED' : 'APPROVAL_REJECTED';
  const decided = await db.$queryRaw<{ id: string }[]>`
    WITH decided AS (
      UPDATE "ApprovalRequest"
      SET "status" = ${input.decision}::"ApprovalStatus", "decidedById" = ${input.adminId}::uuid,
          "decidedAt" = now(), "decisionNote" = ${input.note ?? null}, "updatedAt" = now()
      WHERE "id" = ${input.id}::uuid AND "status" = 'PENDING' AND "expiresAt" > now()
        AND (${input.argumentsHash ?? null}::text IS NULL OR "argumentsHash" = ${input.argumentsHash ?? null})
      RETURNING "id", "agentId", "serverId", "toolName", "argumentsHash"
    )
    INSERT INTO "AuditLog" ("eventType", "source", "adminId", "agentId", "agentName", "serverId",
      "serverName", "toolName", "approvalRequestId", "argumentsHash", "executionStatus")
    SELECT ${eventType}::"AuditEventType", 'DASHBOARD', ${input.adminId}::uuid, d."agentId", a."name",
      d."serverId", s."name", d."toolName", d."id", d."argumentsHash", 'NOT_EXECUTED'
    FROM decided d
    LEFT JOIN "Agent" a ON a."id" = d."agentId"
    LEFT JOIN "McpServer" s ON s."id" = d."serverId"
    RETURNING "approvalRequestId" AS "id"`;
  if (decided.length === 0) {
    if (input.argumentsHash) {
      const row = await db.approvalRequest.findUnique({
        where: { id: input.id },
        select: { status: true, argumentsHash: true },
      });
      if (row?.status === 'PENDING' && row.argumentsHash !== input.argumentsHash) {
        throw HttpError.conflict(
          'The arguments differ from the ones reviewed; reload the request',
          'ARGUMENTS_MISMATCH',
        );
      }
    }
    throw await explainApprovalMiss(db, input.id);
  }
  return getApproval(db, input.id);
}

/**
 * Atomically claims an APPROVED, unexpired request for its one execution,
 * only for the owning agent presenting the key that made the request.
 * Returns the execution id, or null when the claim was lost (another
 * attempt, a concurrent expiry, or a state that cannot execute).
 */
export async function claimApproval(
  db: Database,
  input: { id: string; agentId: string; keyHash: string },
): Promise<string | null> {
  const rows = await db.$queryRaw<{ executionId: string }[]>`
    UPDATE "ApprovalRequest"
    SET "status" = 'EXECUTING', "claimedAt" = now(), "executionId" = gen_random_uuid(),
        "updatedAt" = now()
    WHERE "id" = ${input.id}::uuid AND "agentId" = ${input.agentId}::uuid
      AND "agentKeyHash" = ${input.keyHash} AND "status" = 'APPROVED' AND "expiresAt" > now()
    RETURNING "executionId"`;
  return rows[0]?.executionId ?? null;
}

export interface CompletedExecution {
  outcome: 'SUCCEEDED' | 'TOOL_ERROR' | 'NOT_EXECUTED' | 'OUTCOME_UNKNOWN';
  result?: Pick<CallToolResult, 'content' | 'structuredContent' | 'isError'> | undefined;
  code?: string | undefined;
  message?: string | undefined;
}

/**
 * Records the outcome of the claimed execution. Only the attempt holding
 * `executionId` can complete it, once. If the result cannot be stored as
 * JSONB (e.g. it contains NUL characters), the outcome is still recorded
 * without it. A failure here leaves the request EXECUTING; the sweep later
 * marks it OUTCOME_UNKNOWN. Returns whether the outcome was recorded.
 */
export async function completeApproval(
  db: Database,
  logger: Logger,
  id: string,
  executionId: string,
  done: CompletedExecution,
): Promise<boolean> {
  const status =
    done.outcome === 'SUCCEEDED' || done.outcome === 'TOOL_ERROR' ? 'EXECUTED' : 'FAILED';
  const write = (result: string | null, code: string | null, message: string | null) =>
    db.$executeRaw`
      UPDATE "ApprovalRequest"
      SET "status" = ${status}::"ApprovalStatus", "completedAt" = now(),
          "executionOutcome" = ${done.outcome}::"ApprovalExecutionOutcome",
          "result" = ${result}::jsonb, "errorCode" = ${code}, "errorMessage" = ${message},
          "updatedAt" = now()
      WHERE "id" = ${id}::uuid AND "executionId" = ${executionId}::uuid AND "status" = 'EXECUTING'`;
  const result = done.result
    ? JSON.stringify({
        content: done.result.content,
        ...(done.result.structuredContent !== undefined && {
          structuredContent: done.result.structuredContent,
        }),
        ...(done.result.isError !== undefined && { isError: done.result.isError }),
      })
    : null;
  try {
    try {
      return (await write(result, done.code ?? null, done.message?.slice(0, 1000) ?? null)) === 1;
    } catch (error) {
      if (result === null) throw error;
      logger.warn('Approved call result could not be stored; recording the outcome without it', {
        approvalRequestId: id,
        ...serializeError(error),
      });
      return (
        (await write(
          null,
          'RESULT_NOT_STORED',
          'The tool ran, but its result could not be stored.',
        )) === 1
      );
    }
  } catch (error) {
    logger.error('Failed to record approved call outcome', {
      approvalRequestId: id,
      ...serializeError(error),
    });
    return false;
  }
}

/** What an agent may see about its own request. */
export async function getAgentApproval(db: Database, id: string, agentId: string) {
  const row = await db.approvalRequest.findFirst({
    where: { id, agentId },
    select: {
      id: true,
      status: true,
      toolName: true,
      argumentsHash: true,
      expiresAt: true,
      createdAt: true,
      decidedAt: true,
      decisionNote: true,
      claimedAt: true,
      completedAt: true,
      executionOutcome: true,
      errorCode: true,
      errorMessage: true,
      result: true,
      server: { select: { namespace: true } },
    },
  });
  if (!row) throw notFound();
  const { server, toolName, ...rest } = row;
  return { ...rest, toolName: gatewayToolName(server.namespace, toolName) };
}

export async function listAgentApprovals(
  db: Database,
  agentId: string,
  status: ApprovalStatus | undefined,
) {
  const rows = await db.approvalRequest.findMany({
    where: { agentId, ...(status && { status }) },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    take: 50,
    select: {
      id: true,
      status: true,
      toolName: true,
      argumentsHash: true,
      expiresAt: true,
      createdAt: true,
      decidedAt: true,
      executionOutcome: true,
      server: { select: { namespace: true } },
    },
  });
  return rows.map(({ server, toolName, ...rest }) => ({
    ...rest,
    toolName: gatewayToolName(server.namespace, toolName),
  }));
}
