import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSafeFetch, pinnedLookup, type Resolver } from '../../src/mcp/safeFetch.js';
import { UpstreamError } from '../../src/mcp/upstreamError.js';
import { startTrackedServer, type TrackedHttpServer } from '../helpers/mcpFixture.js';

const STRICT = { devLoopbackOrigins: [] };
let servers: TrackedHttpServer[] = [];

afterEach(async () => {
  await Promise.all(servers.map((s) => s.close()));
  servers = [];
});

async function serve(handler: Parameters<typeof startTrackedServer>[0]) {
  const server = await startTrackedServer(handler);
  servers.push(server);
  return server;
}

function fetchFor(
  server: { origin: string },
  overrides: Partial<Parameters<typeof createSafeFetch>[0]> = {},
) {
  return createSafeFetch({
    policy: { devLoopbackOrigins: [server.origin] },
    origin: server.origin,
    signal: new AbortController().signal,
    headersTimeoutMs: 2000,
    maxResponseBytes: 1024,
    ...overrides,
  });
}

async function expectUpstreamError(promise: Promise<unknown>, code: string) {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(UpstreamError);
  expect((error as UpstreamError).code).toBe(code);
}

describe('safe fetch: address checks and DNS', () => {
  const origin = 'https://mcp.example.com';

  it.each([
    [['127.0.0.1']],
    [['10.0.0.5']],
    [['169.254.169.254']],
    [['::1']],
    [['::ffff:127.0.0.1']],
    [['fd00:ec2::254']],
    // One bad answer among good ones is enough to refuse.
    [['93.184.215.14', '127.0.0.1']],
    [['2606:4700:4700::1111', 'fe80::1']],
  ])('refuses a host that resolves to %j', async (addresses) => {
    const resolve = vi.fn<Resolver>(() =>
      Promise.resolve(
        addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
      ),
    );
    const safeFetch = createSafeFetch({
      policy: STRICT,
      origin,
      signal: new AbortController().signal,
      headersTimeoutMs: 1000,
      maxResponseBytes: 1024,
      resolve,
    });
    await expectUpstreamError(safeFetch(`${origin}/mcp`, { method: 'POST' }), 'BLOCKED_ADDRESS');
    expect(resolve).toHaveBeenCalledWith('mcp.example.com');
  });

  it('reports DNS failures and empty answers', async () => {
    for (const resolve of [
      () => Promise.reject(new Error('ENOTFOUND mcp.example.com')),
      () => Promise.resolve([]),
    ]) {
      const safeFetch = createSafeFetch({
        policy: STRICT,
        origin,
        signal: new AbortController().signal,
        headersTimeoutMs: 1000,
        maxResponseBytes: 1024,
        resolve,
      });
      await expectUpstreamError(safeFetch(`${origin}/mcp`), 'DNS_FAILURE');
    }
  });

  it('refuses requests to any other origin, and unsafe URLs, before resolving', async () => {
    const resolve = vi.fn<Resolver>();
    const safeFetch = createSafeFetch({
      policy: STRICT,
      origin,
      signal: new AbortController().signal,
      headersTimeoutMs: 1000,
      maxResponseBytes: 1024,
      resolve,
    });
    await expectUpstreamError(safeFetch('https://other.example.com/mcp'), 'INVALID_URL');
    await expectUpstreamError(safeFetch('https://mcp.example.com:444/mcp'), 'INVALID_URL');
    expect(resolve).not.toHaveBeenCalled();

    const literal = createSafeFetch({
      policy: STRICT,
      origin: 'https://169.254.169.254',
      signal: new AbortController().signal,
      headersTimeoutMs: 1000,
      maxResponseBytes: 1024,
    });
    await expectUpstreamError(literal('https://169.254.169.254/latest'), 'INVALID_URL');
  });

  it('connects to the validated address, resolving only once (DNS rebinding)', async () => {
    // A TCP listener stands in for the "validated" host. The rebinding resolver
    // would answer with a different address on a second lookup.
    let connections = 0;
    const tcp = createNetServer((socket) => {
      connections++;
      socket.destroy();
    });
    await new Promise<void>((resolve) => tcp.listen(0, '127.0.0.1', resolve));
    const { port } = tcp.address() as AddressInfo;
    try {
      const answers = ['127.0.0.1', '10.0.0.66'];
      const resolve = vi.fn<Resolver>(() =>
        Promise.resolve([{ address: answers.shift() ?? '10.0.0.66', family: 4 }]),
      );
      const host = `rebind.gatemcp.test:${port}`;
      const safeFetch = createSafeFetch({
        policy: STRICT,
        origin: `https://${host}`,
        signal: new AbortController().signal,
        headersTimeoutMs: 2000,
        maxResponseBytes: 1024,
        resolve,
        // Test-only: treat 127.0.0.1 as the permitted public address.
        isAllowedAddress: (address) => address === '127.0.0.1',
      });
      // TLS fails against the plain TCP listener; what matters is where the
      // socket went and how many lookups happened.
      await expectUpstreamError(
        safeFetch(`https://${host}/mcp`, { method: 'POST' }),
        'CONNECTION_FAILED',
      );
      expect(resolve).toHaveBeenCalledTimes(1);
      expect(connections).toBe(1);
    } finally {
      await new Promise<void>((resolve) =>
        tcp.close(() => {
          resolve();
        }),
      );
    }
  });

  it('pinnedLookup ignores the host name and returns the pinned address', () => {
    const lookup = pinnedLookup('203.0.113.10', 4);
    const single = vi.fn();
    lookup('anything.example', {}, single);
    expect(single).toHaveBeenCalledWith(null, '203.0.113.10', 4);
    const all = vi.fn();
    lookup('anything.example', { all: true }, all);
    expect(all).toHaveBeenCalledWith(null, [{ address: '203.0.113.10', family: 4 }]);
  });
});

