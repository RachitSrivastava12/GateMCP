import { McpError } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';
import { canonicalJson, hashArguments } from '../../src/lib/canonicalJson.js';
import {
  ArgumentsIntegrityError,
  createUpstreamConnector,
  DispatchCancelled,
  ToolCallError,
  type ToolCallRequest,
  type UpstreamLimits,
} from '../../src/mcp/upstreamClient.js';
import { validateToolArguments } from '../../src/policy/toolArguments.js';
import {
  startMcpFixture,
  startRawMcpServer,
  startTrackedServer,
  type McpFixtureOptions,
  type TrackedHttpServer,
} from '../helpers/mcpFixture.js';

let servers: TrackedHttpServer[] = [];
afterEach(async () => {
  await Promise.all(servers.map((s) => s.close()));
  servers = [];
});

async function fixture(options?: McpFixtureOptions) {
  const server = await startMcpFixture(options);
  servers.push(server);
  return server;
}

function connector(origins: string[], limits: Partial<UpstreamLimits> = {}) {
  return createUpstreamConnector({ policy: { devLoopbackOrigins: origins }, limits });
}

/** A call prepared the way the gateway prepares one: validated, frozen, hashed. */
function validatedCall(name: string, args: Record<string, unknown>): ToolCallRequest {
  const result = validateToolArguments({ type: 'object' }, args);
  if (!result.valid) throw new Error('fixture arguments must be valid');
  return { name, arguments: result.arguments, argumentsHash: result.argumentsHash };
}

async function callError(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('expected the call to fail');
    },
    (error: unknown) => error,
  );
}

