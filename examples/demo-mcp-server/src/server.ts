import { createDemoHttpServer } from './demoServer.ts';

// Loopback by default: this server has no authentication unless DEMO_MCP_TOKEN
// is set. Listening on any other interface (e.g. 0.0.0.0 on Render or in a
// container) requires a token of at least 32 characters.
const HOST = process.env.DEMO_MCP_HOST || '127.0.0.1';
// PORT is set by hosting platforms such as Render.
const port = Number(process.env.DEMO_MCP_PORT ?? process.env.PORT ?? 4100);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  process.stderr.write('DEMO_MCP_PORT must be a port number\n');
  process.exit(1);
}
const token = process.env.DEMO_MCP_TOKEN || undefined;
const loopback = HOST === '127.0.0.1' || HOST === '::1' || HOST === 'localhost';
if (!loopback && (token === undefined || token.length < 32)) {
  process.stderr.write(
    'DEMO_MCP_TOKEN (32+ characters, e.g. openssl rand -hex 32) is required when DEMO_MCP_HOST is not loopback\n',
  );
  process.exit(1);
}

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
