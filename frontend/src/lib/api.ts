import { parseApiBaseUrl } from './env';
import type {
  Admin,
  Agent,
  AgentWithKey,
  Approval,
  ApprovalDetail,
  ApprovalStatus,
  AuditEntry,
  ConnectionTestResult,
  DashboardStats,
  DiscoveredTool,
  LoginResponse,
  McpServer,
  Policy,
  PolicyAction,
  PlaygroundConfig,
  PlaygroundSession,
  PolicyDecision,
  ServerAuthInput,
  StatsRange,
} from './types';

export const API_BASE_URL = parseApiBaseUrl(import.meta.env.VITE_API_BASE_URL);
const REQUEST_TIMEOUT_MS = 10_000;
/** Upstream discovery can take up to the backend's own upstream timeout. */
const UPSTREAM_TIMEOUT_MS = 45_000;

export interface FieldIssue {
  path: string;
  message: string;
}

export class ApiError extends Error {
  override readonly name = 'ApiError';

  readonly status: number | undefined;
  readonly code: string | undefined;
  readonly details: FieldIssue[];
  readonly requestId: string | undefined;

  constructor(
    message: string,
    options: { status?: number; code?: string; details?: FieldIssue[]; requestId?: string } = {},
  ) {
    super(message);
    this.status = options.status;
    this.code = options.code;
    this.details = options.details ?? [];
    this.requestId = options.requestId;
  }
}

// ─── Session (memory only) ──────────────────────────────────────────────────
// The admin JWT lives only in this module's memory: never in localStorage,
// sessionStorage or cookies. Reloading the page ends the session.

let sessionToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setSessionToken(token: string | null): void {
  sessionToken = token;
}

export function hasSessionToken(): boolean {
  return sessionToken !== null;
}

export function onUnauthorized(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

// ─── Transport ──────────────────────────────────────────────────────────────

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | undefined | null>;
  signal?: AbortSignal | undefined;
  timeoutMs?: number;
  /** Send the admin session token (default true). */
  auth?: boolean;
  headers?: Record<string, string>;
}

function parseErrorBody(body: unknown): {
  code?: string;
  message?: string;
  details?: FieldIssue[];
  requestId?: string;
} {
  if (typeof body !== 'object' || body === null) return {};
  const error = (body as { error?: unknown }).error;
  if (typeof error !== 'object' || error === null) return {};
  const e = error as Record<string, unknown>;
  const details = Array.isArray(e.details)
    ? e.details.flatMap((d: unknown) => {
        if (typeof d !== 'object' || d === null) return [];
        const r = d as Record<string, unknown>;
        return [
          {
            path: typeof r.path === 'string' ? r.path : '',
            message: typeof r.message === 'string' ? r.message : '',
          },
        ];
      })
    : undefined;
  return {
    ...(typeof e.code === 'string' && { code: e.code }),
    ...(typeof e.message === 'string' && { message: e.message }),
    ...(details && { details }),
    ...(typeof e.requestId === 'string' && { requestId: e.requestId }),
  };
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const {
    method = 'GET',
    body,
    query,
    signal,
    timeoutMs = REQUEST_TIMEOUT_MS,
    auth = true,
  } = options;
  const url = new URL(`${API_BASE_URL}${path}`);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null && value !== '') {
      url.searchParams.set(key, String(value));
    }
  }

  const headers: Record<string, string> = { Accept: 'application/json', ...options.headers };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const sentToken = auth ? sessionToken : null;
  if (sentToken) headers.Authorization = `Bearer ${sentToken}`;

  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: combined,
      credentials: 'omit',
      cache: 'no-store',
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    if (timeout.aborted) throw new ApiError('The request timed out', { code: 'TIMEOUT' });
    throw new ApiError('Backend is unreachable', { code: 'NETWORK_ERROR' });
  }

  if (response.status === 204) return undefined as T;
  const payload: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const parsed = parseErrorBody(payload);
    // An expired or revoked session ends the dashboard session, but only if
    // the request carried the current token (not a stale in-flight one).
    if (response.status === 401 && sentToken && sentToken === sessionToken) {
      unauthorizedHandler?.();
    }
    throw new ApiError(parsed.message ?? `Request failed with HTTP ${response.status}`, {
      status: response.status,
      ...(parsed.code && { code: parsed.code }),
      ...(parsed.details && { details: parsed.details }),
      ...(parsed.requestId && { requestId: parsed.requestId }),
    });
  }
  if (payload === null) throw new ApiError('Backend returned an unexpected response');
  return payload as T;
}

