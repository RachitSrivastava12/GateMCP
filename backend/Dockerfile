# GateMCP backend. Multi-stage: the build stage has every dependency (including
# the Prisma CLI); the runtime stage installs runtime packages only, without
# install scripts, so the Prisma CLI and its dependency chain are not shipped.
#
#   docker build -t gatemcp-backend backend
#   docker build -t gatemcp-migrate --target migrate backend   # prisma migrate deploy

FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# One-shot migration image: runs `prisma migrate deploy` against DATABASE_URL.
FROM build AS migrate
ENV NODE_ENV=production
USER node
CMD ["npx", "--no-install", "prisma", "migrate", "deploy"]

FROM node:24-alpine AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4000
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --omit=optional --ignore-scripts && npm cache clean --force
COPY --from=build /app/dist ./dist
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/health" || exit 1
CMD ["node", "dist/server.js"]
