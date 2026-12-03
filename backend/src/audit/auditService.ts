import { z } from 'zod';
import type { Database } from '../db/client.js';
import type { Prisma } from '../generated/prisma/client.js';
import { decodeCursor, encodeCursor } from '../lib/cursor.js';
import { serializeError, type Logger } from '../lib/logger.js';

// ─── Administrator actions ──────────────────────────────────────────────────

export type AdminAction =
  | 'auth.bootstrap'
  | 'auth.login'
  | 'agent.create'
  | 'agent.update'
  | 'agent.enable'
  | 'agent.disable'
  | 'agent.rotate_key'
  | 'agent.delete'
  | 'server.create'
  | 'server.update'
  | 'server.enable'
  | 'server.disable'
  | 'server.delete'
  | 'policy.create'
  | 'policy.update'
  | 'policy.delete';

export interface AdminActionEntry {
  adminId: string;
  action: AdminAction;
  /** Reference columns: only for records that still exist after the action. */
  agentId?: string | null;
  serverId?: string | null;
  agentName?: string | null;
  serverName?: string | null;
  toolName?: string | null;
  /** The affected record's id (always set; survives deletion of the record). */
  targetId?: string | null;
}

/**
 * Records an administrator management action. Best effort: the action has
 * already happened, so a failed audit write is logged and does not fail the
 * request. Never records secrets (keys, credentials, passwords).
 */
export async function recordAdminAction(
  db: Database,
  logger: Logger,
  entry: AdminActionEntry,
): Promise<void> {
  try {
    await db.auditLog.create({
      data: {
        eventType: 'ADMIN_ACTION',
        source: 'DASHBOARD',
        executionStatus: 'NOT_EXECUTED',
        adminId: entry.adminId,
        action: entry.action,
        agentId: entry.agentId ?? null,
        agentName: entry.agentName?.slice(0, 100) ?? null,
        serverId: entry.serverId ?? null,
        serverName: entry.serverName?.slice(0, 100) ?? null,
        toolName: entry.toolName ?? null,
        targetId: entry.targetId ?? null,
      },
    });
  } catch (error) {
    try {
      logger.error('Failed to write admin audit entry', {
        action: entry.action,
        ...serializeError(error),
      });
    } catch {
      // Logging must never fail the request.
    }
  }
}

// ─── Audit log queries ──────────────────────────────────────────────────────

const eventTypes = [
  'TOOL_CALL',
  'APPROVAL_REQUESTED',
  'APPROVAL_APPROVED',
  'APPROVAL_REJECTED',
  'APPROVAL_EXPIRED',
  'APPROVED_CALL_EXECUTED',
  'ADMIN_ACTION',
] as const;
const executionStatuses = ['NOT_EXECUTED', 'SUCCEEDED', 'FAILED', 'TIMED_OUT'] as const;

export const listAuditQuerySchema = z
  .strictObject({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().max(200).optional(),
    agentId: z.uuid('Must be a UUID').optional(),
    serverId: z.uuid('Must be a UUID').optional(),
    approvalRequestId: z.uuid('Must be a UUID').optional(),
    toolName: z.string().min(1).max(255).optional(),
    decision: z.enum(['ALLOW', 'DENY', 'REQUIRE_APPROVAL']).optional(),
    eventType: z.enum(eventTypes).optional(),
    executionStatus: z.enum(executionStatuses).optional(),
    source: z.enum(['GATEWAY', 'PLAYGROUND', 'DASHBOARD']).optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
  })
  .refine((q) => !q.from || !q.to || new Date(q.from) <= new Date(q.to), {
    error: '"from" must not be after "to"',
    path: ['from'],
  });

export type ListAuditQuery = z.infer<typeof listAuditQuerySchema>;

const auditSelect = {
  id: true,
  createdAt: true,
  eventType: true,
  source: true,
  agentId: true,
  agentName: true,
  serverId: true,
  serverName: true,
  toolName: true,
  approvalRequestId: true,
  adminId: true,
  action: true,
  targetId: true,
  policyDecision: true,
  decisionReason: true,
  executionStatus: true,
  latencyMs: true,
  argumentsHash: true,
  errorCode: true,
  errorMessage: true,
  admin: { select: { email: true } },
} as const satisfies Prisma.AuditLogSelect;

export type AuditEntryView = Prisma.AuditLogGetPayload<{ select: typeof auditSelect }>;