// ─── Health ─────────────────────────────────────────────────────────────────

export interface HealthResponse {
  status: 'ok';
  timestamp: string;
  database?: string;
}

function isHealthResponse(value: unknown): value is HealthResponse {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return record.status === 'ok' && typeof record.timestamp === 'string';
}

export async function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  let body: unknown;
  try {
    body = await request<unknown>('/health', { auth: false, signal });
  } catch (error) {
    if (error instanceof ApiError && error.status !== undefined) {
      throw new ApiError(`Health check failed with HTTP ${error.status}`, {
        status: error.status,
      });
    }
    throw error;
  }
  if (!isHealthResponse(body)) {
    throw new ApiError('Backend returned an unexpected health response');
  }
  return body;
}

// ─── Endpoints ──────────────────────────────────────────────────────────────

export const api = {
  login: (email: string, password: string) =>
    request<LoginResponse>('/api/auth/login', {
      method: 'POST',
      body: { email, password },
      auth: false,
    }),
  bootstrap: (bootstrapToken: string, email: string, password: string) =>
    request<{ admin: Admin }>('/api/auth/bootstrap', {
      method: 'POST',
      body: { email, password },
      auth: false,
      headers: { 'X-Bootstrap-Token': bootstrapToken },
    }),
  me: (signal?: AbortSignal) => request<{ admin: Admin }>('/api/auth/me', { signal }),

  stats: (range: StatsRange, signal?: AbortSignal) =>
    request<{ stats: DashboardStats }>('/api/stats', { query: { range }, signal }),

  // Agents
  listAgents: (signal?: AbortSignal) => request<{ agents: Agent[] }>('/api/agents', { signal }),
  createAgent: (body: { name: string; description: string | null }) =>
    request<AgentWithKey>('/api/agents', { method: 'POST', body }),
  updateAgent: (id: string, body: { name?: string; description?: string | null }) =>
    request<{ agent: Agent }>(`/api/agents/${id}`, { method: 'PATCH', body }),
  setAgentEnabled: (id: string, enabled: boolean) =>
    request<{ agent: Agent }>(`/api/agents/${id}/${enabled ? 'enable' : 'disable'}`, {
      method: 'POST',
    }),
  rotateAgentKey: (id: string) =>
    request<AgentWithKey>(`/api/agents/${id}/rotate-key`, { method: 'POST' }),
  deleteAgent: (id: string) => request<undefined>(`/api/agents/${id}`, { method: 'DELETE' }),

  // MCP servers
  listServers: (signal?: AbortSignal) =>
    request<{ servers: McpServer[] }>('/api/mcp-servers', { signal }),
  createServer: (body: {
    name: string;
    namespace: string;
    description: string | null;
    url: string;
    auth: ServerAuthInput;
  }) => request<{ server: McpServer }>('/api/mcp-servers', { method: 'POST', body }),
  updateServer: (
    id: string,
    body: { name?: string; description?: string | null; url?: string; auth?: ServerAuthInput },
  ) => request<{ server: McpServer }>(`/api/mcp-servers/${id}`, { method: 'PATCH', body }),
  setServerEnabled: (id: string, enabled: boolean) =>
    request<{ server: McpServer }>(`/api/mcp-servers/${id}/${enabled ? 'enable' : 'disable'}`, {
      method: 'POST',
    }),
  deleteServer: (id: string) => request<undefined>(`/api/mcp-servers/${id}`, { method: 'DELETE' }),
  testServer: (id: string) =>
    request<{ result: ConnectionTestResult }>(`/api/mcp-servers/${id}/test`, {
      method: 'POST',
      timeoutMs: UPSTREAM_TIMEOUT_MS,
    }),
  serverTools: (id: string, signal?: AbortSignal) =>
    request<{ tools: DiscoveredTool[]; latencyMs: number }>(`/api/mcp-servers/${id}/tools`, {
      signal,
      timeoutMs: UPSTREAM_TIMEOUT_MS,
    }),

  // Policies
  listPolicies: (
    filter: { agentId?: string; serverId?: string; action?: PolicyAction },
    signal?: AbortSignal,
  ) => request<{ policies: Policy[] }>('/api/policies', { query: { ...filter }, signal }),
  createPolicy: (body: {
    agentId: string;
    serverId: string;
    toolName: string;
    action: PolicyAction;
  }) => request<{ policy: Policy }>('/api/policies', { method: 'POST', body }),
  updatePolicy: (id: string, action: PolicyAction) =>
    request<{ policy: Policy }>(`/api/policies/${id}`, { method: 'PATCH', body: { action } }),
  deletePolicy: (id: string) => request<undefined>(`/api/policies/${id}`, { method: 'DELETE' }),
  evaluatePolicy: (body: { agentId: string; serverId: string; toolName: string }) =>
    request<{ decision: PolicyDecision }>('/api/policies/evaluate', { method: 'POST', body }),

  // Approvals
  listApprovals: (
    filter: { status?: ApprovalStatus; limit?: number; cursor?: string | null },
    signal?: AbortSignal,
  ) =>
    request<{ approvals: Approval[]; nextCursor: string | null }>('/api/approvals', {
      query: { ...filter },
      signal,
    }),
  getApproval: (id: string, signal?: AbortSignal) =>
    request<{ approval: ApprovalDetail }>(`/api/approvals/${id}`, { signal }),
  decideApproval: (
    id: string,
    decision: 'approve' | 'reject',
    body: { argumentsHash: string; note?: string },
  ) =>
    request<{ approval: Approval }>(`/api/approvals/${id}/${decision}`, {
      method: 'POST',
      body,
    }),

  // AI playground. The agent key is held in page memory and sent only to the
  // backend, which runs every tool call through the gateway as that agent.
  playgroundConfig: (signal?: AbortSignal) =>
    request<PlaygroundConfig>('/api/playground/config', { signal }),
  createPlaygroundSession: (
    agentKey: string,
    body: { model: string; offerUnauthorizedTools: boolean },
  ) =>
    request<{ session: PlaygroundSession }>('/api/playground/sessions', {
      method: 'POST',
      body,
      headers: { 'X-Agent-Key': agentKey },
      timeoutMs: UPSTREAM_TIMEOUT_MS,
    }),
  playgroundSession: (id: string, agentKey: string, signal?: AbortSignal) =>
    request<{ session: PlaygroundSession }>(`/api/playground/sessions/${id}`, {
      signal,
      headers: { 'X-Agent-Key': agentKey },
    }),
  sendPlaygroundMessage: (id: string, agentKey: string, content: string) =>
    request<{ session: PlaygroundSession }>(`/api/playground/sessions/${id}/messages`, {
      method: 'POST',
      body: { content },
      headers: { 'X-Agent-Key': agentKey },
    }),
  resumePlaygroundSession: (id: string, agentKey: string) =>
    request<{ session: PlaygroundSession }>(`/api/playground/sessions/${id}/resume`, {
      method: 'POST',
      headers: { 'X-Agent-Key': agentKey },
    }),

  // Audit
  listAuditLogs: (filter: Record<string, string | undefined>, signal?: AbortSignal) =>
    request<{ entries: AuditEntry[]; nextCursor: string | null }>('/api/audit-logs', {
      query: filter,
      signal,
    }),
};
