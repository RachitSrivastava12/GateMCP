/** Response shapes of the GateMCP backend API (see backend/src/routes). */

export type EntityStatus = 'ACTIVE' | 'DISABLED';
export type PolicyAction = 'ALLOW' | 'DENY' | 'REQUIRE_APPROVAL';
export type AuthType = 'NONE' | 'BEARER' | 'CUSTOM_HEADER';

export type ApprovalStatus =
  'PENDING' | 'APPROVED' | 'REJECTED' | 'EXPIRED' | 'EXECUTING' | 'EXECUTED' | 'FAILED';

export type ExecutionOutcome = 'SUCCEEDED' | 'TOOL_ERROR' | 'NOT_EXECUTED' | 'OUTCOME_UNKNOWN';

export type AuditEventType =
  | 'TOOL_CALL'
  | 'APPROVAL_REQUESTED'
  | 'APPROVAL_APPROVED'
  | 'APPROVAL_REJECTED'
  | 'APPROVAL_EXPIRED'
  | 'APPROVED_CALL_EXECUTED'
  | 'ADMIN_ACTION';

export type ExecutionStatus = 'NOT_EXECUTED' | 'SUCCEEDED' | 'FAILED' | 'TIMED_OUT';
export type AuditSource = 'GATEWAY' | 'PLAYGROUND' | 'DASHBOARD';

export interface Admin {
  id: string;
  email: string;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface LoginResponse {
  token: string;
  tokenType: 'Bearer';
  expiresAt: string;
  admin: Admin;
}

export interface Agent {
  id: string;
  name: string;
  description: string | null;
  status: EntityStatus;
  apiKeyPrefix: string;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentWithKey {
  agent: Agent;
  apiKey: string;
}

export interface McpServer {
  id: string;
  name: string;
  namespace: string;
  description: string | null;
  url: string;
  status: EntityStatus;
  authType: AuthType;
  authHeaderName: string | null;
  hasCredential: boolean;
  createdAt: string;
  updatedAt: string;
}

export type ServerAuthInput =
  | { type: 'NONE' }
  | { type: 'BEARER'; token: string }
  | { type: 'CUSTOM_HEADER'; headerName: string; value: string };

export type ConnectionTestResult =
  | {
      ok: true;
      serverInfo?: { name?: string; version?: string; title?: string } | null;
      protocolVersion?: string;
      toolCount: number;
      latencyMs: number;
    }
  | { ok: false; error: { code: string; message: string; upstreamStatus?: number } };

export interface DiscoveredTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

export interface Policy {
  id: string;
  agentId: string;
  serverId: string;
  toolName: string;
  action: PolicyAction;
  createdAt: string;
  updatedAt: string;
  agent: { name: string; status: EntityStatus };
  server: { name: string; namespace: string; status: EntityStatus };
}

export interface PolicyDecision {
  action: PolicyAction;
  code: string;
  reason: string;
  policyId: string | null;
  matchedToolName: string | null;
  agentName: string | null;
  serverName: string | null;
}

export interface Approval {
  id: string;
  status: ApprovalStatus;
  toolName: string;
  gatewayToolName: string;
  argumentsHash: string;
  expiresAt: string;
  createdAt: string;
  decidedAt: string | null;
  decisionNote: string | null;
  claimedAt: string | null;
  completedAt: string | null;
  executionOutcome: ExecutionOutcome | null;
  errorCode: string | null;
  errorMessage: string | null;
  agent: { id: string; name: string };
  server: { id: string; name: string; namespace: string };
  decidedBy: { id: string; email: string } | null;
}

export interface ApprovalDetail extends Approval {
  arguments: unknown;
  result: unknown;
  executionId: string | null;
  binding: {
    boundToAgentKey: boolean;
    serverConfigHash: string | null;
    toolSchemaHash: string | null;
    executable: boolean;
  };
}

export interface AuditEntry {
  id: string;
  createdAt: string;
  eventType: AuditEventType;
  source: AuditSource;
  agentId: string | null;
  agentName: string | null;
  serverId: string | null;
  serverName: string | null;
  toolName: string | null;
  approvalRequestId: string | null;
  adminId: string | null;
  action: string | null;
  targetId: string | null;
  policyDecision: PolicyAction | null;
  decisionReason: string | null;
  executionStatus: ExecutionStatus;
  latencyMs: number | null;
  argumentsHash: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  admin: { email: string } | null;
}

export type StatsRange = '24h' | '7d' | '30d';

export interface DashboardStats {
  generatedAt: string;
  range: StatsRange;
  bucket: 'hour' | 'day';
  agents: { total: number; active: number };
  servers: { total: number; active: number };
  policies: { total: number; allow: number; deny: number; requireApproval: number };
  approvals: Record<
    'pending' | 'approved' | 'rejected' | 'expired' | 'executing' | 'executed' | 'failed',
    number
  >;
  activity: {
    toolCalls: number;
    allowed: number;
    denied: number;
    approvalRequested: number;
    executions: { succeeded: number; failed: number; timedOut: number; notExecuted: number };
    executionFailures: number;
  };
  latency: {
    count: number;
    avgMs: number | null;
    p50Ms: number | null;
    p95Ms: number | null;
    maxMs: number | null;
  };
  series: {
    bucket: string;
    allowed: number;
    denied: number;
    approvalRequired: number;
    failed: number;
  }[];
  recentActivity: AuditEntry[];
}

// ─── AI playground ──────────────────────────────────────────────────────────

export interface PlaygroundConfig {
  enabled: boolean;
  models: { default: string; available: string[] };
}

export type PlaygroundToolStatus =
  | 'EXECUTED'
  | 'TOOL_ERROR'
  | 'DENIED'
  | 'PENDING_APPROVAL'
  | 'NOT_EXECUTED'
  | 'OUTCOME_UNKNOWN'
  | 'RESULT_WITHHELD'
  | 'REJECTED'
  | 'EXPIRED';

export interface PlaygroundToolCall {
  kind: 'tool';
  id: string;
  at: string;
  toolCallId: string;
  name: string;
  arguments: unknown;
  decision: PolicyAction | null;
  status: PlaygroundToolStatus;
  code?: string;
  message?: string;
  approvalRequestId?: string;
  expiresAt?: string;
  resumedAt?: string;
  result?: unknown;
  latencyMs: number;
}

export type PlaygroundItem =
  | { kind: 'user'; id: string; at: string; text: string }
  | { kind: 'assistant'; id: string; at: string; text: string; model: string | null }
  | PlaygroundToolCall
  | { kind: 'error'; id: string; at: string; code: string; message: string; detail?: string };

export interface PlaygroundSession {
  id: string;
  agent: { id: string; name: string };
  model: string;
  offerUnauthorizedTools: boolean;
  status: 'IDLE' | 'RUNNING' | 'AWAITING_APPROVAL';
  items: PlaygroundItem[];
  tools: { name: string; description?: string; access: PolicyAction }[];
  createdAt: string;
  updatedAt: string;
}