describe('upstream tool execution against a real SDK server', () => {
  it.each([
    ['SSE responses', false],
    ['JSON responses', true],
  ])('sends exactly the validated arguments once (%s)', async (_label, jsonResponse) => {
    const mcp = await fixture({ jsonResponse });
    const args = { z: 1, a: { nested: ['x', { k: true }] }, unicode: 'é ', n: -0.5 };
    const call = validatedCall('tool_000', args);

    const outcome = await connector([mcp.origin]).callTool({ url: mcp.url, headers: {} }, call);

    expect(mcp.calls).toHaveLength(1);
    const received = mcp.calls[0];
    expect(received?.name).toBe('tool_000');
    expect(received?.arguments).toEqual(args);
    expect(hashArguments(received?.arguments ?? {})).toBe(call.argumentsHash);
    expect(outcome.result.content).toEqual([
      { type: 'text', text: JSON.stringify({ name: 'tool_000', arguments: received?.arguments }) },
    ]);
    expect(outcome.latencyMs).toBeGreaterThanOrEqual(0);
    await mcp.waitForNoSockets();
    expect(mcp.activeSessions()).toBe(0);
  });

  it('relays structured content and tool-level errors', async () => {
    const mcp = await fixture({
      callTool: () => ({
        content: [{ type: 'text', text: 'failed' }],
        structuredContent: { reason: 'nope' },
        isError: true,
      }),
    });
    const outcome = await connector([mcp.origin]).callTool(
      { url: mcp.url, headers: {} },
      validatedCall('tool_000', {}),
    );
    expect(outcome.result).toEqual({
      content: [{ type: 'text', text: 'failed' }],
      structuredContent: { reason: 'nope' },
      isError: true,
    });
  });

  it('refuses arguments that do not match their hash without contacting the server', async () => {
    const mcp = await fixture();
    const call = validatedCall('tool_000', { id: 'a' });
    const tampered = [
      { ...call, argumentsHash: hashArguments({ id: 'b' }) },
      // Unfrozen arguments (not produced by validation) are refused too.
      { ...call, arguments: { id: 'a' } },
      { ...call, arguments: Object.freeze({ id: 'b' }) },
    ];
    for (const request of tampered) {
      const error = await callError(
        connector([mcp.origin]).callTool({ url: mcp.url, headers: {} }, request),
      );
      expect(error).toBeInstanceOf(ArgumentsIntegrityError);
    }
    expect(mcp.requests).toHaveLength(0);
    expect(mcp.calls).toHaveLength(0);
  });

  it('runs beforeDispatch inside the initialized session and sends nothing when it declines', async () => {
    const mcp = await fixture();
    let sessionsDuringCheck = -1;
    const error = await callError(
      connector([mcp.origin]).callTool(
        { url: mcp.url, headers: {} },
        validatedCall('tool_000', {}),
        {
          beforeDispatch: () => {
            sessionsDuringCheck = mcp.activeSessions();
            return Promise.resolve(false);
          },
        },
      ),
    );
    expect(error).toBeInstanceOf(DispatchCancelled);
    expect(sessionsDuringCheck).toBe(1);
    expect(mcp.calls).toHaveLength(0);
    await mcp.waitForNoSockets();
  });

  it('does not dispatch when the deadline passes during beforeDispatch', async () => {
    const mcp = await fixture();
    const error = await callError(
      connector([mcp.origin], { deadlineMs: 300 }).callTool(
        { url: mcp.url, headers: {} },
        validatedCall('tool_000', {}),
        {
          beforeDispatch: () =>
            new Promise((resolve) =>
              setTimeout(() => {
                resolve(true);
              }, 500),
            ),
        },
      ),
    );
    expect(error).toBeInstanceOf(ToolCallError);
    expect((error as ToolCallError).dispatched).toBe(false);
    expect((error as ToolCallError).upstream.code).toBe('TIMEOUT');
    expect(mcp.calls).toHaveLength(0);
  });

  it('reports a JSON-RPC error answer as TOOL_CALL_REJECTED with an unknown outcome and no upstream text', async () => {
    const mcp = await fixture({
      callTool: () => {
        throw new McpError(-32602, 'upstream secret detail sk_live_123');
      },
    });
    const error = await callError(
      connector([mcp.origin]).callTool(
        { url: mcp.url, headers: {} },
        validatedCall('tool_000', {}),
      ),
    );
    expect(error).toBeInstanceOf(ToolCallError);
    const failure = error as ToolCallError;
    expect(failure.upstream.code).toBe('TOOL_CALL_REJECTED');
    expect(failure.dispatched).toBe(true);
    expect(JSON.stringify({ m: failure.message, u: failure.upstream.message })).not.toContain(
      'sk_live_123',
    );
    expect(mcp.calls).toHaveLength(1);
  });

  it('times out a slow tool once and never retries it', async () => {
    let release: () => void = () => undefined;
    const mcp = await fixture({
      callTool: () =>
        new Promise((resolve) => {
          release = () => {
            resolve({ content: [] });
          };
        }),
    });
    const error = await callError(
      connector([mcp.origin], { deadlineMs: 400 }).callTool(
        { url: mcp.url, headers: {} },
        validatedCall('tool_000', {}),
      ),
    );
    expect(error).toBeInstanceOf(ToolCallError);
    expect((error as ToolCallError).upstream.code).toBe('TIMEOUT');
    expect((error as ToolCallError).dispatched).toBe(true);
    // Wait well past the deadline: no second attempt arrives.
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(mcp.calls).toHaveLength(1);
    release();
  });

  it('reports failures before dispatch as not dispatched', async () => {
    // Nothing listens on this origin's port once the server is closed.
    const closed = await startTrackedServer((_req, res) => res.end());
    const { url, origin } = closed;
    await closed.close();
    const error = await callError(
      connector([origin]).callTool({ url, headers: {} }, validatedCall('tool_000', {})),
    );
    expect(error).toBeInstanceOf(ToolCallError);
    expect((error as ToolCallError).dispatched).toBe(false);
    expect((error as ToolCallError).upstream.code).toBe('CONNECTION_FAILED');
  });

  it('keeps the SSRF policy: a private address is refused before any request', async () => {
    const mcp = await fixture();
    // Not covered by the development loopback exception.
    const error = await callError(
      connector([]).callTool({ url: mcp.url, headers: {} }, validatedCall('tool_000', {})),
    );
    expect(error).toBeInstanceOf(ToolCallError);
    expect((error as ToolCallError).dispatched).toBe(false);
    expect(['INVALID_URL', 'BLOCKED_ADDRESS']).toContain((error as ToolCallError).upstream.code);
    expect(mcp.requests).toHaveLength(0);
  });

  it('never follows a redirect on a tool call', async () => {
    const target = await fixture();
    const redirector = await startTrackedServer((_req, res) => {
      res.writeHead(307, { location: target.url }).end();
    });
    servers.push(redirector);
    const error = await callError(
      connector([redirector.origin, target.origin]).callTool(
        { url: redirector.url, headers: {} },
        validatedCall('tool_000', {}),
      ),
    );
    expect(error).toBeInstanceOf(ToolCallError);
    expect((error as ToolCallError).upstream.code).toBe('REDIRECT');
    expect(target.requests).toHaveLength(0);
  });

  it('sends the configured upstream credential only to the upstream server', async () => {
    const mcp = await fixture({ requireHeader: { name: 'X-Api-Key', value: 'k-123' } });
    await connector([mcp.origin]).callTool(
      { url: mcp.url, headers: { 'X-Api-Key': 'k-123' } },
      validatedCall('tool_000', {}),
    );
    expect(mcp.calls).toHaveLength(1);
    expect(mcp.requests.every((r) => r.headers['x-api-key'] === 'k-123')).toBe(true);
  });

  it('the canonical encoding of the sent arguments is the hashed encoding', () => {
    const call = validatedCall('t', { b: [1, 2], a: 'x' });
    expect(canonicalJson(call.arguments)).toBe('{"a":"x","b":[1,2]}');
  });
});

