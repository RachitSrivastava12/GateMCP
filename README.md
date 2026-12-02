# GateMCP

GateMCP is a lightweight security, policy enforcement and human approval
gateway for AI agents that use [Model Context Protocol](https://modelcontextprotocol.io)
tools. It sits between agents and upstream MCP servers, decides whether each
tool call is allowed, denied or needs a human's approval, and records what happened.

> **Status: early development.** Only the application foundation exists so far:
> an Express API with configuration validation, centralized error handling and a
> health endpoint, and a React/Vite/Tailwind frontend that reports backend health.
> Authentication, the database, MCP connectivity, policies, approvals, audit logs
> and the AI playground are **not implemented yet**.

## Repository layout

```
GateMCP/
  backend/    Express + TypeScript API (Node.js)
  frontend/   React + TypeScript dashboard (Vite, Tailwind CSS)
  README.md
```

The planned `examples/` directory (a bundled demo MCP server) will be added with
the demo stage.

## Requirements

- Node.js 22.12 or later (developed on Node.js 24)
- npm 10 or later

PostgreSQL is not required yet; it is introduced in the next stage.

## Getting started

### Backend

```bash
cd backend
npm install
cp .env.example .env   # optional: every variable has a safe default
npm run dev            # http://127.0.0.1:4000
```

Check it:

```bash
curl http://127.0.0.1:4000/health
# {"status":"ok","timestamp":"..."}
```

### Frontend

```bash
cd frontend
npm install
cp .env.example .env.local   # optional
npm run dev                  # http://localhost:5173
```

The page shows whether the backend at `VITE_API_BASE_URL` is reachable.

## Configuration

### Backend (`backend/.env`)

Validated at startup with Zod. The process exits with a list of invalid
variable names (values are never printed) if configuration is wrong.

| Variable       | Default                 | Description                                                   |
| -------------- | ----------------------- | ------------------------------------------------------------- |
| `NODE_ENV`     | `development`           | `development`, `test` or `production`                         |
| `HOST`         | `127.0.0.1`             | Listen interface. Use `0.0.0.0` only behind a firewall/proxy. |
| `PORT`         | `4000`                  | Listen port (1–65535)                                         |
| `CORS_ORIGINS` | `http://localhost:5173` | Comma-separated bare browser origins. Wildcards are rejected. |
| `LOG_LEVEL`    | `info`                  | `silent`, `error`, `warn`, `info` or `debug`                  |

### Frontend (`frontend/.env.local`)

| Variable            | Default                 | Description                                             |
| ------------------- | ----------------------- | ------------------------------------------------------- |
| `VITE_API_BASE_URL` | `http://localhost:4000` | Backend URL. Must be http(s) without credentials/query. |

`VITE_*` variables are embedded in the public JavaScript bundle. Never put
secrets in frontend configuration. A malformed value fails the build; an unset
value in a production build prints a warning and falls back to the default.

To use `npm run preview` (port 4173) against a local backend, add
`http://localhost:4173` to the backend's `CORS_ORIGINS`.

## Scripts

Both `backend/` and `frontend/` provide:

| Script                 | Purpose                                    |
| ---------------------- | ------------------------------------------ |
| `npm run dev`          | Start the development server               |
| `npm run build`        | Type-check and produce a production build  |
| `npm run typecheck`    | Run the TypeScript compiler without output |
| `npm test`             | Run the Vitest test suite once             |
| `npm run lint`         | Run ESLint (type-aware)                    |
| `npm run format`       | Format with Prettier                       |
| `npm run format:check` | Verify formatting                          |

The backend additionally has `npm start`, which runs the compiled `dist/server.js`
(loading `.env` if present). The frontend has `npm run preview`, which serves the built bundle.

## Security baseline (current)

- Strict TypeScript in both packages.
- Environment validation with Zod; misconfiguration fails fast without echoing values.
- Security headers via Helmet; `X-Powered-By` disabled.
- CORS restricted to an explicit origin allowlist; no credentials mode.
- JSON bodies limited to 100 KB.
- Centralized error handling: clients receive stable error codes and a request ID;
  internal error details and stack traces stay in server logs.
- Server-generated request IDs. Client-supplied IDs are ignored.
- Malformed JSON and validation errors never echo submitted values.
- HTTP header and request timeouts on the Node.js server.

## License

No license has been chosen yet.
