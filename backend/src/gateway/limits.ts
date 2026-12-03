import type { ConcurrencyLimits } from '../lib/concurrency.js';
import type { RateLimitPolicy } from '../middleware/rateLimit.js';

/**
 * Gateway limits. All are per process (in memory); with several backend
 * instances each one enforces them separately.
 */
export interface GatewayLimits {
  /** Requests to /mcp per client IP, counted before authentication. */
  perIp: RateLimitPolicy;
  /** Requests to /mcp per authenticated agent. */
  perAgent: RateLimitPolicy;
  /**
   * Concurrent authorization snapshots (policy evaluations and rechecks),
   * shared by the gateway and the policy dry-run endpoint. Kept below the
   * database pool size so evaluations cannot starve other queries.
   */
  authorization: ConcurrencyLimits;
  /** Concurrent upstream MCP sessions opened by the gateway. */
  upstream: ConcurrencyLimits;
  /** Longest wait for an upstream permit before answering GATEWAY_BUSY. */
  upstreamQueueTimeoutMs: number;
  /** Lifetime of a pending approval request. */
  approvalTtlMs: number;
  /**
   * An approved call still EXECUTING this long after it was claimed is
   * recorded as FAILED with outcome OUTCOME_UNKNOWN (the process stopped or
   * the outcome could not be written). Far longer than any upstream call.
   */
  staleExecutionMs: number;
  /**
   * Most unexpired PENDING approval requests one agent may have at a time.
   * Enforced under a per-agent lock, so concurrent requests cannot exceed it.
   */
  maxPendingApprovalsPerAgent: number;
  /**
   * Deepest nesting of objects and arrays relayed from an upstream result or
   * tool definition. Deeper values cannot be serialized safely.
   */
  maxResultDepth: number;
  /** Upstream tool descriptions are truncated to this many characters. */
  maxDescriptionLength: number;
}

export const DEFAULT_GATEWAY_LIMITS: GatewayLimits = {
  perIp: { windowMs: 60_000, limit: 600 },
  perAgent: { windowMs: 60_000, limit: 120 },
  authorization: { maxConcurrent: 8, maxQueue: 64 },
  upstream: { maxConcurrent: 16, maxQueue: 64 },
  upstreamQueueTimeoutMs: 5_000,
  approvalTtlMs: 60 * 60_000,
  staleExecutionMs: 10 * 60_000,
  maxPendingApprovalsPerAgent: 20,
  maxResultDepth: 64,
  maxDescriptionLength: 2_000,
};
