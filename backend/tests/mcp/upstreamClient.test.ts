import { afterEach, describe, expect, it } from 'vitest';
import {
  createUpstreamConnector,
  type UpstreamLimits,
  type UpstreamTarget,
} from '../../src/mcp/upstreamClient.js';
import { UpstreamError } from '../../src/mcp/upstreamError.js';
import {
  makeTools,
  startMcpFixture,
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

function connector(origin: string, limits: Partial<UpstreamLimits> = {}) {
  return createUpstreamConnector({ policy: { devLoopbackOrigins: [origin] }, limits });
}

async function discoveryError(
  origin: string,
  target: UpstreamTarget,
  limits?: Partial<UpstreamLimits>,
): Promise<UpstreamError> {
  const error: unknown = await connector(origin, limits)
    .discoverTools(target)
    .then(
      () => undefined,
      (e: unknown) => e,
    );
  expect(error).toBeInstanceOf(UpstreamError);
  return error as UpstreamError;
}

describe('upstream MCP discovery against a real SDK server', () => {
  it.each([
    ['SSE responses', false],
    ['JSON responses', true],
  ])('initializes and lists tools with input schemas (%s)', async (_label, jsonResponse) => {
    const mcp = await fixture({ jsonResponse });
    const result = await connector(mcp.origin).discoverTools({ url: mcp.url, headers: {} });

    expect(result.serverInfo).toEqual({ name: 'fixture-mcp', version: '1.2.3' });
    expect(result.protocolVersion).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(result.tools.map((t) => t.name)).toEqual(['tool_000', 'tool_001', 'tool_002']);
    expect(result.tools[0]).toMatchObject({
      description: 'Fixture tool 0',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string', description: 'Record id' } },
        required: ['id'],
      },
    });
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);

    // The session was terminated and every socket released.
    expect(mcp.activeSessions()).toBe(0);
    expect(mcp.requests.some((r) => r.method === 'DELETE')).toBe(true);
    // The optional standalone SSE stream is never opened.
    expect(mcp.requests.some((r) => r.method === 'GET')).toBe(false);
    await mcp.waitForNoSockets();
  });

  it('sends the authentication header on every request', async () => {
    const header = { name: 'X-Api-Key', value: 'fixture-key-7Hq2' };
    const mcp = await fixture({ requireHeader: header });
    const result = await connector(mcp.origin).discoverTools({
      url: mcp.url,
      headers: { [header.name]: header.value },
    });
    expect(result.tools).toHaveLength(3);
    expect(mcp.requests.every((r) => r.headers['x-api-key'] === header.value)).toBe(true);
  });

  it('reports rejected credentials and releases the connection', async () => {
    const mcp = await fixture({ requireHeader: { name: 'Authorization', value: 'Bearer right' } });
    const error = await discoveryError(mcp.origin, {
      url: mcp.url,
      headers: { Authorization: 'Bearer wrong' },
    });
    expect(error.code).toBe('AUTH_REJECTED');
    expect(error.httpStatus).toBe(401);
    expect(error.message).not.toContain('wrong');
    await mcp.waitForNoSockets();
  });

  it('follows pagination across pages', async () => {
    const mcp = await fixture({ tools: makeTools(25), pageSize: 4 });
    const result = await connector(mcp.origin).discoverTools({ url: mcp.url, headers: {} });
    expect(result.tools).toHaveLength(25);
    expect(new Set(result.tools.map((t) => t.name)).size).toBe(25);
    expect(mcp.activeSessions()).toBe(0);
  });

  it('stops on a repeated cursor', async () => {
    const mcp = await fixture({ cursorMode: 'repeat' });
    const error = await discoveryError(mcp.origin, { url: mcp.url, headers: {} });
    expect(error.code).toBe('REPEATED_CURSOR');
    expect(mcp.activeSessions()).toBe(0);
    await mcp.waitForNoSockets();
  });

  it('stops after the page limit', async () => {
    const mcp = await fixture({ cursorMode: 'endless' });
    const error = await discoveryError(
      mcp.origin,
      { url: mcp.url, headers: {} },
      { maxToolPages: 5 },
    );
    expect(error.code).toBe('TOO_MANY_PAGES');
    // initialize + initialized + 5 pages + DELETE
    expect(mcp.requests.length).toBeLessThanOrEqual(8);
    expect(mcp.activeSessions()).toBe(0);
  });

  it('stops after the tool limit', async () => {
    const mcp = await fixture({ tools: makeTools(30), pageSize: 10 });
    const error = await discoveryError(mcp.origin, { url: mcp.url, headers: {} }, { maxTools: 15 });
    expect(error.code).toBe('TOO_MANY_TOOLS');
  });

  it('bounds the size of responses', async () => {
    const mcp = await fixture({ tools: makeTools(50) });
    const error = await discoveryError(
      mcp.origin,
      { url: mcp.url, headers: {} },
      { maxResponseBytes: 2000 },
    );
    expect(error.code).toBe('RESPONSE_TOO_LARGE');
    await mcp.waitForNoSockets();
  });

  it('refuses a URL outside the policy without connecting', async () => {
    const error = await discoveryError('http://127.0.0.1:1', {
      url: 'https://169.254.169.254/mcp',
      headers: {},
    });
    expect(error.code).toBe('INVALID_URL');
  });
});

