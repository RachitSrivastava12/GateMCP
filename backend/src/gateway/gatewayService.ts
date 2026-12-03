import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import type { Database } from '../db/client.js';
import type {
  ExecutionStatus,
  McpServer,
  PolicyAction,
  Prisma,
} from '../generated/prisma/client.js';
import { hashArguments } from '../lib/canonicalJson.js';
import { LimiterBusyError, withPermit, type ConcurrencyLimiter } from '../lib/concurrency.js';
import { serializeError, type Logger } from '../lib/logger.js';
import {
  ArgumentsIntegrityError,
  DispatchCancelled,
  ToolCallError,
  type DiscoveredTool,
  type UpstreamConnector,
} from '../mcp/upstreamClient.js';
import { UpstreamError } from '../mcp/upstreamError.js';
import { upstreamTarget } from '../mcpServers/serverService.js';
import {
  approvalStateError,
  claimApproval,
  completeApproval,
  explainApprovalMiss,
  getAgentApproval,
  sweepApprovals,
} from '../approvals/approvalService.js';
import { serverConfigurationHash, toolSchemaHash } from '../approvals/bindings.js';
import { HttpError } from '../lib/errors.js';
import {
  authorizeToolCall,
  decideFromPolicies,
  readSnapshot,
  TOOL_NAME_PATTERN,
  type AuthorizationDecision,
  type DecisionCode,
} from '../policy/authorize.js';
import { validateToolArguments, type ArgumentIssue } from '../policy/toolArguments.js';
import type { CredentialCipher } from '../security/credentialCipher.js';
import type { GatewayLimits } from './limits.js';
import { gatewayToolName, toolNameCandidates } from './toolNames.js';
import {
  credentialNeedles,
  inspectUntrustedOutput,
  type OutputProblem,
} from './untrustedOutput.js';

export interface GatewayDeps {
  db: Database;
  logger: Logger;
  cipher: CredentialCipher;
  connector: UpstreamConnector;
  authorizationLimiter: ConcurrencyLimiter;
  upstreamLimiter: ConcurrencyLimiter;
  limits: GatewayLimits;
}

/** The authenticated caller, as established by requireAgent for this request. */
export interface GatewayAgent {
  id: string;
  name: string;
  /** Hash of the API key presented with this request. */
  keyHash: string;
}

/**
 * What an agent is told when its call is not executed, its outcome is
 * unknown, or its result cannot be relayed. Messages are fixed strings;
 * nothing comes from upstream text, argument values or argument keys.
 */
export type GatewayStatus =
  'DENIED' | 'PENDING_APPROVAL' | 'NOT_EXECUTED' | 'OUTCOME_UNKNOWN' | 'RESULT_WITHHELD';

export interface GatewayNotice {
  status: GatewayStatus;
  code: string;
  message: string;
  approvalRequestId?: string;
  expiresAt?: string;
  issues?: ArgumentIssue[];
}

export const APPROVAL_REQUIRED_META_KEY = 'gatemcp/approvalRequired';

/**
 * Marks a tool that the agent's policies do not permit. Only present when
 * listTools is asked to include such tools (the AI playground does, to show
 * that the gateway refuses them); the MCP endpoint never lists them.
 */
export const NOT_AUTHORIZED_META_KEY = 'gatemcp/notAuthorized';

export interface ListToolsOptions {
  /** Also list tools the agent may not call, marked with NOT_AUTHORIZED_META_KEY. */
  includeUnauthorized?: boolean;
}

/**
 * Result-level `_meta` key that carries a gateway notice. Relayed upstream
 * results never carry result-level `_meta` (it is dropped), so only this key
 * reliably identifies a notice from GateMCP; `structuredContent.gatemcp` is a
 * convenience copy that an upstream result could imitate.
 */
export const NOTICE_META_KEY = 'gatemcp/notice';

function noticeResult(notice: GatewayNotice): CallToolResult {
  const payload = { gatemcp: notice };
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
    isError: true,
    _meta: { [NOTICE_META_KEY]: notice },
  };
}

const WITHHELD: Record<OutputProblem, { code: string; message: string }> = {
  CREDENTIAL: {
    code: 'RESULT_CONTAINS_CREDENTIAL',
    message:
      'The tool ran, but its result contained the credential GateMCP uses for this server and was withheld. It was not retried.',
  },
  TOO_DEEP: {
    code: 'RESULT_TOO_DEEP',
    message: 'The tool ran, but its result is nested too deeply to relay. It was not retried.',
  },
};

class ApprovalQuotaExceeded extends Error {
  override readonly name = 'ApprovalQuotaExceeded';
}

/**
 * Agent-facing denial codes. Several internal reasons collapse into
 * TOOL_NOT_AVAILABLE so that an agent cannot learn which other servers
 * exist, or whether one it has no access to is disabled. The precise code is
 * kept in the audit log.
 */
