import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  CallToolResultSchema,
  ErrorCode,
  ListToolsResultSchema,
  McpError,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import { $ZodError } from 'zod/v4/core';
import { canonicalJson, sha256Hex } from '../lib/canonicalJson.js';
import { UnsafeUrlError, validateUpstreamUrl, type UrlPolicy } from './addressPolicy.js';
import { createSafeFetch, type FetchLike, type Resolver } from './safeFetch.js';
import { UpstreamError } from './upstreamError.js';

export interface UpstreamLimits {
  /** Whole operation: connect, initialize, every page and every body read. */
  deadlineMs: number;
  /** Per HTTP request: time until response headers arrive. */
  headersTimeoutMs: number;
  /** Per HTTP response body. */
  maxResponseBytes: number;
  maxToolPages: number;
  maxTools: number;
}

export const DEFAULT_UPSTREAM_LIMITS: UpstreamLimits = {
  deadlineMs: 15_000,
  headersTimeoutMs: 10_000,
  maxResponseBytes: 2 * 1024 * 1024,
  maxToolPages: 20,
  maxTools: 1000,
};

/** Where to connect and which (already decrypted) headers to send. */
export interface UpstreamTarget {
  url: string;
  headers: Readonly<Record<string, string>>;
}

export interface DiscoveredTool {
  name: string;
  title?: string | undefined;
  description?: string | undefined;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown> | undefined;
}

export interface DiscoveryResult {
  serverInfo: { name: string; version: string };
  protocolVersion: string | undefined;
  tools: DiscoveredTool[];
  latencyMs: number;
}

/** A tool call whose arguments were validated and frozen by validateToolArguments. */
export interface ToolCallRequest {
  /** Exact upstream tool name. */
  name: string;
  arguments: Readonly<Record<string, unknown>>;
  /** SHA-256 of the canonical JSON of `arguments`, as returned by validation. */
  argumentsHash: string;
}

export interface ToolCallOutcome {
  result: Pick<CallToolResult, 'content' | 'structuredContent' | 'isError'>;
  latencyMs: number;
}

/**
 * Thrown by callTool. `dispatched` tells whether the tools/call request may
 * have reached the upstream server: when it is true, the tool may or may not
 * have run, and the outcome is unknown.
 */
export class ToolCallError extends Error {
  override readonly name = 'ToolCallError';
  constructor(
    readonly upstream: UpstreamError,
    readonly dispatched: boolean,
    readonly latencyMs: number,
  ) {
    super(upstream.message);
  }
}

/** beforeDispatch declined: the call was not sent. */
export class DispatchCancelled extends Error {
  override readonly name = 'DispatchCancelled';
  constructor() {
    super('The tool call was cancelled before dispatch');
  }
}

export interface ToolCallOptions {
  /**
   * Runs inside the upstream session after it is initialized, immediately
   * before tools/call is written. Returning false cancels the call (callTool
   * then rejects with DispatchCancelled and nothing is sent).
   */
  beforeDispatch?: () => Promise<boolean>;
  /**
   * Aborting it before tools/call is written cancels the call: callTool
   * rejects with DispatchCancelled and nothing is sent. Once the call has been written it no
   * longer has any effect: the call then runs to completion or to the
   * deadline, so that its real outcome is known.
   */
  signal?: AbortSignal;
}

/** The arguments presented for execution do not match their validated hash. */
export class ArgumentsIntegrityError extends Error {
  override readonly name = 'ArgumentsIntegrityError';
  constructor() {
    super('Tool arguments do not match their validated hash');
  }
}

export interface UpstreamConnector {
  discoverTools(target: UpstreamTarget): Promise<DiscoveryResult>;
  /**
   * Executes one tool call exactly as given, at most once: it is never
   * retried, whatever the failure.
   */
  callTool(
    target: UpstreamTarget,
    call: ToolCallRequest,
    options?: ToolCallOptions,
  ): Promise<ToolCallOutcome>;
}

export interface UpstreamConnectorOptions {
  policy: UrlPolicy;
  limits?: Partial<UpstreamLimits>;
  /** Test hooks; production uses system DNS and the public-address policy. */
  resolve?: Resolver;
  isAllowedAddress?: (address: string) => boolean;
}

const CLIENT_INFO = { name: 'gatemcp', version: '0.1.0' };

