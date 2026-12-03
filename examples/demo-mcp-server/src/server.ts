import { createDemoHttpServer } from './demoServer.ts';

// Loopback only: this server has no authentication unless DEMO_MCP_TOKEN is set.
const HOST = '127.0.0.1';
const port = Number(process.env.DEMO_MCP_PORT ?? 4100);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  process.stderr.write('DEMO_MCP_PORT must be a port number\n');
  process.exit(1);
}
const token = process.env.DEMO_MCP_TOKEN || undefined;

const { server } = createDemoHttpServer({ token });
server.listen(port, HOST, () => {
  process.stdout.write(
    `Demo CRM MCP server on http://${HOST}:${port}/mcp` +
      (token ? ' (bearer token required)\n' : ' (no authentication)\n') +
      'Synthetic data only; it resets on restart.\n',
  );
});

const stop = () => {
  server.close(() => process.exit(0));
  server.closeAllConnections();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
