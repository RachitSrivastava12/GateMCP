import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { CustomerNotFound, CustomerStore, PLANS, STATUSES } from './customers.ts';

const MAX_BODY_BYTES = 100 * 1024;
const customerId = z
  .string()
  .regex(/^cus_\d{3}$/, 'Customer ids look like cus_001')
  .describe('Customer id, e.g. cus_001');

function ok(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

function run(task: () => unknown): CallToolResult {
  try {
    return ok(task());
  } catch (error) {
    if (error instanceof CustomerNotFound) {
      return { content: [{ type: 'text', text: error.message }], isError: true };
    }
    throw error;
  }
}

/** The five demo tools, registered on a fresh MCP server bound to `store`. */
export function createDemoMcpServer(store: CustomerStore): McpServer {
  const server = new McpServer(
    { name: 'gatemcp-demo-crm', version: '0.1.0' },
    { instructions: 'Synthetic CRM for GateMCP demos. All data is invented.' },
  );

  server.registerTool(
    'list_customers',
    {
      title: 'List customers',
      description: 'Lists customers (id, name, company, plan, status), optionally filtered.',
      inputSchema: {
        status: z.enum(STATUSES).optional().describe('Only customers with this status'),
        plan: z.enum(PLANS).optional().describe('Only customers on this plan'),
        limit: z.number().int().min(1).max(100).optional().describe('At most this many (25)'),
      },
    },
    (args) => run(() => store.list(args)),
  );

  server.registerTool(
    'get_customer',
    {
      title: 'Get customer',
      description: 'Returns one customer record, including email and monthly spend.',
      inputSchema: { id: customerId },
    },
    ({ id }) => run(() => store.get(id)),
  );

  server.registerTool(
    'update_customer',
    {
      title: 'Update customer',
      description: "Changes a customer's name, email, plan or status.",
      inputSchema: {
        id: customerId,
        name: z.string().min(1).max(100).optional(),
        email: z.email().max(254).optional(),
        plan: z.enum(PLANS).optional(),
        status: z.enum(STATUSES).optional(),
      },
    },
    ({ id, ...changes }) => run(() => ({ updated: store.update(id, changes) })),
  );

  server.registerTool(
    'delete_customer',
    {
      title: 'Delete customer',
      description: 'Permanently deletes a customer record.',
      inputSchema: { id: customerId },
    },
    ({ id }) => run(() => ({ deleted: store.delete(id).id })),
  );

  server.registerTool(
    'export_customers',
    {
      title: 'Export customers',
      description: 'Exports every customer record, including emails, as CSV or JSON.',
      inputSchema: { format: z.enum(['csv', 'json']).default('csv') },
    },
    ({ format }) => ({ content: [{ type: 'text', text: store.export(format) }] }),
  );

  return server;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new Error('Body too large');
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function authorized(req: IncomingMessage, token: string | undefined): boolean {
  if (!token) return true;
  const expected = Buffer.from(`Bearer ${token}`);
  const presented = Buffer.from(req.headers.authorization ?? '');
  return presented.length === expected.length && timingSafeEqual(presented, expected);
}

/**
 * An HTTP server exposing the demo tools at POST /mcp (Streamable HTTP,
 * stateless, JSON responses) and GET /health. With `token` set, requests must
 * send `Authorization: Bearer <token>`.
 */
export function createDemoHttpServer(options: { store?: CustomerStore; token?: string } = {}): {
  server: Server;
  store: CustomerStore;
} {
  const store = options.store ?? new CustomerStore();
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (path === '/health' && req.method === 'GET') {
      sendJson(res, 200, { status: 'ok' });
      return;
    }
    if (path !== '/mcp') {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, {
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Method not allowed' },
        id: null,
      });
      return;
    }
    if (!authorized(req, options.token)) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      sendJson(res, 401, {
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Unauthorized' },
        id: null,
      });
      return;
    }
    void (async () => {
      let body: unknown;
      try {
        body = await readJson(req);
      } catch {
        sendJson(res, 400, {
          jsonrpc: '2.0',
          error: { code: -32700, message: 'Parse error' },
          id: null,
        });
        return;
      }
      // Stateless: a fresh MCP server and transport per request, shared data.
      const mcp = createDemoMcpServer(store);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on('close', () => {
        void transport.close();
        void mcp.close();
      });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    })().catch(() => {
      if (!res.headersSent) sendJson(res, 500, { error: 'Internal error' });
      else res.end();
    });
  });
  return { server, store };
}