/** Maps anything thrown while talking to an upstream to a safe UpstreamError. */
export function toUpstreamError(error: unknown): UpstreamError {
  if (error instanceof UpstreamError) return error;
  if (error instanceof StreamableHTTPError) {
    const status = error.code;
    if (status === 401 || status === 403) return new UpstreamError('AUTH_REJECTED', status);
    if (status !== undefined && status >= 400) return new UpstreamError('HTTP_ERROR', status);
    return new UpstreamError('PROTOCOL_ERROR');
  }
  if (error instanceof McpError || error instanceof $ZodError || error instanceof SyntaxError) {
    return new UpstreamError('PROTOCOL_ERROR');
  }
  return new UpstreamError('CONNECTION_FAILED');
}

/**
 * Opens one short-lived MCP session, runs `fn`, and always releases it:
 * the session is terminated (best effort) and the client closed, on success
 * and on failure. There is no connection pool; each call uses fresh sockets.
 */
async function withSession<T>(
  options: UpstreamConnectorOptions,
  limits: UpstreamLimits,
  target: UpstreamTarget,
  fn: (client: Client, signal: AbortSignal) => Promise<T>,
  /**
   * Cancels while the session is being opened (in-flight requests are
   * aborted). Once it is open, `fn` checks the signal itself, so that the
   * session can still be terminated cleanly.
   */
  cancel?: AbortSignal,
): Promise<T> {
  let url: URL;
  try {
    ({ url } = validateUpstreamUrl(target.url, options.policy));
  } catch (error) {
    if (error instanceof UnsafeUrlError) throw new UpstreamError('INVALID_URL');
    throw error;
  }

  const controller = new AbortController();
  const deadline = setTimeout(() => {
    controller.abort(new UpstreamError('TIMEOUT'));
  }, limits.deadlineMs);
  let connected = false;
  const onCancel = () => {
    if (!connected) controller.abort(new DispatchCancelled());
  };
  cancel?.addEventListener('abort', onCancel, { once: true });

  const safeFetch = createSafeFetch({
    policy: options.policy,
    origin: url.origin,
    headers: target.headers,
    signal: controller.signal,
    headersTimeoutMs: limits.headersTimeoutMs,
    maxResponseBytes: limits.maxResponseBytes,
    resolve: options.resolve,
    isAllowedAddress: options.isAllowedAddress,
  });
  // The optional standalone SSE stream (GET) is only for server-initiated
  // messages, which one-shot discovery does not need. Answering 405 locally,
  // which the specification allows, keeps no long-lived stream open.
  const fetchWithoutGet: FetchLike = (input, init) =>
    (init?.method ?? 'GET') === 'GET'
      ? Promise.resolve(new Response(null, { status: 405 }))
      : safeFetch(input, init);

  const transport = new StreamableHTTPClientTransport(url, {
    fetch: fetchWithoutGet,
    redirectPolicy: 'same-origin',
    reconnectionOptions: {
      maxRetries: 0,
      initialReconnectionDelay: 1000,
      maxReconnectionDelay: 1000,
      reconnectionDelayGrowFactor: 1,
    },
  });
  const client = new Client(CLIENT_INFO, { capabilities: {} });
  let firstError: unknown;
  // Transport errors outside a request (e.g. a broken SSE response stream)
  // fail the whole operation immediately instead of waiting for the deadline.
  client.onerror = (error) => {
    firstError ??= error;
    controller.abort(toUpstreamError(error));
  };

  try {
    await client.connect(transport, { signal: controller.signal, timeout: limits.deadlineMs });
    connected = true;
    return await fn(client, controller.signal);
  } catch (error) {
    if (error instanceof ArgumentsIntegrityError || error instanceof DispatchCancelled) throw error;
    const reason: unknown = controller.signal.aborted ? controller.signal.reason : undefined;
    if (reason instanceof DispatchCancelled) throw reason;
    throw toUpstreamError(reason ?? firstError ?? error);
  } finally {
    clearTimeout(deadline);
    cancel?.removeEventListener('abort', onCancel);
    if (transport.sessionId !== undefined && !controller.signal.aborted) {
      await transport.terminateSession().catch(() => undefined);
    }
    await client.close().catch(() => undefined);
    controller.abort(new UpstreamError('TIMEOUT'));
  }
}

/**
 * Lists every tool of an upstream server, following pagination with a page
 * limit, a tool limit and protection against repeated cursors.
 */