/** Newest first, keyset-paginated on (createdAt DESC, id ASC). */
export async function listAuditLogs(
  db: Database,
  query: ListAuditQuery,
): Promise<{ entries: AuditEntryView[]; nextCursor: string | null }> {
  const after = query.cursor ? decodeCursor(query.cursor) : null;
  const and: Prisma.AuditLogWhereInput[] = [];
  if (query.from) and.push({ createdAt: { gte: new Date(query.from) } });
  if (query.to) and.push({ createdAt: { lte: new Date(query.to) } });
  if (after) {
    and.push({
      OR: [
        { createdAt: { lt: after.createdAt } },
        { createdAt: after.createdAt, id: { gt: after.id } },
      ],
    });
  }
  const rows = await db.auditLog.findMany({
    where: {
      ...(query.agentId && { agentId: query.agentId }),
      ...(query.serverId && { serverId: query.serverId }),
      ...(query.approvalRequestId && { approvalRequestId: query.approvalRequestId }),
      ...(query.toolName && { toolName: query.toolName }),
      ...(query.decision && { policyDecision: query.decision }),
      ...(query.eventType && { eventType: query.eventType }),
      ...(query.executionStatus && { executionStatus: query.executionStatus }),
      ...(query.source && { source: query.source }),
      AND: and,
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    take: query.limit + 1,
    select: auditSelect,
  });
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    entries: page,
    nextCursor: rows.length > query.limit && last ? encodeCursor(last.createdAt, last.id) : null,
  };
}

// ─── Dashboard statistics ───────────────────────────────────────────────────

const RANGES = {
  '24h': { range: '24 hours', step: '1 hour', bucket: 'hour' },
  '7d': { range: '7 days', step: '1 day', bucket: 'day' },
  '30d': { range: '30 days', step: '1 day', bucket: 'day' },
} as const;

export const statsQuerySchema = z.strictObject({
  range: z.enum(['24h', '7d', '30d']).default('24h'),
});

interface WindowRow {
  toolCalls: number;
  allowed: number;
  denied: number;
  approvalRequested: number;
  succeeded: number;
  failed: number;
  timedOut: number;
  notExecuted: number;
}

/**
 * Real counts from the database, computed on request. Nothing is sampled,
 * cached or estimated. Execution counts cover direct calls and approved
 * calls; "failed" includes tools that ran and reported an error, and calls
 * whose outcome is unknown (see README).
 */
