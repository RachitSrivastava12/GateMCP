import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createDemoHttpServer } from '../src/demoServer.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((c) => c()));
});

async function start(token?: string) {
  const { server, store } = createDemoHttpServer({ token });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);
  cleanups.push(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const connect = async (headers: Record<string, string> = {}) => {
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
    cleanups.push(() => client.close());
    return client;
  };
  return { url, store, connect };
}

const text = (result: unknown) => {
  const first = (result as CallToolResult).content[0];
  return first?.type === 'text' ? first.text : '';
};

describe('demo MCP server', () => {
  it('offers the five customer tools over Streamable HTTP', async () => {
    const { connect } = await start();
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'delete_customer',
      'export_customers',
      'get_customer',
      'list_customers',
      'update_customer',
    ]);
  });

  it('reads, updates, exports and deletes synthetic records', async () => {
    const { connect } = await start();
    const client = await connect();

    const listed = JSON.parse(
      text(await client.callTool({ name: 'list_customers', arguments: { plan: 'enterprise' } })),
    ) as { total: number; customers: { id: string }[] };
    expect(listed.total).toBe(3);

    const customer = JSON.parse(
      text(await client.callTool({ name: 'get_customer', arguments: { id: 'cus_001' } })),
    ) as { email: string };
    expect(customer.email).toMatch(/@example\.com$/);

    await client.callTool({
      name: 'update_customer',
      arguments: { id: 'cus_002', plan: 'enterprise' },
    });
    const csv = text(
      await client.callTool({ name: 'export_customers', arguments: { format: 'csv' } }),
    );
    expect(csv.split('\n')[0]).toBe('id,name,email,company,plan,status,monthlySpendUsd,createdAt');
    expect(csv).toContain('cus_002,Ben Okafor,ben@example.com,Quietpine Studio,enterprise');

    await client.callTool({ name: 'delete_customer', arguments: { id: 'cus_003' } });
    const missing = (await client.callTool({
      name: 'get_customer',
      arguments: { id: 'cus_003' },
    })) as CallToolResult;
    expect(missing.isError).toBe(true);
    expect(text(missing)).toBe('Customer cus_003 not found');
  });

  it('rejects invalid arguments without touching data', async () => {
    const { connect, store } = await start();
    const client = await connect();
    const result = (await client.callTool({
      name: 'delete_customer',
      arguments: { id: '../../etc' },
    })) as CallToolResult;
    expect(result.isError).toBe(true);
    expect(store.list({}).total).toBe(10);
  });

  it('requires the bearer token when one is configured', async () => {
    const { url, connect } = await start('demo-token-123');
    const refused = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(refused.status).toBe(401);
    const client = await connect({ Authorization: 'Bearer demo-token-123' });
    expect((await client.listTools()).tools).toHaveLength(5);
  });
});