const AGENT_DENIAL: Record<DecisionCode, { code: string; message: string }> = {
  ALLOWED_BY_POLICY: { code: 'TOOL_NOT_AVAILABLE', message: 'This tool is not available' },
  APPROVAL_REQUIRED_BY_POLICY: {
    code: 'TOOL_NOT_AVAILABLE',
    message: 'This tool is not available',
  },
  DENIED_BY_POLICY: { code: 'DENIED_BY_POLICY', message: 'A policy denies this tool' },
  NO_MATCHING_POLICY: { code: 'TOOL_NOT_AVAILABLE', message: 'This tool is not available' },
  SERVER_NOT_FOUND: { code: 'TOOL_NOT_AVAILABLE', message: 'This tool is not available' },
  SERVER_DISABLED: { code: 'TOOL_NOT_AVAILABLE', message: 'This tool is not available' },
  INVALID_REQUEST: { code: 'TOOL_NOT_AVAILABLE', message: 'This tool is not available' },
  AGENT_NOT_FOUND: { code: 'AGENT_NOT_AUTHORIZED', message: 'This agent is not authorized' },
  AGENT_DISABLED: { code: 'AGENT_NOT_AUTHORIZED', message: 'This agent is not authorized' },
  EVALUATION_FAILED: {
    code: 'AUTHORIZATION_UNAVAILABLE',
    message: 'Authorization could not be evaluated; the call was not executed',
  },
};

/** Fields of a server that determine where and how a call is forwarded. */
function sameServerConfiguration(a: McpServer, b: McpServer): boolean {
  const sameBytes = (x: Uint8Array | null, y: Uint8Array | null) =>
    x === null || y === null ? x === y : Buffer.from(x).equals(Buffer.from(y));
  return (
    a.id === b.id &&
    a.namespace === b.namespace &&
    a.url === b.url &&
    a.status === b.status &&
    a.authType === b.authType &&
    a.authHeaderName === b.authHeaderName &&
    a.credentialKeyId === b.credentialKeyId &&
    sameBytes(a.credentialCiphertext, b.credentialCiphertext) &&
    sameBytes(a.credentialIv, b.credentialIv) &&
    sameBytes(a.credentialAuthTag, b.credentialAuthTag) &&
    a.updatedAt.getTime() === b.updatedAt.getTime()
  );
}

class GatewayBusy extends Error {
  override readonly name = 'GatewayBusy';
}

type AuditEntry = Omit<Prisma.AuditLogUncheckedCreateInput, 'source'>;

/** How one execution attempt ended, as recorded on an approval request. */
export type SettledExecution =
  | {
      outcome: 'SUCCEEDED' | 'TOOL_ERROR';
      result?: CallToolResult;
      /** Set when the result was withheld (it is then not stored or relayed). */
      code?: string;
      message?: string;
      withheld?: boolean;
    }
  | { outcome: 'NOT_EXECUTED' | 'OUTCOME_UNKNOWN'; code: string; message: string };

/** What an agent is told after it executed one of its approved calls. */
export interface ApprovalExecutionResponse {
  execution: {
    /**
     * EXECUTED: the tool ran (result.isError tells whether it reported an
     * error). RESULT_WITHHELD: it ran, but its result is not relayed.
     * NOT_EXECUTED: it was provably not sent. OUTCOME_UNKNOWN: it may or
     * may not have run. In every case the approval is now spent.
     */
    status: 'EXECUTED' | 'RESULT_WITHHELD' | 'NOT_EXECUTED' | 'OUTCOME_UNKNOWN';
    outcome: SettledExecution['outcome'];
    code?: string;
    message?: string;
    result?: CallToolResult;
  };
  approval: Awaited<ReturnType<typeof getAgentApproval>>;
}

export interface Gateway {
  /** `signal` aborts when the agent's request is gone (client disconnected). */
  listTools(agent: GatewayAgent, signal?: AbortSignal, options?: ListToolsOptions): Promise<Tool[]>;
  callTool(
    agent: GatewayAgent,
    name: string,
    args: unknown,
    signal?: AbortSignal,
  ): Promise<CallToolResult>;
  /**
   * Executes an approved call, at most once, through the same pipeline as
   * callTool. Refusals before the claim throw HttpError and leave the
   * approval usable; once claimed, the approval is spent whatever happens.
   */
  executeApproval(agent: GatewayAgent, approvalId: string): Promise<ApprovalExecutionResponse>;
}

class ClaimLost extends Error {
  override readonly name = 'ClaimLost';
}