export async function getDashboardStats(db: Database, range: keyof typeof RANGES) {
  const { range: span, step, bucket } = RANGES[range];

  const [agents, servers, policies, approvals, clock] = await Promise.all([
    db.agent.groupBy({ by: ['status'], _count: { _all: true } }),
    db.mcpServer.groupBy({ by: ['status'], _count: { _all: true } }),
    db.toolPolicy.groupBy({ by: ['action'], _count: { _all: true } }),
    db.$queryRaw<{ status: string; count: number }[]>`
      SELECT CASE WHEN "status" IN ('PENDING', 'APPROVED') AND "expiresAt" <= now()
                  THEN 'EXPIRED' ELSE "status"::text END AS "status",
             count(*)::int AS "count"
      FROM "ApprovalRequest" GROUP BY 1`,
    db.$queryRaw<{ now: Date }[]>`SELECT now() AS "now"`,
  ]);

  const [windowRows, latencyRows, series, recent] = await Promise.all([
    db.$queryRaw<WindowRow[]>`
      SELECT
        count(*) FILTER (WHERE "eventType" = 'TOOL_CALL')::int AS "toolCalls",
        count(*) FILTER (WHERE "eventType" = 'TOOL_CALL' AND "policyDecision" = 'ALLOW')::int AS "allowed",
        count(*) FILTER (WHERE "eventType" IN ('TOOL_CALL', 'APPROVED_CALL_EXECUTED')
                         AND "policyDecision" = 'DENY')::int AS "denied",
        count(*) FILTER (WHERE "eventType" = 'APPROVAL_REQUESTED' AND "approvalRequestId" IS NOT NULL)::int AS "approvalRequested",
        count(*) FILTER (WHERE "eventType" IN ('TOOL_CALL', 'APPROVED_CALL_EXECUTED')
                         AND "executionStatus" = 'SUCCEEDED')::int AS "succeeded",
        count(*) FILTER (WHERE "eventType" IN ('TOOL_CALL', 'APPROVED_CALL_EXECUTED')
                         AND "executionStatus" = 'FAILED')::int AS "failed",
        count(*) FILTER (WHERE "eventType" IN ('TOOL_CALL', 'APPROVED_CALL_EXECUTED')
                         AND "executionStatus" = 'TIMED_OUT')::int AS "timedOut",
        count(*) FILTER (WHERE "eventType" IN ('TOOL_CALL', 'APPROVED_CALL_EXECUTED')
                         AND "executionStatus" = 'NOT_EXECUTED'
                         AND "policyDecision" IS DISTINCT FROM 'DENY')::int AS "notExecuted"
      FROM "AuditLog"
      WHERE "createdAt" > now() - ${span}::interval`,
    db.$queryRaw<
      {
        count: number;
        avg: number | null;
        p50: number | null;
        p95: number | null;
        max: number | null;
      }[]
    >`
      SELECT count(*)::int AS "count",
             round(avg("latencyMs"))::int AS "avg",
             round(percentile_cont(0.5) WITHIN GROUP (ORDER BY "latencyMs"))::int AS "p50",
             round(percentile_cont(0.95) WITHIN GROUP (ORDER BY "latencyMs"))::int AS "p95",
             max("latencyMs")::int AS "max"
      FROM "AuditLog"
      WHERE "createdAt" > now() - ${span}::interval
        AND "eventType" IN ('TOOL_CALL', 'APPROVED_CALL_EXECUTED')
        AND "executionStatus" <> 'NOT_EXECUTED' AND "latencyMs" IS NOT NULL`,
    db.$queryRaw<
      { bucket: Date; allowed: number; denied: number; approvalRequired: number; failed: number }[]
    >`
      WITH buckets AS (
        SELECT generate_series(
          date_bin(${step}::interval, now() - ${span}::interval, TIMESTAMPTZ '2000-01-01 00:00:00+00'),
          now(), ${step}::interval) AS "start"
      )
      SELECT b."start" AS "bucket",
        count(l."id") FILTER (WHERE l."eventType" = 'TOOL_CALL' AND l."policyDecision" = 'ALLOW')::int AS "allowed",
        count(l."id") FILTER (WHERE l."eventType" IN ('TOOL_CALL', 'APPROVED_CALL_EXECUTED')
                              AND l."policyDecision" = 'DENY')::int AS "denied",
        count(l."id") FILTER (WHERE l."eventType" = 'APPROVAL_REQUESTED'
                              AND l."approvalRequestId" IS NOT NULL)::int AS "approvalRequired",
        count(l."id") FILTER (WHERE l."eventType" IN ('TOOL_CALL', 'APPROVED_CALL_EXECUTED')
                              AND l."executionStatus" IN ('FAILED', 'TIMED_OUT'))::int AS "failed"
      FROM buckets b
      LEFT JOIN "AuditLog" l ON l."createdAt" >= b."start"
        AND l."createdAt" < b."start" + ${step}::interval
        AND l."createdAt" > now() - ${span}::interval
      GROUP BY b."start" ORDER BY b."start"`,
    db.auditLog.findMany({
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: 10,
      select: auditSelect,
    }),
  ]);

  const byStatus = (rows: { status: string; _count: { _all: number } }[]) => {
    const counts = Object.fromEntries(rows.map((r) => [r.status, r._count._all]));
    return { total: rows.reduce((sum, r) => sum + r._count._all, 0), active: counts.ACTIVE ?? 0 };
  };
  const policyCounts = Object.fromEntries(policies.map((p) => [p.action, p._count._all]));
  const approvalCounts = Object.fromEntries(approvals.map((a) => [a.status, a.count]));
  const w = windowRows[0];
  const l = latencyRows[0];

  return {
    generatedAt: clock[0]?.now ?? new Date(),
    range,
    bucket,
    agents: byStatus(agents),
    servers: byStatus(servers),
    policies: {
      total: policies.reduce((sum, p) => sum + p._count._all, 0),
      allow: policyCounts.ALLOW ?? 0,
      deny: policyCounts.DENY ?? 0,
      requireApproval: policyCounts.REQUIRE_APPROVAL ?? 0,
    },
    approvals: {
      pending: approvalCounts.PENDING ?? 0,
      approved: approvalCounts.APPROVED ?? 0,
      rejected: approvalCounts.REJECTED ?? 0,
      expired: approvalCounts.EXPIRED ?? 0,
      executing: approvalCounts.EXECUTING ?? 0,
      executed: approvalCounts.EXECUTED ?? 0,
      failed: approvalCounts.FAILED ?? 0,
    },
    activity: {
      toolCalls: w?.toolCalls ?? 0,
      allowed: w?.allowed ?? 0,
      denied: w?.denied ?? 0,
      approvalRequested: w?.approvalRequested ?? 0,
      executions: {
        succeeded: w?.succeeded ?? 0,
        failed: w?.failed ?? 0,
        timedOut: w?.timedOut ?? 0,
        notExecuted: w?.notExecuted ?? 0,
      },
      executionFailures: (w?.failed ?? 0) + (w?.timedOut ?? 0),
    },
    latency: {
      count: l?.count ?? 0,
      avgMs: l?.avg ?? null,
      p50Ms: l?.p50 ?? null,
      p95Ms: l?.p95 ?? null,
      maxMs: l?.max ?? null,
    },
    series,
    recentActivity: recent,
  };
}