describe('tool results from a misbehaving upstream server', () => {
  async function raw(body: (id: unknown) => string) {
    const server = await startRawMcpServer(body);
    servers.push(server);
    return server;
  }
  const answer = (id: unknown, result: unknown) => JSON.stringify({ jsonrpc: '2.0', id, result });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

  it.each([
    ['content that is not an array', (id: unknown) => answer(id, { content: 'nope' })],
    ['a result that is not an object', (id: unknown) => answer(id, 42)],
    [
      'structuredContent that is not an object',
      (id: unknown) => answer(id, { content: [], structuredContent: [1, 2] }),
    ],
    [
      'a content block of an unknown type',
      (id: unknown) => answer(id, { content: [{ type: 'x' }] }),
    ],
    ['truncated JSON', () => '{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text"'],
  ])('fails safely on %s: sent once, outcome unknown, nothing echoed', async (_label, body) => {
    const server = await raw(body);
    const error = await callError(
      connector([server.origin]).callTool(
        { url: server.url, headers: {} },
        validatedCall('tool_000', { id: 'a' }),
      ),
    );
    expect(error).toBeInstanceOf(ToolCallError);
    const failure = error as ToolCallError;
    expect(failure.dispatched).toBe(true);
    expect(failure.upstream.code).toBe('PROTOCOL_ERROR');
    expect(failure.message).toBe(failure.upstream.message);
    await settle();
    expect(server.toolCalls()).toBe(1);
    await server.waitForNoSockets();
  });

  it('fails safely on an oversized result without buffering it whole', async () => {
    const server = await raw((id) =>
      answer(id, { content: [{ type: 'text', text: 'x'.repeat(3 * 1024 * 1024) }] }),
    );
    const error = await callError(
      connector([server.origin]).callTool(
        { url: server.url, headers: {} },
        validatedCall('tool_000', { id: 'a' }),
      ),
    );
    expect(error).toBeInstanceOf(ToolCallError);
    expect((error as ToolCallError).dispatched).toBe(true);
    expect((error as ToolCallError).upstream.code).toBe('RESPONSE_TOO_LARGE');
    await settle();
    expect(server.toolCalls()).toBe(1);
  });

  it('parses a very deeply nested result without overflowing the stack', async () => {
    // Under the 2 MiB limit; the gateway then refuses to relay it (too deep).
    const depth = 200_000;
    const server = await raw(
      (id) =>
        `{"jsonrpc":"2.0","id":${JSON.stringify(id)},"result":{"content":[],"structuredContent":{"a":${'['.repeat(depth)}${']'.repeat(depth)}}}}`,
    );
    const outcome = await connector([server.origin]).callTool(
      { url: server.url, headers: {} },
      validatedCall('tool_000', { id: 'a' }),
    );
    expect(outcome.result.structuredContent).toHaveProperty('a');
    expect(server.toolCalls()).toBe(1);
  });
});

describe('cancellation before dispatch', () => {
  it('sends nothing when the signal is already aborted', async () => {
    const mcp = await fixture();
    const error = await callError(
      connector([mcp.origin]).callTool(
        { url: mcp.url, headers: {} },
        validatedCall('tool_000', {}),
        { signal: AbortSignal.abort() },
      ),
    );
    expect(error).toBeInstanceOf(DispatchCancelled);
    expect(mcp.requests).toHaveLength(0);
  });

  it('cancels during beforeDispatch, sends nothing and still terminates the session', async () => {
    const mcp = await fixture();
    const controller = new AbortController();
    const error = await callError(
      connector([mcp.origin]).callTool(
        { url: mcp.url, headers: {} },
        validatedCall('tool_000', {}),
        {
          signal: controller.signal,
          beforeDispatch: () => {
            controller.abort();
            return Promise.resolve(true);
          },
        },
      ),
    );
    expect(error).toBeInstanceOf(DispatchCancelled);
    expect(mcp.calls).toHaveLength(0);
    expect(mcp.activeSessions()).toBe(0);
    await mcp.waitForNoSockets();
  });

  it('aborts a session that is still being opened', async () => {
    // Accepts the connection but never answers initialize.
    const stalled = await startTrackedServer(() => undefined);
    servers.push(stalled);
    const controller = new AbortController();
    setTimeout(() => {
      controller.abort();
    }, 100);
    const started = Date.now();
    const error = await callError(
      connector([stalled.origin]).callTool(
        { url: stalled.url, headers: {} },
        validatedCall('tool_000', {}),
        { signal: controller.signal },
      ),
    );
    expect(error).toBeInstanceOf(DispatchCancelled);
    expect(Date.now() - started).toBeLessThan(2_000);
    await stalled.waitForNoSockets();
  });

  it('has no effect once the call has been sent: it runs to completion', async () => {
    const controller = new AbortController();
    const mcp = await fixture({
      callTool: async () => {
        controller.abort();
        await new Promise((resolve) => setTimeout(resolve, 100));
        return { content: [{ type: 'text', text: 'finished' }] };
      },
    });
    const outcome = await connector([mcp.origin]).callTool(
      { url: mcp.url, headers: {} },
      validatedCall('tool_000', {}),
      { signal: controller.signal },
    );
    expect(outcome.result.content).toEqual([{ type: 'text', text: 'finished' }]);
    expect(mcp.calls).toHaveLength(1);
  });
});