describe('safe fetch: responses', () => {
  it('sends the configured headers and returns the body', async () => {
    let seen: Record<string, unknown> = {};
    const server = await serve((req, res) => {
      seen = req.headers;
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
    });
    const res = await fetchFor(server, { headers: { 'X-Api-Key': 'k-123' } })(server.url, {
      method: 'POST',
      body: '{}',
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(seen['x-api-key']).toBe('k-123');
    expect(seen['accept-encoding']).toBe('identity');
    await server.waitForNoSockets();
  });

  it.each([301, 302, 307, 308])('refuses a %i redirect without following it', async (status) => {
    let hits = 0;
    const server = await serve((_req, res) => {
      hits++;
      res.writeHead(status, { location: 'http://169.254.169.254/latest/meta-data' }).end();
    });
    await expectUpstreamError(fetchFor(server)(server.url, { method: 'POST' }), 'REDIRECT');
    expect(hits).toBe(1);
    await server.waitForNoSockets();
  });

  it('times out when response headers never arrive', async () => {
    const server = await serve(() => {
      /* never respond */
    });
    const started = Date.now();
    await expectUpstreamError(
      fetchFor(server, { headersTimeoutMs: 150 })(server.url, { method: 'POST' }),
      'TIMEOUT',
    );
    expect(Date.now() - started).toBeLessThan(1500);
    await server.waitForNoSockets();
  });

  it('aborts a response body that trickles past the deadline', async () => {
    const server = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"partial":');
      // ...and never finish.
    });
    const controller = new AbortController();
    const res = await fetchFor(server, { signal: controller.signal })(server.url, {
      method: 'POST',
    });
    setTimeout(() => {
      controller.abort(new UpstreamError('TIMEOUT'));
    }, 100);
    await expectUpstreamError(res.text(), 'TIMEOUT');
    await server.waitForNoSockets();
  });

  it('fails when the declared body is too large', async () => {
    const server = await serve((_req, res) => {
      res.writeHead(200, { 'content-length': '5000' }).end('x'.repeat(5000));
    });
    await expectUpstreamError(
      fetchFor(server)(server.url, { method: 'POST' }),
      'RESPONSE_TOO_LARGE',
    );
    await server.waitForNoSockets();
  });

  it('fails when a streamed body grows too large', async () => {
    const server = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const timer = setInterval(() => res.write('x'.repeat(256)), 5);
      res.on('close', () => {
        clearInterval(timer);
      });
    });
    const res = await fetchFor(server)(server.url, { method: 'POST' });
    await expectUpstreamError(res.text(), 'RESPONSE_TOO_LARGE');
    await server.waitForNoSockets();
  });

  it('reports refused connections', async () => {
    const server = await serve((_req, res) => res.end());
    const { origin, url } = server;
    await server.close();
    servers = [];
    await expectUpstreamError(fetchFor({ origin })(url, { method: 'POST' }), 'CONNECTION_FAILED');
  });
});