export function createGateway(deps: GatewayDeps): Gateway {
  const { db, logger, limits } = deps;
  const snapshotOptions = { limiter: deps.authorizationLimiter };

  /** Best effort: a failed audit write is logged (by error name) and never changes the outcome. */
  async function audit(entry: AuditEntry): Promise<void> {
    try {
      await db.auditLog.create({ data: { ...entry, source: 'GATEWAY' } });
    } catch (error) {
      try {
        logger.error('Failed to write audit log entry', {
          eventType: entry.eventType,
          ...serializeError(error),
        });
      } catch {
        // Logging must never fail the request.
      }
    }
  }

  /**
   * Runs an upstream operation while holding an upstream permit. Waiting for
   * the permit is bounded; the permit is released only after the operation
   * (including closing its session) has finished.
   */
  async function upstream<T>(task: () => Promise<T>): Promise<T> {
    try {
      return await withPermit(
        deps.upstreamLimiter,
        task,
        AbortSignal.timeout(limits.upstreamQueueTimeoutMs),
      );
    } catch (error) {
      if (error instanceof LimiterBusyError) throw new GatewayBusy();
      throw error;
    }
  }

  function authorize(agent: GatewayAgent, serverId: string, toolName: string) {
    return authorizeToolCall(
      db,
      logger,
      { agentId: agent.id, serverId, toolName },
      snapshotOptions,
    );
  }

  async function listTools(
    agent: GatewayAgent,
    signal?: AbortSignal,
    options: ListToolsOptions = {},
  ): Promise<Tool[]> {
    const includeUnauthorized = options.includeUnauthorized === true;
    // One consistent snapshot: the presenting key is still this agent's and
    // the agent is active; the agent's policies on active servers; and those
    // servers' connection details.
    const snapshot = await readSnapshot(
      db,
      async (tx) => {
        const current = await tx.agent.findFirst({
          where: { id: agent.id, apiKeyHash: agent.keyHash, status: 'ACTIVE' },
          select: { id: true },
        });
        if (!current) return null;
        const policies = await tx.toolPolicy.findMany({
          where: { agentId: agent.id, server: { status: 'ACTIVE' } },
          select: { id: true, serverId: true, toolName: true, action: true },
        });
        // Servers where at least one policy could permit something.
        const serverIds = [
          ...new Set(policies.filter((p) => p.action !== 'DENY').map((p) => p.serverId)),
        ];
        const servers = await tx.mcpServer.findMany({
          where: includeUnauthorized
            ? { status: 'ACTIVE' }
            : { id: { in: serverIds }, status: 'ACTIVE' },
          orderBy: { namespace: 'asc' },
        });
        return { policies, servers };
      },
      snapshotOptions,
    );
    if (!snapshot) return [];

    const perServer = await Promise.all(
      snapshot.servers.map(async (server) => {
        // Nobody is waiting for the answer any more: open no new sessions.
        if (signal?.aborted) return [];
        let discovered: DiscoveredTool[];
        let needles: string[];
        try {
          const upstreamAt = upstreamTarget(deps.cipher, server);
          needles = credentialNeedles(upstreamAt.headers);
          discovered = (await upstream(() => deps.connector.discoverTools(upstreamAt))).tools;
        } catch (error) {
          // One unreachable server must not hide the others' tools.
          logger.warn('Gateway tool discovery failed for a server', {
            serverId: server.id,
            code:
              error instanceof UpstreamError
                ? error.code
                : error instanceof GatewayBusy
                  ? 'GATEWAY_BUSY'
                  : 'UNKNOWN',
          });
          return [];
        }
        const policies = snapshot.policies.filter((p) => p.serverId === server.id);
        const tools: Tool[] = [];
        let withheld = 0;
        for (const tool of discovered) {
          // Names a policy cannot refer to are never offered (and always denied).
          if (!TOOL_NAME_PATTERN.test(tool.name)) continue;
          // A definition that echoes the injected credential, or that is
          // nested too deeply to serialize, is never relayed.
          const definition = {
            name: tool.name,
            title: tool.title,
            description: tool.description,
            inputSchema: tool.inputSchema,
          };
          if (inspectUntrustedOutput(definition, needles, limits.maxResultDepth)) {
            withheld++;
            continue;
          }
          const { action } = decideFromPolicies(policies, tool.name);
          if (action === 'DENY' && !includeUnauthorized) continue;
          tools.push({
            name: gatewayToolName(server.namespace, tool.name),
            ...(tool.title !== undefined && { title: tool.title.slice(0, 200) }),
            ...(tool.description !== undefined && {
              description: tool.description.slice(0, limits.maxDescriptionLength),
            }),
            inputSchema: tool.inputSchema as Tool['inputSchema'],
            // Upstream annotations (e.g. readOnlyHint) are untrusted hints that
            // a client might use to skip its own confirmation, so they are not
            // relayed.
            _meta: {
              [APPROVAL_REQUIRED_META_KEY]: action === 'REQUIRE_APPROVAL',
              ...(action === 'DENY' && { [NOT_AUTHORIZED_META_KEY]: true }),
            },
          });
        }
        if (withheld > 0) {
          // Counts only: a withheld definition may itself contain the credential.
          logger.warn('Gateway withheld unsafe upstream tool definitions', {
            serverId: server.id,
            withheld,
          });
        }
        return tools;
      }),
    );

    // A gateway name that two servers produce is ambiguous: offer neither.
    const all = perServer.flat();
    const counts = new Map<string, number>();
    for (const tool of all) counts.set(tool.name, (counts.get(tool.name) ?? 0) + 1);
    return all.filter((tool) => counts.get(tool.name) === 1);
  }

  async function callTool(
    agent: GatewayAgent,
    name: string,
    args: unknown,
    signal?: AbortSignal,
  ): Promise<CallToolResult> {
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    const base = { agentId: agent.id, agentName: agent.name.slice(0, 100) };

    const deny = async (
      reason: string,
      agentNotice: { code: string; message: string },
      extra: Partial<AuditEntry> = {},
    ): Promise<CallToolResult> => {
      await audit({
        ...base,
        eventType: 'TOOL_CALL',
        policyDecision: 'DENY',
        decisionReason: reason,
        executionStatus: 'NOT_EXECUTED',
        latencyMs: elapsed(),
        ...extra,
      });
      return noticeResult({ status: 'DENIED', ...agentNotice });
    };
    const denyDecision = (decision: AuthorizationDecision, extra: Partial<AuditEntry>) =>
      deny(decision.code, AGENT_DENIAL[decision.code], {
        agentName: decision.agentName ?? base.agentName,
        serverName: decision.serverName,
        ...extra,
      });

    // 1. Resolve the gateway name to exactly one registered server.
    const candidates = toolNameCandidates(name);
    const servers =
      candidates.length === 0
        ? []
        : await db.mcpServer.findMany({
            where: { namespace: { in: candidates.map((c) => c.namespace) } },
          });
    const server = servers.length === 1 ? servers[0] : undefined;
    const toolName = server && candidates.find((c) => c.namespace === server.namespace)?.toolName;
    if (!server || !toolName) {
      return deny(
        servers.length > 1 ? 'AMBIGUOUS_TOOL_NAME' : 'UNKNOWN_TOOL',
        AGENT_DENIAL.NO_MATCHING_POLICY,
      );
    }
    const target = { serverId: server.id, serverName: server.name, toolName };

    // 2. Authorize. A denied call goes no further: nothing is sent upstream.
    const initial = await authorize(agent, server.id, toolName);
    if (initial.action === 'DENY') return denyDecision(initial, target);
    const decisionFields = {
      policyDecision: initial.action,
      decisionReason: initial.code,
    };

    const notExecuted = async (
      code: string,
      message: string,
      extra: Partial<AuditEntry> & { issues?: ArgumentIssue[] } = {},
    ): Promise<CallToolResult> => {
      const { issues, ...auditExtra } = extra;
      await audit({
        ...base,
        ...target,
        ...decisionFields,
        eventType: 'TOOL_CALL',
        executionStatus: 'NOT_EXECUTED',
        latencyMs: elapsed(),
        errorCode: code,
        errorMessage: message,
        ...auditExtra,
      });
      return noticeResult({
        status: 'NOT_EXECUTED',
        code,
        message,
        ...(issues && issues.length > 0 && { issues }),
      });
    };

    const clientGone = (extra: Partial<AuditEntry> = {}) =>
      notExecuted(
        'CLIENT_DISCONNECTED',
        'The client disconnected; the call was not executed',
        extra,
      );

    // 3. Fetch the tool's current input schema from the upstream server.
    if (signal?.aborted) return clientGone();
    let tool: DiscoveredTool | undefined;
    try {
      const discovery = await upstream(() =>
        deps.connector.discoverTools(upstreamTarget(deps.cipher, server)),
      );
      tool = discovery.tools.find((t) => t.name === toolName);
    } catch (error) {
      return notExecutedForFailure(error, notExecuted);
    }
    if (!tool) {
      return notExecuted('TOOL_NOT_FOUND', 'The upstream server does not offer this tool');
    }

    // 4. Validate the arguments. From here on only the frozen, validated
    //    copy is used; the agent's original object is never touched again.
    const validation = validateToolArguments(tool.inputSchema, args ?? {});
    if (!validation.valid) {
      return notExecuted(validation.code, validation.message, { issues: validation.issues });
    }
    const call = {
      name: toolName,
      arguments: validation.arguments,
      argumentsHash: validation.argumentsHash,
    };
    const withHash = { argumentsHash: call.argumentsHash };

    /**
     * Re-establishes, immediately before acting, that the presented key is
     * still this agent's and active, that the policy outcome is unchanged,
     * and that the server's connection details are the ones the schema was
     * read from.
     */
    const recheck = async (
      expected: PolicyAction,
    ): Promise<{ ok: true; server: McpServer } | { ok: false; result: CallToolResult }> => {
      const decision = await authorize(agent, server.id, toolName);
      if (decision.action === 'DENY') {
        return { ok: false, result: await denyDecision(decision, { ...target, ...withHash }) };
      }
      if (decision.action !== expected) {
        return {
          ok: false,
          result: await deny(
            'POLICY_CHANGED',
            {
              code: 'POLICY_CHANGED',
              message: 'The policy for this tool changed during the call; retry',
            },
            { ...target, ...withHash },
          ),
        };
      }
      let current: { agent: { id: string } | null; server: McpServer | null };
      try {
        current = await readSnapshot(
          db,
          async (tx) => ({
            agent: await tx.agent.findFirst({
              where: { id: agent.id, apiKeyHash: agent.keyHash, status: 'ACTIVE' },
              select: { id: true },
            }),
            server: await tx.mcpServer.findUnique({ where: { id: server.id } }),
          }),
          snapshotOptions,
        );
      } catch (error) {
        logger.error('Gateway recheck failed; not executing', {
          agentId: agent.id,
          serverId: server.id,
          ...serializeError(error),
        });
        return {
          ok: false,
          result: await deny('EVALUATION_FAILED', AGENT_DENIAL.EVALUATION_FAILED, {
            ...target,
            ...withHash,
          }),
        };
      }
      if (!current.agent) {
        return {
          ok: false,
          result: await deny('AGENT_CREDENTIAL_REVOKED', AGENT_DENIAL.AGENT_DISABLED, {
            ...target,
            ...withHash,
          }),
        };
      }
      if (
        !current.server ||
        current.server.status !== 'ACTIVE' ||
        !sameServerConfiguration(server, current.server)
      ) {
        return {
          ok: false,
          result: await deny(
            'SERVER_CONFIGURATION_CHANGED',
            {
              code: 'SERVER_CONFIGURATION_CHANGED',
              message: 'The server configuration changed during the call; retry',
            },
            { ...target, ...withHash },
          ),
        };
      }
      return { ok: true, server: current.server };
    };

    // 5a. Approval required: persist a pending request. Never executed here.
    if (initial.action === 'REQUIRE_APPROVAL') {
      const checked = await recheck('REQUIRE_APPROVAL');
      if (!checked.ok) return checked.result;
      // An agent that is gone cannot learn the request id; do not queue it.
      if (signal?.aborted) return clientGone(withHash);
      // Bind the request to the schema the arguments were validated against
      // and to the server configuration that schema was read from.
      const schemaHash = toolSchemaHash(tool.inputSchema);
      if (!schemaHash) {
        return notExecuted(
          'TOOL_SCHEMA_UNSUPPORTED',
          'The tool schema cannot be bound to an approval request; the call was not executed',
          withHash,
        );
      }
      return requestApproval(agent, target, call, elapsed, base, decisionFields, {
        serverConfigHash: serverConfigurationHash(checked.server),
        toolSchemaHash: schemaHash,
      });
    }

    // 5b. Allowed: take an upstream permit, open the session (to the server
    //     configuration the schema was read from), and recheck inside it,
    //     immediately before tools/call is written. Nothing waits between
    //     the recheck and the dispatch except the recheck itself.
    try {
      return await upstream(async () => {
        let refusal: CallToolResult | undefined;
        const beforeDispatch = async () => {
          const checked = await recheck('ALLOW');
          if (!checked.ok) refusal = checked.result;
          return checked.ok;
        };
        const result = await execute(
          server,
          call,
          target,
          base,
          decisionFields,
          elapsed,
          beforeDispatch,
          signal,
        );
        if (result) return result;
        if (refusal) return refusal;
        if (signal?.aborted) return clientGone(withHash);
        return notExecuted('CANCELLED', 'The call was not executed', withHash);
      });
    } catch (error) {
      if (error instanceof GatewayBusy) {
        return notExecuted('GATEWAY_BUSY', 'The gateway is at capacity; retry later', withHash);
      }
      throw error;
    }
  }

  async function notExecutedForFailure(
    error: unknown,
    notExecuted: (code: string, message: string) => Promise<CallToolResult>,
  ): Promise<CallToolResult> {
    if (error instanceof GatewayBusy) {
      return notExecuted('GATEWAY_BUSY', 'The gateway is at capacity; retry later');
    }
    if (error instanceof UpstreamError) {
      return notExecuted(`UPSTREAM_${error.code}`, error.message);
    }
    throw error;
  }

  async function requestApproval(
    agent: GatewayAgent,
    target: { serverId: string; serverName: string; toolName: string },
    call: { name: string; arguments: Readonly<Record<string, unknown>>; argumentsHash: string },
    elapsed: () => number,
    base: { agentId: string; agentName: string },
    decisionFields: { policyDecision: PolicyAction; decisionReason: string },
    bindings: { serverConfigHash: string; toolSchemaHash: string },
  ): Promise<CallToolResult> {
    let approval: { id: string; expiresAt: Date };
    try {
      // The stored arguments are read back and re-hashed inside the
      // transaction; if PostgreSQL's JSON storage changed them in any way,
      // the insert is rolled back.
      approval = await db.$transaction(async (tx) => {
        // Per-agent quota of open requests. The transaction-scoped advisory
        // lock serializes concurrent requests of one agent, so the count
        // below (taken after the lock, in a fresh READ COMMITTED snapshot)
        // includes every request committed before it and none can overtake.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`gatemcp:approval-quota:${agent.id}`}, 0))`;
        // Expiry comes from the database clock (the same clock the guard
        // trigger judges expiry by), never from this process's clock.
        const [clock] = await tx.$queryRaw<{ now: Date; expiresAt: Date }[]>`
          SELECT now() AS "now",
                 now() + make_interval(secs => ${limits.approvalTtlMs / 1000}::double precision) AS "expiresAt"`;
        if (!clock) throw new Error('Database clock unavailable');
        const expiresAt = clock.expiresAt;
        const open = await tx.approvalRequest.count({
          where: { agentId: agent.id, status: 'PENDING', expiresAt: { gt: clock.now } },
        });
        if (open >= limits.maxPendingApprovalsPerAgent) throw new ApprovalQuotaExceeded();
        const row = await tx.approvalRequest.create({
          data: {
            agentId: agent.id,
            serverId: target.serverId,
            toolName: target.toolName,
            arguments: call.arguments as Prisma.InputJsonObject,
            argumentsHash: call.argumentsHash,
            agentKeyHash: agent.keyHash,
            serverConfigHash: bindings.serverConfigHash,
            toolSchemaHash: bindings.toolSchemaHash,
            expiresAt,
          },
          select: { id: true, expiresAt: true, arguments: true },
        });
        const stored = row.arguments;
        if (
          typeof stored !== 'object' ||
          stored === null ||
          Array.isArray(stored) ||
          hashArguments(stored) !== call.argumentsHash
        ) {
          throw new ArgumentsIntegrityError();
        }
        return { id: row.id, expiresAt: row.expiresAt };
      });
    } catch (error) {
      const integrity = error instanceof ArgumentsIntegrityError;
      const quota = error instanceof ApprovalQuotaExceeded;
      if (quota) {
        logger.warn('Pending approval quota reached', { agentId: agent.id });
      } else {
        logger.error('Failed to record approval request', {
          agentId: agent.id,
          serverId: target.serverId,
          ...serializeError(error),
        });
      }
      // A failed commit is not proof that nothing was stored (the connection
      // can fail after the commit), so the agent is not told it definitely
      // was not recorded.
      const code = quota
        ? 'APPROVAL_QUOTA_EXCEEDED'
        : integrity
          ? 'ARGUMENTS_NOT_STORABLE'
          : 'APPROVAL_NOT_RECORDED';
      const message = quota
        ? 'This agent has too many pending approval requests; the call was not executed'
        : integrity
          ? 'The arguments cannot be stored exactly; the call was not executed'
          : 'The approval request could not be confirmed as recorded; the call was not executed';
      await audit({
        ...base,
        ...target,
        ...decisionFields,
        eventType: 'APPROVAL_REQUESTED',
        executionStatus: 'NOT_EXECUTED',
        latencyMs: elapsed(),
        argumentsHash: call.argumentsHash,
        errorCode: code,
        errorMessage: message,
      });
      return noticeResult({ status: 'NOT_EXECUTED', code, message });
    }

    await audit({
      ...base,
      ...target,
      ...decisionFields,
      eventType: 'APPROVAL_REQUESTED',
      executionStatus: 'NOT_EXECUTED',
      latencyMs: elapsed(),
      argumentsHash: call.argumentsHash,
      approvalRequestId: approval.id,
    });
    return noticeResult({
      status: 'PENDING_APPROVAL',
      code: 'APPROVAL_REQUIRED',
      message:
        'This call requires human approval. It has not been executed and will not be executed by this request.',
      approvalRequestId: approval.id,
      expiresAt: approval.expiresAt.toISOString(),
    });
  }

  async function execute(
    server: McpServer,
    call: { name: string; arguments: Readonly<Record<string, unknown>>; argumentsHash: string },
    target: { serverId: string; serverName: string; toolName: string },
    base: { agentId: string; agentName: string },
    decisionFields: { policyDecision: PolicyAction; decisionReason: string },
    elapsed: () => number,
    beforeDispatch: () => Promise<boolean>,
    signal: AbortSignal | undefined,
    approval?: {
      auditExtra: Partial<AuditEntry>;
      /** Receives the classified outcome before execute returns. */
      settle: (outcome: SettledExecution) => Promise<void>;
    },
  ): Promise<CallToolResult | undefined> {
    const settle = approval?.settle ?? (() => Promise.resolve());
    const record = (
      executionStatus: ExecutionStatus,
      extra: { errorCode?: string; errorMessage?: string } = {},
    ) =>
      audit({
        ...base,
        ...target,
        ...decisionFields,
        eventType: 'TOOL_CALL',
        executionStatus,
        latencyMs: elapsed(),
        argumentsHash: call.argumentsHash,
        ...approval?.auditExtra,
        ...extra,
      });

    try {
      // Exactly one attempt. Nothing here or in the connector retries. The
      // signal only cancels a call that has not been sent yet.
      const upstreamAt = upstreamTarget(deps.cipher, server);
      const outcome = await deps.connector.callTool(upstreamAt, call, {
        beforeDispatch,
        ...(signal && { signal }),
      });
      const executionStatus = outcome.result.isError === true ? 'FAILED' : 'SUCCEEDED';
      const ran = executionStatus === 'SUCCEEDED' ? 'SUCCEEDED' : 'TOOL_ERROR';
      const problem = inspectUntrustedOutput(
        outcome.result,
        credentialNeedles(upstreamAt.headers),
        limits.maxResultDepth,
      );
      if (problem) {
        // The tool did run; only its result is withheld. Never retried.
        logger.warn('Gateway withheld an unsafe upstream tool result', {
          serverId: server.id,
          reason: problem,
        });
        await record(executionStatus, {
          errorCode: WITHHELD[problem].code,
          errorMessage: WITHHELD[problem].message,
        });
        await settle({ outcome: ran, ...WITHHELD[problem], withheld: true });
        return noticeResult({ status: 'RESULT_WITHHELD', ...WITHHELD[problem] });
      }
      await record(executionStatus);
      await settle({ outcome: ran, result: outcome.result });
      return outcome.result;
    } catch (error) {
      // The recheck refused; it has already audited and built the answer.
      if (error instanceof DispatchCancelled) return undefined;
      if (error instanceof ToolCallError) {
        const code = `UPSTREAM_${error.upstream.code}`;
        logger.warn('Gateway tool call failed', {
          serverId: server.id,
          code: error.upstream.code,
          dispatched: error.dispatched,
          ...(error.upstream.httpStatus !== undefined && {
            upstreamStatus: error.upstream.httpStatus,
          }),
        });
        if (!error.dispatched) {
          await record('NOT_EXECUTED', { errorCode: code, errorMessage: error.upstream.message });
          await settle({ outcome: 'NOT_EXECUTED', code, message: error.upstream.message });
          return noticeResult({ status: 'NOT_EXECUTED', code, message: error.upstream.message });
        }
        const message = `${error.upstream.message}. The tool may or may not have run; it was not retried.`;
        await record(error.upstream.code === 'TIMEOUT' ? 'TIMED_OUT' : 'FAILED', {
          errorCode: code,
          errorMessage: message,
        });
        await settle({ outcome: 'OUTCOME_UNKNOWN', code, message });
        return noticeResult({ status: 'OUTCOME_UNKNOWN', code, message });
      }
      if (error instanceof UpstreamError || error instanceof ArgumentsIntegrityError) {
        const code =
          error instanceof UpstreamError ? `UPSTREAM_${error.code}` : 'ARGUMENTS_INTEGRITY_FAILED';
        if (error instanceof ArgumentsIntegrityError) {
          logger.error('Refused to forward arguments that do not match their hash', {
            serverId: server.id,
          });
        }
        await record('NOT_EXECUTED', { errorCode: code, errorMessage: error.message });
        await settle({ outcome: 'NOT_EXECUTED', code, message: error.message });
        return noticeResult({ status: 'NOT_EXECUTED', code, message: error.message });
      }
      throw error;
    }
  }

  async function executeApproval(
    agent: GatewayAgent,
    approvalId: string,
  ): Promise<ApprovalExecutionResponse> {
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    await sweepApprovals(db, logger, limits.staleExecutionMs);

    // Ownership: another agent's request is indistinguishable from none.
    const approval = await db.approvalRequest.findFirst({
      where: { id: approvalId, agentId: agent.id },
      include: { server: true },
    });
    if (!approval) throw new HttpError(404, 'APPROVAL_NOT_FOUND', 'Approval request not found');
    if (approval.status !== 'APPROVED') throw approvalStateError(approval.status, false);

    const { server, toolName } = approval;
    const base = { agentId: agent.id, agentName: agent.name.slice(0, 100) };
    const target = { serverId: server.id, serverName: server.name, toolName };
    const auditExtra = {
      eventType: 'APPROVED_CALL_EXECUTED' as const,
      approvalRequestId: approval.id,
      argumentsHash: approval.argumentsHash,
    };
    let decisionFields: { policyDecision: PolicyAction; decisionReason: string } | undefined;

    /** Refuses before the claim: audited, and the approval stays usable. */
    const refuse = async (status: number, code: string, message: string): Promise<never> => {
      await audit({
        ...base,
        ...target,
        ...decisionFields,
        ...auditExtra,
        executionStatus: 'NOT_EXECUTED',
        latencyMs: elapsed(),
        errorCode: code,
        errorMessage: message,
      });
      throw new HttpError(status, code, message);
    };

    if (!approval.agentKeyHash || !approval.serverConfigHash || !approval.toolSchemaHash) {
      return refuse(
        409,
        'APPROVAL_NOT_EXECUTABLE',
        'This approval request has no execution binding and cannot be executed',
      );
    }
    const binding = {
      keyHash: approval.agentKeyHash,
      serverConfigHash: approval.serverConfigHash,
      toolSchemaHash: approval.toolSchemaHash,
    };
    // Only the key that made the request may execute it.
    if (binding.keyHash !== agent.keyHash) {
      return refuse(
        403,
        'APPROVAL_KEY_MISMATCH',
        'This approval was requested with a different API key for this agent',
      );
    }

    /**
     * Current policy (a DENY always wins, whatever was approved), the
     * presented key still being this agent's active key, and the server
     * being active with the configuration the request was bound to.
     */
    const check = async (): Promise<
      { ok: true; server: McpServer } | { ok: false; status: number; code: string; message: string }
    > => {
      const decision = await authorize(agent, server.id, toolName);
      decisionFields ??= { policyDecision: decision.action, decisionReason: decision.code };
      if (decision.action === 'DENY') {
        decisionFields = { policyDecision: 'DENY', decisionReason: decision.code };
        const notice = AGENT_DENIAL[decision.code];
        return {
          ok: false,
          status: decision.code === 'EVALUATION_FAILED' ? 503 : 403,
          ...notice,
        };
      }
      let current: { agent: { id: string } | null; server: McpServer | null };
      try {
        current = await readSnapshot(
          db,
          async (tx) => ({
            agent: await tx.agent.findFirst({
              where: { id: agent.id, apiKeyHash: agent.keyHash, status: 'ACTIVE' },
              select: { id: true },
            }),
            server: await tx.mcpServer.findUnique({ where: { id: server.id } }),
          }),
          snapshotOptions,
        );
      } catch {
        return { ok: false, status: 503, ...AGENT_DENIAL.EVALUATION_FAILED };
      }
      if (!current.agent) return { ok: false, status: 403, ...AGENT_DENIAL.AGENT_DISABLED };
      if (
        !current.server ||
        current.server.status !== 'ACTIVE' ||
        serverConfigurationHash(current.server) !== binding.serverConfigHash
      ) {
        return {
          ok: false,
          status: 409,
          code: 'SERVER_CONFIGURATION_CHANGED',
          message: 'The MCP server is disabled or its configuration changed since the request',
        };
      }
      return { ok: true, server: current.server };
    };

    // 1. Policy, identity and server configuration.
    const first = await check();
    if (!first.ok) return refuse(first.status, first.code, first.message);
    const current = first.server;

    // 2. The tool's schema must be the one the request was bound to, and the
    //    stored arguments must still be exactly the approved ones.
    let tool: DiscoveredTool | undefined;
    try {
      const discovery = await upstream(() =>
        deps.connector.discoverTools(upstreamTarget(deps.cipher, current)),
      );
      tool = discovery.tools.find((t) => t.name === toolName);
    } catch (error) {
      if (error instanceof GatewayBusy) {
        return refuse(503, 'GATEWAY_BUSY', 'The gateway is at capacity; retry later');
      }
      if (error instanceof UpstreamError) {
        return refuse(502, `UPSTREAM_${error.code}`, error.message);
      }
      throw error;
    }
    if (!tool) {
      return refuse(409, 'TOOL_NOT_FOUND', 'The upstream server no longer offers this tool');
    }
    if (toolSchemaHash(tool.inputSchema) !== binding.toolSchemaHash) {
      return refuse(
        409,
        'TOOL_SCHEMA_CHANGED',
        'The tool input schema changed since the request; it was not executed',
      );
    }
    const validation = validateToolArguments(tool.inputSchema, approval.arguments);
    if (!validation.valid || validation.argumentsHash !== approval.argumentsHash) {
      logger.error('Stored approval arguments failed revalidation', {
        approvalRequestId: approval.id,
      });
      return refuse(
        409,
        'ARGUMENTS_INTEGRITY_FAILED',
        'The stored arguments no longer match the approved ones; it was not executed',
      );
    }
    const call = {
      name: toolName,
      arguments: validation.arguments,
      argumentsHash: validation.argumentsHash,
    };

    // 3. Inside an upstream permit: claim the single execution, then run it
    //    with a final recheck immediately before tools/call is written.
    //    From the claim on, the approval is spent and nothing is retried.
    let settled: SettledExecution | undefined;
    try {
      await upstream(async () => {
        const executionId = await claimApproval(db, {
          id: approval.id,
          agentId: agent.id,
          keyHash: agent.keyHash,
        });
        if (!executionId) throw new ClaimLost();

        let refusal: { code: string; message: string } | undefined;
        const beforeDispatch = async () => {
          const again = await check();
          if (!again.ok) {
            refusal = { code: again.code, message: again.message };
            return false;
          }
          // The session was opened to `current`; the hash check above
          // proves the configuration is still the bound one.
          return true;
        };
        const fields = decisionFields ?? {
          policyDecision: 'REQUIRE_APPROVAL' as const,
          decisionReason: 'APPROVAL_REQUIRED_BY_POLICY',
        };
        try {
          const result = await execute(
            current,
            call,
            target,
            base,
            fields,
            elapsed,
            beforeDispatch,
            // The agent disconnecting does not cancel an approved call; its
            // outcome is stored for the agent to read back.
            undefined,
            {
              auditExtra,
              settle: (outcome) => {
                settled = outcome;
                return Promise.resolve();
              },
            },
          );
          if (result === undefined) {
            const why = refusal ?? {
              code: 'CANCELLED',
              message: 'The call was cancelled before dispatch',
            };
            settled = { outcome: 'NOT_EXECUTED', ...why };
            await audit({
              ...base,
              ...target,
              ...decisionFields,
              ...auditExtra,
              executionStatus: 'NOT_EXECUTED',
              latencyMs: elapsed(),
              errorCode: why.code,
              errorMessage: why.message,
            });
          }
        } catch (error) {
          // Unknown failure after the claim: it may have been dispatched.
          logger.error('Approved call execution failed unexpectedly', {
            approvalRequestId: approval.id,
            ...serializeError(error),
          });
          settled = {
            outcome: 'OUTCOME_UNKNOWN',
            code: 'EXECUTION_ERROR',
            message:
              'An internal error interrupted the execution. The tool may or may not have run; it was not retried.',
          };
          await audit({
            ...base,
            ...target,
            ...fields,
            ...auditExtra,
            executionStatus: 'FAILED',
            latencyMs: elapsed(),
            errorCode: settled.code,
            errorMessage: settled.message,
          });
        }
        if (!settled) throw new Error('execution outcome was not classified');
        await completeApproval(db, logger, approval.id, executionId, {
          outcome: settled.outcome,
          result: 'result' in settled ? settled.result : undefined,
          code: settled.code,
          message: settled.message,
        });
      });
    } catch (error) {
      if (error instanceof GatewayBusy) {
        return refuse(503, 'GATEWAY_BUSY', 'The gateway is at capacity; retry later');
      }
      if (error instanceof ClaimLost) throw await explainApprovalMiss(db, approval.id, agent.id);
      throw error;
    }
    if (!settled) throw new Error('execution outcome was not classified');

    const status =
      settled.outcome === 'NOT_EXECUTED' || settled.outcome === 'OUTCOME_UNKNOWN'
        ? settled.outcome
        : 'withheld' in settled && settled.withheld
          ? 'RESULT_WITHHELD'
          : 'EXECUTED';
    return {
      execution: {
        status,
        outcome: settled.outcome,
        ...(settled.code !== undefined && { code: settled.code }),
        ...(settled.message !== undefined && { message: settled.message }),
        ...('result' in settled && settled.result && { result: settled.result }),
      },
      approval: await getAgentApproval(db, approval.id, agent.id),
    };
  }

  return { listTools, callTool, executeApproval };
}
