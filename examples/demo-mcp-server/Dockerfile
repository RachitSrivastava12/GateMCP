# Demo CRM MCP server (synthetic data). Node 24 runs the TypeScript sources
# directly, so only runtime dependencies are installed.
FROM node:24-alpine
ENV NODE_ENV=production \
    DEMO_MCP_HOST=0.0.0.0 \
    PORT=4100
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY src ./src
USER node
EXPOSE 4100
# Refuses to start without DEMO_MCP_TOKEN (32+ characters) on a public interface.
CMD ["node", "src/server.ts"]