async function listAllTools(
  client: Client,
  signal: AbortSignal,
  limits: UpstreamLimits,
): Promise<DiscoveredTool[]> {
  if (!client.getServerCapabilities()?.tools) return [];

  const tools: DiscoveredTool[] = [];
  const names = new Set<string>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; ; page++) {
    if (page >= limits.maxToolPages) throw new UpstreamError('TOO_MANY_PAGES');
    // A plain request (not client.listTools) so that upstream output schemas
    // are not compiled into validators during discovery.
    const result = await client.request(
      { method: 'tools/list', params: cursor === undefined ? {} : { cursor } },
      ListToolsResultSchema,
      { signal, timeout: limits.deadlineMs },
    );
    for (const tool of result.tools) {
      if (names.has(tool.name)) throw new UpstreamError('PROTOCOL_ERROR');
      names.add(tool.name);
      tools.push({
        name: tool.name,
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: tool.annotations,
      });
    }
    if (tools.length > limits.maxTools) throw new UpstreamError('TOO_MANY_TOOLS');
    if (result.nextCursor === undefined) return tools;
    if (seenCursors.has(result.nextCursor)) throw new UpstreamError('REPEATED_CURSOR');
    seenCursors.add(result.nextCursor);
    cursor = result.nextCursor;
  }
}

/**
 * Re-encodes the arguments and compares them with the hash produced by
 * validation. Throws (so nothing is sent) on any difference.
 */
export function assertArgumentsIntegrity(call: ToolCallRequest): void {
  let encoded: string;
  try {
    encoded = canonicalJson(call.arguments);
  } catch {
    throw new ArgumentsIntegrityError();
  }
  if (!Object.isFrozen(call.arguments) || sha256Hex(encoded) !== call.argumentsHash) {
    throw new ArgumentsIntegrityError();
  }
}

export function createUpstreamConnector(options: UpstreamConnectorOptions): UpstreamConnector {
  const limits: UpstreamLimits = { ...DEFAULT_UPSTREAM_LIMITS, ...options.limits };
  return {
    callTool: async (target, call, callOptions = {}) => {
      // Checked before any connection is opened, and again right before the
      // request is written, so arguments that differ from what was validated
      // are never sent.
      assertArgumentsIntegrity(call);
      const started = performance.now();
      const elapsed = () => Math.round(performance.now() - started);
      let dispatched = false;
      const cancel = callOptions.signal;
      if (cancel?.aborted) throw new DispatchCancelled();
      try {
        const result = await withSession(
          options,
          limits,
          target,
          async (client, signal) => {
            if (!client.getServerCapabilities()?.tools) throw new UpstreamError('PROTOCOL_ERROR');
            const cancelled = () => cancel?.aborted === true;
            if (cancelled()) throw new DispatchCancelled();
            if (callOptions.beforeDispatch && !(await callOptions.beforeDispatch())) {
              throw new DispatchCancelled();
            }
            if (cancelled()) throw new DispatchCancelled();
            // A function, not a property read: TypeScript would otherwise keep
            // the narrowing below across awaits, while the signal can abort.
            const aborted = () => signal.aborted;
            if (aborted()) throw signal.reason;
            assertArgumentsIntegrity(call);
            dispatched = true;
            // A plain request (not client.callTool): it does not fetch or
            // compile upstream output schemas, and it is sent exactly once.
            try {
              return await client.request(
                { method: 'tools/call', params: { name: call.name, arguments: call.arguments } },
                CallToolResultSchema,
                { signal, timeout: limits.deadlineMs },
              );
            } catch (error) {
              // A JSON-RPC error answer is the server refusing the call. Its
              // message is upstream text and is discarded.
              if (error instanceof McpError && !aborted()) {
                const code: number = error.code;
                if (code === (ErrorCode.RequestTimeout as number)) {
                  throw new UpstreamError('TIMEOUT');
                }
                if (code === (ErrorCode.ConnectionClosed as number)) {
                  throw new UpstreamError('CONNECTION_FAILED');
                }
                throw new UpstreamError('TOOL_CALL_REJECTED');
              }
              throw error;
            }
          },
          cancel,
        );
        return {
          result: {
            content: result.content,
            ...(result.structuredContent !== undefined && {
              structuredContent: result.structuredContent,
            }),
            ...(result.isError !== undefined && { isError: result.isError }),
          },
          latencyMs: elapsed(),
        };
      } catch (error) {
        if (error instanceof ArgumentsIntegrityError || error instanceof DispatchCancelled) {
          throw error;
        }
        throw new ToolCallError(toUpstreamError(error), dispatched, elapsed());
      }
    },
    discoverTools: (target) => {
      const started = performance.now();
      return withSession(options, limits, target, async (client, signal) => {
        const tools = await listAllTools(client, signal, limits);
        const info = client.getServerVersion();
        return {
          serverInfo: { name: info?.name ?? '', version: info?.version ?? '' },
          protocolVersion: transportProtocolVersion(client),
          tools,
          latencyMs: Math.round(performance.now() - started),
        };
      });
    },
  };
}

function transportProtocolVersion(client: Client): string | undefined {
  const transport = client.transport;
  return transport instanceof StreamableHTTPClientTransport ? transport.protocolVersion : undefined;
}