describe('upstream MCP discovery against misbehaving servers', () => {
  async function raw(handler: Parameters<typeof startTrackedServer>[0]) {
    const server = await startTrackedServer(handler);
    servers.push(server);
    return server;
  }

  it.each([
    ['non-JSON body', 'application/json', 'this is not json'],
    ['non-JSON-RPC JSON', 'application/json', '{"hello":"world"}'],
    ['unexpected content type', 'text/html', '<html></html>'],
    [
      'invalid initialize result',
      'application/json',
      '{"jsonrpc":"2.0","id":0,"result":{"capabilities":"nope"}}',
    ],
  ])('rejects a %s', async (_label, contentType, body) => {
    const server = await raw((_req, res) => {
      res.writeHead(200, { 'content-type': contentType }).end(body);
    });
    const error = await discoveryError(server.origin, { url: server.url, headers: {} });
    expect(error.code).toBe('PROTOCOL_ERROR');
    expect(error.message).not.toContain(body);
    await server.waitForNoSockets();
  });

  it('does not echo upstream error bodies', async () => {
    const server = await raw((req, res) => {
      res
        .writeHead(500, { 'content-type': 'text/plain' })
        .end(`echo ${String(req.headers['x-api-key'])}`);
    });
    const error = await discoveryError(server.origin, {
      url: server.url,
      headers: { 'X-Api-Key': 'super-secret-value' },
    });
    expect(error.code).toBe('HTTP_ERROR');
    expect(error.httpStatus).toBe(500);
    expect(`${JSON.stringify(error)} ${error.message} ${String(error.stack)}`).not.toContain(
      'super-secret-value',
    );
  });

  it('refuses redirects', async () => {
    const server = await raw((_req, res) => {
      res.writeHead(307, { location: '/elsewhere' }).end();
    });
    const error = await discoveryError(server.origin, { url: server.url, headers: {} });
    expect(error.code).toBe('REDIRECT');
  });

  it('enforces the overall deadline while a response body stalls', async () => {
    const server = await raw((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(': keep-alive\n\n');
    });
    const started = Date.now();
    const error = await discoveryError(
      server.origin,
      { url: server.url, headers: {} },
      { deadlineMs: 300 },
    );
    expect(error.code).toBe('TIMEOUT');
    expect(Date.now() - started).toBeLessThan(2000);
    await server.waitForNoSockets();
  });

  it('enforces the headers timeout when the server never answers', async () => {
    const server = await raw(() => {
      /* hang */
    });
    const error = await discoveryError(
      server.origin,
      { url: server.url, headers: {} },
      { headersTimeoutMs: 200 },
    );
    expect(error.code).toBe('TIMEOUT');
    await server.waitForNoSockets();
  });

  it('reports an unreachable server', async () => {
    const server = await raw((_req, res) => res.end());
    const { origin, url } = server;
    await server.close();
    servers = [];
    const error = await discoveryError(origin, { url, headers: {} });
    expect(error.code).toBe('CONNECTION_FAILED');
  });
});
