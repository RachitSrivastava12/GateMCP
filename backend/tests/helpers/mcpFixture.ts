import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { Server as McpServer } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js';

/**
 * A plain HTTP server on 127.0.0.1 with a random port that tracks its open
 * sockets, so tests can assert that clients released their connections.
 */
export interface TrackedHttpServer {
  url: string;
  origin: string;
  openSockets: () => number;
  /** Resolves once every socket has closed (or rejects after `timeoutMs`). */
  waitForNoSockets: (timeoutMs?: number) => Promise<void>;
  close: () => Promise<void>;
}

export async function startTrackedServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  path = '/mcp',
): Promise<TrackedHttpServer> {
  const sockets = new Set<Socket>();
  const server: Server = createServer(handler);
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;
  return {
    url: `${origin}${path}`,
    origin,
    openSockets: () => sockets.size,
    waitForNoSockets: async (timeoutMs = 2000) => {
      const until = Date.now() + timeoutMs;
      while (sockets.size > 0) {
        if (Date.now() > until) throw new Error(`${sockets.size} socket(s) still open`);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) =>
        server.close(() => {
          resolve();
        }),
      );
    },
  };
}

export interface McpFixtureOptions {
  tools?: Tool[];
  /** Tools per tools/list page; defaults to all on one page. */
  pageSize?: number;
  /** 'repeat' returns the same cursor forever; 'endless' always returns a new one. */
  cursorMode?: 'normal' | 'repeat' | 'endless';
  /** Require this header (name, value) on every request; otherwise 401. */
  requireHeader?: { name: string; value: string };
  /** Answer with JSON bodies instead of SSE streams. */
  jsonResponse?: boolean;
}

export interface McpFixture extends TrackedHttpServer {
  /** Headers of every HTTP request received (lower-cased names). */
  requests: { method: string; headers: IncomingMessage['headers'] }[];
  activeSessions: () => number;
}

export function makeTools(count: number): Tool[] {
  return Array.from({ length: count }, (_, i) => ({
    name: `tool_${String(i).padStart(3, '0')}`,
    description: `Fixture tool ${i}`,
    inputSchema: {
      type: 'object' as const,
      properties: { id: { type: 'string', description: 'Record id' } },
      required: ['id'],
    },
  }));
}

/**
 * A real MCP server (official SDK, Streamable HTTP, stateful sessions) for
 * tests. It only lists tools; it never executes anything.
 */
export async function startMcpFixture(options: McpFixtureOptions = {}): Promise<McpFixture> {
  const tools = options.tools ?? makeTools(3);
  const pageSize = options.pageSize ?? Math.max(tools.length, 1);
  const transports = new Map<string, StreamableHTTPServerTransport>();
  const requests: McpFixture['requests'] = [];

  const newSession = async (): Promise<StreamableHTTPServerTransport> => {
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      enableJsonResponse: options.jsonResponse ?? false,
      onsessioninitialized: (id) => {
        transports.set(id, transport);
      },
      onsessionclosed: (id) => {
        transports.delete(id);
      },
    });
    // The low-level Server is used deliberately: the fixture needs full control
    // over tools/list pagination, which the high-level McpServer does not offer.
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    const server = new McpServer(
      { name: 'fixture-mcp', version: '1.2.3' },
      { capabilities: { tools: {} } },
    );
    server.setRequestHandler(ListToolsRequestSchema, (request) => {
      const cursor = request.params?.cursor;
      if (options.cursorMode === 'repeat') return { tools: [], nextCursor: 'same-cursor' };
      if (options.cursorMode === 'endless') {
        return { tools: [], nextCursor: `c-${Number(cursor?.slice(2) ?? 0) + 1}` };
      }
      const start = cursor === undefined ? 0 : Number(cursor);
      const end = start + pageSize;
      return {
        tools: tools.slice(start, end),
        ...(end < tools.length && { nextCursor: String(end) }),
      };
    });
    await server.connect(transport);
    return transport;
  };

  const tracked = await startTrackedServer((req, res) => {
    requests.push({ method: req.method ?? '', headers: { ...req.headers } });
    const required = options.requireHeader;
    if (required && req.headers[required.name.toLowerCase()] !== required.value) {
      res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"unauthorized"}');
      return;
    }
    const sessionId = req.headers['mcp-session-id'];
    const existing = typeof sessionId === 'string' ? transports.get(sessionId) : undefined;
    const handle = existing
      ? Promise.resolve(existing)
      : sessionId === undefined && req.method === 'POST'
        ? newSession()
        : undefined;
    if (!handle) {
      res.writeHead(404).end();
      return;
    }
    void handle.then((transport) => transport.handleRequest(req, res));
  });

  return {
    ...tracked,
    requests,
    activeSessions: () => transports.size,
    close: async () => {
      for (const transport of transports.values()) await transport.close();
      await tracked.close();
    },
  };
}
