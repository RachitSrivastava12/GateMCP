# GateMCP

**Open-source, self-hosted MCP security gateway (MIT).** GateMCP is operated as
one instance under your control; it is not a multi-tenant service and has no
public account registration. The public [interactive simulation](#public-interactive-simulation)
runs entirely in a visitor's browser.

GateMCP is a lightweight security, policy enforcement and human approval
gateway for AI agents that use [Model Context Protocol](https://modelcontextprotocol.io)
tools. It sits between agents and upstream MCP servers, decides whether each
tool call is allowed, denied or needs a human's approval, and records what happened.

AI agents increasingly act through MCP tools that read and change real systems.
GateMCP gives operators one place to decide what each agent may do: every tool
call passes through a deterministic policy engine, risky calls wait for a human,
and every decision and outcome lands in an append-only audit log.

## Architecture

```
  MCP clients / AI agents        Admin dashboard (self-hosted)   Scheduler (optional)
            │ POST /mcp                    │ /api/*                         │ POST /api/maintenance/run
            │ agent API key                │ admin JWT                      │ maintenance token
            ▼                              ▼                                ▼
  ┌──────────────────────────────── GateMCP backend (self-hosted) ─────────────────────────────┐
  │  authenticate ─▶ policy engine ──┬─ DENY ───────────────▶ refused, nothing sent upstream │
  │                  (agent×server   ├─ REQUIRE_APPROVAL ───▶ approval request bound to the  │
  │                   ×tool)         │                         exact arguments (SHA-256)     │
  │                                  └─ ALLOW ─▶ validate arguments ─▶ SSRF-safe upstream ───┼──▶ upstream MCP
  │                                              (live schema, Ajv)     client (encrypted     │    servers
  │  AI playground ─▶ optional OpenRouter ─▶ same pipeline              credentials, limits) │
  │  approvals · policies · audit log · statistics · maintenance                             │
  └─────────────────────────────────────────────┬────────────────────────────────────────────┘
                                                ▼
                              PostgreSQL (self-hosted or managed): policies, approvals,
                              append-only audit log, SQL-enforced invariants
```

## Features

- **MCP gateway** (`POST /mcp`, Streamable HTTP): one endpoint aggregates many
  upstream MCP servers under namespaced tool names; agents authenticate with
  per-agent API keys (only SHA-256 hashes are stored).
- **Deterministic policies:** `ALLOW`, `DENY` or `REQUIRE_APPROVAL` per agent,
  server and tool, with wildcards and a deny-by-default fallback. Denied tools are
  hidden from `tools/list`.
- **Human approvals:** held calls are bound to their exact arguments (SHA-256),
  expire, and execute at most once when the agent claims them after approval.
  Approval never triggers execution by itself.
- **Argument validation** against each tool's live input schema, under CPU
  deadlines, with nothing coerced or removed.
- **Upstream safety:** SSRF protection (private/reserved addresses refused, DNS
  pinned, no redirects), AES-256-GCM encrypted upstream credentials, size, depth
  and time limits on everything an upstream server returns.
- **Audit log and statistics:** every decision, approval and administrator action;
  raw arguments, results and credentials are never stored.
- **Administrator dashboard:** servers, agents, policies (with a dry-run
  evaluator), approvals, audit log, statistics.
- **AI playground:** an OpenRouter model acting as an agent through the same
  gateway pipeline, with pause-for-approval and resume.
- **Public interactive simulation:** browser-only `ALLOW`, `DENY` and
  `REQUIRE_APPROVAL` flow with synthetic customers; no backend calls or account.
- **Scheduled maintenance** endpoint for expiry, crash reconciliation and audit
  retention.

## Tech stack

| Area     | Technology                                                                           |
| -------- | ------------------------------------------------------------------------------------ |
| Backend  | Node.js 24, TypeScript, Express 5, Zod, Ajv, jose, Helmet, express-rate-limit        |
| MCP      | Official `@modelcontextprotocol/sdk` (Streamable HTTP client and server)             |
| Database | PostgreSQL 13+ via Prisma 7 with the `pg` driver adapter; invariants in SQL triggers |
| Frontend | React 19, Vite, TypeScript, Tailwind CSS, Radix UI, TanStack Query                   |
| AI       | Optional OpenRouter chat completions (tool-calling models)                          |
| Testing  | Vitest, Supertest, real PostgreSQL integration tests, Playwright browser walkthrough |
| Hosting  | Docker Compose or your own infrastructure; optional Neon/Render/Vercel reference    |

## Quick start (Docker Compose)

Runs PostgreSQL, migrations, the backend, the demo MCP server and the dashboard
locally. Requires Docker.

```bash
cp .env.example .env
# fill in POSTGRES_PASSWORD, JWT_SECRET, ADMIN_BOOTSTRAP_TOKEN and
# CREDENTIAL_ENCRYPTION_KEY (commands are in the file); optionally OPENROUTER_API_KEY
docker compose up --build
```

Open the landing page at http://localhost:8080. The **Try interactive demo** link
opens a browser-only simulation without an account. To administer your instance,
select **Open console**, choose **first-time setup**, enter the bootstrap token,
and create the administrator. Then register the demo server
(`http://127.0.0.1:4100/mcp`, namespace `demo_crm`, no authentication), create an
agent and add policies (see [End-to-end demo](#end-to-end-demo)).

Compose is for local use only: its backend runs with `NODE_ENV=development` so
that it may reach the demo server over loopback. Production uses
`NODE_ENV=production`, which refuses that exemption.

For development without Docker, follow [Getting started](#getting-started).

## Repository layout

```
GateMCP/
  backend/    Express + TypeScript API (Node.js)
  frontend/   React + TypeScript dashboard (Vite, Tailwind CSS)
  examples/
    demo-mcp-server/   MCP server with synthetic customer data (five tools)
    browser-demo/      Playwright walkthrough of the playground (allow, deny, approve)
  README.md
```

## Requirements

- Node.js 24.7 or later for the backend; it uses Node's built-in Argon2id
  (`crypto.argon2`). The frontend needs Node.js 22.12 or later.
- npm 10 or later
- PostgreSQL 13 or later (developed on PostgreSQL 16). Docker is not required.

### Local PostgreSQL

Any local PostgreSQL works. For example, on macOS with Homebrew:

```bash
brew install postgresql@16
brew services start postgresql@16
```

On Debian/Ubuntu: `sudo apt install postgresql` and create a role for your user
(`sudo -u postgres createuser --createdb "$USER"`).

Create two **dedicated** databases: one for development and one for the
database test suite:

```bash
createdb gatemcp_dev
createdb gatemcp_test
```

The test suite empties every GateMCP table in `TEST_DATABASE_URL`, so it refuses
to run unless that database's name ends in `_test` and differs from
`DATABASE_URL`. Never point it at a database whose data you want to keep.

## Getting started

### Backend

```bash
cd backend
npm install            # also generates the Prisma client
cp .env.example .env   # set DATABASE_URL, TEST_DATABASE_URL, JWT_SECRET,
                       # CREDENTIAL_ENCRYPTION_KEY and, for first-time setup,
                       # ADMIN_BOOTSTRAP_TOKEN
npm run db:deploy      # apply migrations to DATABASE_URL
npm run db:seed        # optional: demo server, demo agent and policies
npm run dev            # http://127.0.0.1:4000
```

Check it:

```bash
curl http://127.0.0.1:4000/health
# {"status":"ok","timestamp":"...","database":"ok"}
```

`/health` returns HTTP 503 with `"database":"unavailable"` when PostgreSQL cannot
be reached. Driver errors and connection details are never included.

`npm run db:seed` refuses to run when `NODE_ENV=production`. It creates a demo
MCP server record (no credentials), a `demo-agent` agent, and tool policies for
the demo tools. Missing policies are created; **existing policies are never
changed**. If one differs from the demo configuration, the seed lists it and
leaves it alone (see [Updating an existing demo configuration](#updating-an-existing-demo-configuration)). It prints the demo agent's API key **once**, when the agent is
first created; only the key's SHA-256 hash is stored. Re-running the seed never
rotates or re-displays the key. No administrator is seeded. The demo MCP server
itself lives in `examples/demo-mcp-server` (see [End-to-end demo](#end-to-end-demo)).

### First administrator (bootstrap)

There is no public registration. The first administrator is created once, by
someone who holds `ADMIN_BOOTSTRAP_TOKEN`:

```bash
# in backend/.env:  ADMIN_BOOTSTRAP_TOKEN=$(openssl rand -base64 48)
curl -X POST http://127.0.0.1:4000/api/auth/bootstrap \
  -H "Content-Type: application/json" \
  -H "X-Bootstrap-Token: <your ADMIN_BOOTSTRAP_TOKEN>" \
  -d '{"email":"you@example.com","password":"<at least 12 characters>"}'
```

- Once an administrator exists, bootstrap is refused (`409 ALREADY_BOOTSTRAPPED`),
  even when several requests race.
- Remove `ADMIN_BOOTSTRAP_TOKEN` afterwards. With it unset, the endpoint answers
  `403 BOOTSTRAP_DISABLED`.
- This is a single-administrator MVP. There are no endpoints for adding
  administrators or changing passwords yet.

### Frontend

```bash
cd frontend
npm install
cp .env.example .env.local   # optional
npm run dev                  # http://localhost:5173
```

The public landing page is at `/`, and the browser-only simulation is at `/demo`.
Select **Open console** or visit `/login` to administer your instance;
authenticated users see Overview at `/`.

### Public interactive simulation

`/demo` uses a small copy of the bundled synthetic CRM records to demonstrate
`ALLOW`, `DENY` and `REQUIRE_APPROVAL`. Approve or reject a simulated request to
see the resulting simulated audit entries. All state is held in the visitor's
browser tab and resets on reload. This route does not contact the backend,
OpenRouter or PostgreSQL, and does not require an administrator account.

The dashboard (React, TypeScript, Tailwind CSS, shadcn/ui-style components built on
Radix, Lucide icons) has these pages:

| Page        | What it does                                                                               |
| ----------- | ------------------------------------------------------------------------------------------ |
| Sign in     | Administrator login, plus one-time first-administrator setup with the bootstrap token      |
| Overview    | Statistics, traffic chart and recent activity from `GET /api/stats` (24h / 7d / 30d)       |
| MCP servers | Register, edit, test, enable/disable and delete servers; discover tools and input schemas  |
| Agents      | Create, edit, enable/disable, rotate keys and delete agents; new keys are shown once       |
| Policies    | Create, change and delete policies with a live tool picker; dry-run the policy evaluator   |
| Approvals   | Review pending requests (exact arguments and hash), approve or reject, inspect outcomes    |
| Playground  | Chat with an OpenRouter model acting as an agent; see each tool call's decision and result |
| Audit logs  | Filterable, paginated audit trail with per-event details                                   |
| Settings    | Account and session, backend/database health, MCP client configuration snippets            |

Security notes:

- The admin session token is kept **in memory only** (never in localStorage,
  sessionStorage or cookies). Reloading the page signs you out; a 401 response or
  token expiry also signs you out and clears all cached data.
- Approve and reject always send the `argumentsHash` the administrator reviewed, so
  a decision never applies to different arguments.
- Tool arguments, results and schemas are untrusted and are always rendered as
  text, never as HTML. Approval details are not kept in the query cache after the
  dialog closes.
- Upstream credentials are write-only in the UI; agent API keys are displayed once.

## Configuration

### Backend (`backend/.env`)

Validated at startup with Zod. The process exits with a list of invalid
variable names (values are never printed) if configuration is wrong.

| Variable                             | Default                      | Description                                                                           |
| ------------------------------------ | ---------------------------- | ------------------------------------------------------------------------------------- |
| `NODE_ENV`                           | `development`                | `development`, `test` or `production`                                                 |
| `HOST`                               | `127.0.0.1`                  | Listen interface. Use `0.0.0.0` only behind a firewall/proxy.                         |
| `PORT`                               | `4000`                       | Listen port (1–65535)                                                                 |
| `CORS_ORIGINS`                       | `http://localhost:5173`      | Comma-separated bare browser origins. Wildcards are rejected.                         |
| `LOG_LEVEL`                          | `info`                       | `silent`, `error`, `warn`, `info` or `debug`                                          |
| `DATABASE_URL`                       | _(required)_                 | `postgresql://` connection URL for the application database                           |
| `JWT_SECRET`                         | _(required)_                 | HS256 key for admin sessions; ≥ 32 chars, no placeholders                             |
| `JWT_TTL_SECONDS`                    | `3600`                       | Admin session lifetime (300–86400 seconds)                                            |
| `ADMIN_BOOTSTRAP_TOKEN`              | _(unset)_                    | Authorizes the one-time first-admin bootstrap; unset disables it                      |
| `TRUST_PROXY`                        | `0`                          | Trusted reverse-proxy hops; sets the client IP for rate limits                        |
| `CREDENTIAL_ENCRYPTION_KEY`          | _(required)_                 | 32 random bytes, base64 (`openssl rand -base64 32`); encrypts upstream credentials    |
| `CREDENTIAL_ENCRYPTION_KEY_ID`       | `v1`                         | Label stored with each ciphertext; change it with the key                             |
| `MCP_DEV_LOOPBACK_ORIGINS`           | _(empty)_                    | **Development only.** Loopback origins exempt from SSRF checks; refused in production |
| `OPENROUTER_API_KEY`                 | _(unset)_                    | Enables the AI playground. Used only by the backend; never sent to the browser        |
| `OPENROUTER_MODEL`                   | `anthropic/claude-haiku-5.5` | Default playground model; it must support tool calling                                |
| `OPENROUTER_MODELS`                  | _(empty)_                    | Comma-separated further OpenRouter model ids administrators may pick                  |
| `PLAYGROUND_MAX_MODEL_CALLS_PER_DAY` | `300`                        | Process-wide cap on OpenRouter requests in any rolling 24 hours                       |
| `MAINTENANCE_TOKEN`                  | _(unset)_                    | Bearer token for `POST /api/maintenance/run`; unset disables the endpoint             |
| `AUDIT_RETENTION_DAYS`               | _(unset)_                    | Maintenance deletes audit entries older than this (1–3650); unset keeps them forever  |

Generate secrets with `openssl rand -base64 48`. `JWT_SECRET`,
`ADMIN_BOOTSTRAP_TOKEN` and `MAINTENANCE_TOKEN` must all differ. Changing `JWT_SECRET` invalidates every
administrator session.

`TEST_DATABASE_URL` is read only by the database test suite (see above).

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

The backend additionally has:

| Script                | Purpose                                                       |
| --------------------- | ------------------------------------------------------------- |
| `npm start`           | Run the compiled `dist/server.js` (loads `.env` if present)   |
| `npm run test:db`     | Database integration tests against `TEST_DATABASE_URL`        |
| `npm run db:generate` | Generate the Prisma client (also runs on `npm install`)       |
| `npm run db:migrate`  | Create/apply migrations in development (`prisma migrate dev`) |
| `npm run db:deploy`   | Apply committed migrations (`prisma migrate deploy`)          |
| `npm run db:status`   | Show migration status                                         |
| `npm run db:seed`     | Seed development data (refuses in production)                 |

The frontend has `npm run preview`, which serves the built bundle.

## API

All bodies are JSON. Errors have the shape
`{"error":{"code","message","details?","requestId"}}`. Responses that carry
credentials are sent with `Cache-Control: no-store`.

| Method & path                                                  | Auth            | Purpose                                                       |
| -------------------------------------------------------------- | --------------- | ------------------------------------------------------------- |
| `GET /health`                                                  | none            | Liveness and database reachability                            |
| `POST /api/auth/bootstrap`                                     | bootstrap token | Create the first administrator (one time)                     |
| `POST /api/auth/login`                                         | none            | Exchange email + password for an admin session token          |
| `GET /api/auth/me`                                             | admin           | Current administrator                                         |
| `GET /api/agents?status=`                                      | admin           | List agents (`ACTIVE` / `DISABLED` filter)                    |
| `POST /api/agents`                                             | admin           | Create an agent; the response includes its API key **once**   |
| `GET /api/agents/:id`                                          | admin           | Get one agent                                                 |
| `PATCH /api/agents/:id`                                        | admin           | Update `name` and/or `description`                            |
| `POST /api/agents/:id/disable`                                 | admin           | Disable an agent (its key is refused with 403)                |
| `POST /api/agents/:id/enable`                                  | admin           | Re-enable an agent                                            |
| `POST /api/agents/:id/rotate-key`                              | admin           | Issue a new key; the old key stops working immediately        |
| `DELETE /api/agents/:id`                                       | admin           | Delete an agent (audit history is kept)                       |
| `GET /api/agent/me`                                            | agent key       | Which agent a key belongs to                                  |
| `GET /api/mcp-servers?status=`                                 | admin           | List upstream MCP servers                                     |
| `POST /api/mcp-servers`                                        | admin           | Register a server (name, namespace, url, auth)                |
| `GET /api/mcp-servers/:id`                                     | admin           | Get one server                                                |
| `PATCH /api/mcp-servers/:id`                                   | admin           | Update `name`, `description`, `url` and/or `auth`             |
| `POST /api/mcp-servers/:id/disable`                            | admin           | Disable a server (no outbound traffic while disabled)         |
| `POST /api/mcp-servers/:id/enable`                             | admin           | Re-enable a server                                            |
| `DELETE /api/mcp-servers/:id`                                  | admin           | Delete a server (its policies and approvals cascade)          |
| `POST /api/mcp-servers/:id/test`                               | admin           | Connect, initialize and list tools; returns `{ok, ...}`       |
| `GET /api/mcp-servers/:id/tools`                               | admin           | Discover the server's tools and input schemas (live)          |
| `GET /api/policies?agentId=&serverId=&toolName=&action=`       | admin           | List tool policies                                            |
| `POST /api/policies`                                           | admin           | Create a policy (`agentId`, `serverId`, `toolName`, `action`) |
| `GET /api/policies/:id`                                        | admin           | Get one policy                                                |
| `PATCH /api/policies/:id`                                      | admin           | Change a policy's `action` (its identity is fixed)            |
| `DELETE /api/policies/:id`                                     | admin           | Delete a policy                                               |
| `POST /api/policies/evaluate`                                  | admin           | Dry-run the policy engine for an agent, server and tool       |
| `POST /mcp`                                                    | agent key       | MCP gateway (Streamable HTTP): `tools/list` and `tools/call`  |
| `GET /api/approvals?status=&agentId=&serverId=&limit=&cursor=` | admin           | List approval requests (newest first, keyset pages)           |
| `GET /api/approvals/:id`                                       | admin           | Inspect one request: exact arguments, binding, outcome        |
| `POST /api/approvals/:id/approve`                              | admin           | Approve (`note?`, `argumentsHash?` = the reviewed hash)       |
| `POST /api/approvals/:id/reject`                               | admin           | Reject (`note?`, `argumentsHash?`)                            |
| `GET /api/agent/approvals?status=`                             | agent key       | The agent's own 50 most recent requests                       |
| `GET /api/agent/approvals/:id`                                 | agent key       | Check one of the agent's own requests (and its stored result) |
| `POST /api/agent/approvals/:id/execute`                        | agent key       | Execute an approved request, at most once                     |
| `GET /api/audit-logs?…`                                        | admin           | Audit log (filters below; newest first, keyset pages)         |
| `GET /api/stats?range=24h\|7d\|30d`                            | admin           | Dashboard statistics computed from the database               |
| `GET /api/playground/config`                                   | admin           | Whether the playground is enabled, and its models             |
| `POST /api/playground/sessions`                                | admin + agent   | Start a session (`model?`, `offerUnauthorizedTools?`)         |
| `GET /api/playground/sessions/:id`                             | admin + agent   | Read a session: transcript, tool calls and status             |
| `POST /api/playground/sessions/:id/messages`                   | admin + agent   | Send a message (`content`); the turn runs in the background   |
| `POST /api/playground/sessions/:id/resume`                     | admin + agent   | Resume after every paused call was approved or rejected       |
| `POST /api/maintenance/run`                                    | maint. token    | Scheduled maintenance (see [below](#scheduled-maintenance))   |

Send credentials as `Authorization: Bearer <token>`:

- **Admin** routes need a session token from `/api/auth/login`.
- **Agent** routes need an agent API key (`gmcp_…`).

Neither credential works on the other kind of route.

### Registering an upstream MCP server

```bash
curl -X POST http://127.0.0.1:4000/api/mcp-servers \
  -H "Authorization: Bearer <admin token>" -H "Content-Type: application/json" \
  -d '{"name":"Remote CRM","namespace":"remote_crm","url":"https://mcp.example.com/mcp",
       "auth":{"type":"BEARER","token":"<upstream token>"}}'
```

`auth` is one of:

- `{"type":"NONE"}` (the default),
- `{"type":"BEARER","token":"…"}`, sent as `Authorization: Bearer …`,
- `{"type":"CUSTOM_HEADER","headerName":"X-Api-Key","value":"…"}`.

Responses report `authType`, `authHeaderName` and `hasCredential`; the credential
and its ciphertext are never returned. The `namespace` cannot be changed after
creation. Only Streamable HTTP servers are supported.

Tools are discovered live on each request and not stored. These routes are for
administrators; agents reach upstream tools only through the gateway (`POST /mcp`).

Upstream failures use stable codes prefixed with `UPSTREAM_`:

- `INVALID_URL`, `BLOCKED_ADDRESS`, `DNS_FAILURE` and `CONNECTION_FAILED`
- `TIMEOUT`, `REDIRECT` and `RESPONSE_TOO_LARGE`
- `AUTH_REJECTED`, `HTTP_ERROR` and `PROTOCOL_ERROR`
- `TOO_MANY_PAGES`, `REPEATED_CURSOR` and `TOO_MANY_TOOLS`
- `CREDENTIAL_UNAVAILABLE`

`/tools` returns these as HTTP errors: 502 in general, 504 for timeouts and 409
when the stored credential cannot be decrypted. `/test` always answers 200, with
`{"result":{"ok":false,"error":{…}}}` on failure.

### Connecting an MCP client to the gateway

The gateway is a Streamable HTTP MCP endpoint at `POST /mcp`, authenticated with
an agent API key. Any MCP client that supports Streamable HTTP and custom headers
can use it. Create an agent in the administrator dashboard first; the agent key
is shown only once. Do not use the administrator bootstrap token or JWT as an
MCP client key. Keep the agent key in a client secret store or private local
configuration, never in a tracked file. For example:

```json
{
  "mcpServers": {
    "gatemcp": {
      "type": "http",
      "url": "http://127.0.0.1:4000/mcp",
      "headers": { "Authorization": "Bearer gmcp_…" }
    }
  }
}
```

Claude Code:

```bash
claude mcp add --transport http gatemcp https://<your-backend>/mcp \
  --header "Authorization: Bearer $GATEMCP_AGENT_KEY"
```

TypeScript with the official SDK:

```ts
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const client = new Client({ name: 'my-agent', version: '1.0.0' });
await client.connect(
  new StreamableHTTPClientTransport(new URL('https://<your-backend>/mcp'), {
    requestInit: { headers: { Authorization: `Bearer ${process.env.GATEMCP_AGENT_KEY}` } },
  }),
);
const { tools } = await client.listTools(); // only ALLOW and REQUIRE_APPROVAL tools
const result = await client.callTool({
  name: 'demo_crm__get_customer',
  arguments: { id: 'cus_004' },
});
// A held call returns isError: true with _meta["gatemcp/notice"].status === "PENDING_APPROVAL"
// and an approvalRequestId; after approval, run it once with
// POST /api/agent/approvals/<id>/execute using the same agent key.
```

- **Tool names** are `<server namespace>__<upstream tool name>`, for example
  `remote_crm__get_customer`.
- **`tools/list`** returns, for every active server, only the tools for which the
  agent's policies produce `ALLOW` or `REQUIRE_APPROVAL`. Each tool's `_meta`
  has `"gatemcp/approvalRequired": true|false`.
- **`tools/call`** returns the upstream tool's result unchanged (content,
  structured content and `isError`; the upstream result's own `_meta` is
  dropped). When GateMCP does not execute a call, or cannot relay its result, it
  returns `isError: true` with a notice in the result's
  `_meta["gatemcp/notice"]`, copied to `structuredContent.gatemcp` and the
  text content. Only `_meta["gatemcp/notice"]` is authoritative: an upstream
  result can imitate `structuredContent.gatemcp`, but never carries
  result-level `_meta`.

  | `status`           | Meaning                                                                                               |
  | ------------------ | ----------------------------------------------------------------------------------------------------- |
  | `DENIED`           | Refused by authorization. Nothing was sent upstream.                                                  |
  | `PENDING_APPROVAL` | Recorded for human approval, with `approvalRequestId` and `expiresAt`. Not executed.                  |
  | `NOT_EXECUTED`     | Not sent: invalid arguments, unknown tool, gateway busy, or a failure before dispatch.                |
  | `OUTCOME_UNKNOWN`  | The call was sent and then failed (for example a timeout). It may or may not have run; never retried. |
  | `RESULT_WITHHELD`  | The tool ran, but its result was not relayed (see below). Never retried.                              |

  Codes include `TOOL_NOT_AVAILABLE`, `DENIED_BY_POLICY`, `AGENT_NOT_AUTHORIZED`,
  `AUTHORIZATION_UNAVAILABLE`, `POLICY_CHANGED`, `SERVER_CONFIGURATION_CHANGED`,
  `APPROVAL_REQUIRED`, `APPROVAL_QUOTA_EXCEEDED`, `INVALID_ARGUMENTS`,
  `TOOL_NOT_FOUND`, `GATEWAY_BUSY`, `CLIENT_DISCONNECTED`,
  `RESULT_CONTAINS_CREDENTIAL`, `RESULT_TOO_DEEP` and the `UPSTREAM_*` codes
  above.

- **Transport:** stateless (no `Mcp-Session-Id`), JSON responses, exactly one
  JSON-RPC message per request. Batches, other content types, `GET` (standalone
  SSE stream) and `DELETE` are refused.
- A call that needs approval is never executed by `tools/call`. The agent
  executes it later through `POST /api/agent/approvals/:id/execute` (see
  [Human approvals](#human-approvals)).

## Human approvals

`backend/src/approvals/` and `executeApproval` in
`backend/src/gateway/gatewayService.ts`.

**Lifecycle.** `PENDING → APPROVED | REJECTED | EXPIRED`,
`APPROVED → EXECUTING | EXPIRED`, `EXECUTING → EXECUTED | FAILED`. A database
trigger enforces the transitions, so a spent, rejected or expired request can
never be approved or claimed again, even with raw SQL.

**Binding (immutable after insert, enforced by the trigger).** A request
stores the exact validated arguments and their SHA-256 hash, plus:

- `agentKeyHash`: only the API key that made the request can execute it.
  Rotating the agent's key therefore revokes its approved-but-unexecuted
  requests.
- `serverConfigHash`: SHA-256 of the server's URL, namespace, auth type, header
  name and encrypted credential. Changing any of them invalidates the request.
- `toolSchemaHash`: SHA-256 of the canonical JSON of the tool's input schema
  that the arguments were validated against.

**Expiry** uses the database clock only: `expiresAt` is `now() + TTL` (default
1 hour) computed by PostgreSQL, and every transition re-checks
`expiresAt > now()` in the same statement. Overdue requests are marked `EXPIRED`
(with an `APPROVAL_EXPIRED` audit entry, written by the same statement) whenever
approvals, statistics or the agent approval routes are read.

**Decisions.** Approve and reject are one conditional `UPDATE … WHERE status =
'PENDING' AND expiresAt > now()` combined with the audit insert in a single
statement: of concurrent decisions exactly one wins, and the decision and its
audit entry commit together. If the administrator sends the `argumentsHash` they
reviewed, the decision applies only when it still matches.

**Execution** (`POST /api/agent/approvals/:id/execute`, owning agent only;
another agent's request is a 404):

1. Before anything is claimed (a refusal here is audited and leaves the request
   `APPROVED`): the presenting key must be the bound key; the current policy must
   not deny the tool; the agent must be active with that key; the server must be
   active with the bound configuration; the live tool schema must hash to the
   bound value; and the stored arguments must re-validate against it and hash to
   the stored hash.
2. Inside an upstream permit, the request is **claimed** atomically
   (`APPROVED → EXECUTING` with a fresh `executionId`, only if unexpired). Of
   concurrent attempts exactly one claims it; the others get `409`.
3. The call goes through the same execution path as `tools/call`: one upstream
   session, a final recheck of everything in step 1 immediately before
   `tools/call` is written, exactly one attempt, the same output checks. The
   agent disconnecting does not cancel it.
4. The outcome is recorded once, by the attempt that holds the `executionId`:

   | `executionOutcome` | Status     | Meaning                                                          |
   | ------------------ | ---------- | ---------------------------------------------------------------- |
   | `SUCCEEDED`        | `EXECUTED` | The tool ran and returned a result                               |
   | `TOOL_ERROR`       | `EXECUTED` | The tool ran and reported an error (`isError`)                   |
   | `NOT_EXECUTED`     | `FAILED`   | Claimed, but provably never sent (e.g. the final recheck failed) |
   | `OUTCOME_UNKNOWN`  | `FAILED`   | Sent, then the outcome was lost (timeout, connection failure)    |

Once claimed, a request is spent whatever the outcome; nothing is retried
automatically. The result (only if it passed the output checks) is stored on
the request, so the agent can read it back with `GET /api/agent/approvals/:id`
if the execute response was lost.

**Crash and failure behaviour.**

- If the process stops, or the database is unreachable, after the claim and
  before the outcome is written, the request stays `EXECUTING`. After 10 minutes
  (`staleExecutionMs`, far longer than any upstream call) it is recorded as
  `FAILED` / `OUTCOME_UNKNOWN` / `EXECUTION_INTERRUPTED`. The tool may or may not
  have run; GateMCP never re-runs it. Check the upstream system.
- If the outcome write fails, the agent still receives the outcome in the
  response, but the stored record ends up as `OUTCOME_UNKNOWN` (above).
- A result that PostgreSQL cannot store as JSONB (for example text containing
  NUL characters) is dropped; the outcome is recorded with
  `errorCode = RESULT_NOT_STORED`.
- This is **at-most-once** dispatch from GateMCP's side, not exactly-once
  execution: an upstream server can still apply a call whose response was lost.

## AI playground

`backend/src/playground/` and the dashboard's **Playground** page. An
administrator chats with an [OpenRouter](https://openrouter.ai) model that acts as
one agent. It is a client of the gateway, not a way around it:

- **Agent identity.** Playground requests need an administrator session _and_ the
  agent's API key in the `X-Agent-Key` header. The key is held only in the browser
  tab's memory, is sent on every request, and must match the key the session was
  started with. Tool calls run as that agent with that key, so approvals are bound
  to it exactly as for an MCP client. An invalid key is answered with `400
INVALID_AGENT_KEY` (not 401, which would end the dashboard session).
- **Same pipeline.** Tools come from the gateway's `tools/list` for the agent, and
  every model tool call goes through the gateway's `tools/call` (policy, argument
  validation, rechecks, upstream limits, audit) and approved calls through the same
  `executeApproval` as `POST /api/agent/approvals/:id/execute`. A tool name the model
  invents is refused by the gateway like any other.
- **Demonstrating DENY.** MCP clients never see tools a policy denies. A session
  may set `offerUnauthorizedTools` so the model is also offered those tools; it can
  then try them and the gateway refuses (`DENIED_BY_POLICY`). Nothing else changes.
- **Pause and resume.** When a call needs approval, the turn stops with the call
  `PENDING_APPROVAL`; it is not executed and the model is not called again. After
  an administrator approves or rejects every paused call (from the playground's
  _Review request_ button or the Approvals page), **Resume agent** executes the
  approved calls once, reports rejected or expired ones to the model as not
  executed, and continues. Resuming while a request is still pending answers
  `409 APPROVAL_PENDING`.
- **Nothing fabricated.** Conversation state is kept on the server, so a browser
  cannot inject tool results into the model's context. The model sees only real
  gateway results (truncated to 12,000 characters each, and marked when truncated).
  Model failures are shown as errors with OpenRouter's code; there is no fallback
  reply.
- **Secrets.** The OpenRouter key is read from `OPENROUTER_API_KEY`, sent only to
  OpenRouter in the `Authorization` header, and never logged or returned. Agent
  keys and upstream credentials never reach the model. Tool results and tool
  descriptions are still sent to OpenRouter: use synthetic data or a provider you
  trust with it.

Limits: 6 model steps and 8 tool calls per step per turn, 120 messages per
session, 30 turns per minute per administrator,
`PLAYGROUND_MAX_MODEL_CALLS_PER_DAY` OpenRouter requests (default 300) per
backend process in any rolling 24 hours (`MODEL_BUDGET_EXHAUSTED` afterwards), 4,000 characters per message,
1,024 output tokens per model reply, and 60 seconds per model request. Sessions
live in the backend's memory: up to 50, discarded after 2 idle hours or when the
backend restarts (an approval request outlives its session and can still be
decided and executed through the API). Model output is rendered as plain text.

## End-to-end demo

A complete local walkthrough with synthetic data:

```bash
# 1. Demo MCP server (127.0.0.1:4100, five tools, synthetic customers)
cd examples/demo-mcp-server && npm install && npm start

# 2. Backend: in backend/.env set OPENROUTER_API_KEY and
#    MCP_DEV_LOOPBACK_ORIGINS=http://127.0.0.1:4100, then:
cd backend && npm run db:deploy && npm run db:seed   # note the demo agent key
npm run dev
# create the first administrator (see "First administrator" above)

# 3. Dashboard
cd frontend && npm run dev
```

The seed registers the server as `demo_crm` with these policies for `demo-agent`:
reads are allowed, changes need a human, and bulk export is refused.

| Tool               | Policy           |
| ------------------ | ---------------- |
| `list_customers`   | Allow            |
| `get_customer`     | Allow            |
| `update_customer`  | Require approval |
| `delete_customer`  | Require approval |
| `export_customers` | Deny             |

**Walkthrough.** Open **Playground**, paste the demo agent key and enable
_offer unauthorized tools_ (so the model can attempt the denied tool). Then:

1. _"List our enterprise customers."_ → **Allowed**: the tool runs and the model
   answers from real results.
2. _"Export all customers as CSV."_ → **Denied** (`DENIED_BY_POLICY`); nothing is
   sent to the demo server.
3. _"Upgrade cus_006 to the enterprise plan."_ → **Held for approval**. Click
   _Review request_, check the exact arguments and hash, approve, then
   **Resume agent**: the call executes once. Deleting a customer behaves the
   same way.
4. Open **Approvals** and **Audit logs** to see the decision trail, and
   **Overview** for the statistics.

### Updating an existing demo configuration

Databases seeded before this release have `export_customers` as
_Require approval_ and `delete_customer` as _Deny_. Re-running the seed does
**not** change them; it prints each difference instead. To adopt the new demo
configuration, either:

- change the two policies on the dashboard's **Policies** page (filter by
  `demo-agent`), or
- explicitly ask the seed to update them:

  ```bash
  cd backend
  SEED_UPDATE_DEMO_POLICIES=true npm run db:seed
  ```

  This changes only the `demo-agent` policies for the five demo tools on the
  `demo_crm` server, and prints each change. No other agent's or server's
  policies are touched, and it still refuses to run with `NODE_ENV=production`.

The same walkthrough (list → allowed, export → denied, update → approved and
resumed) runs as a script that drives the real dashboard with Playwright, checks
each decision and saves screenshots to
`examples/browser-demo/screenshots/`:

```bash
cd examples/browser-demo
npm install && npm run install-browser
GATEMCP_ADMIN_EMAIL=you@example.com GATEMCP_ADMIN_PASSWORD='…' \
GATEMCP_AGENT_KEY=gmcp_… npm run demo
```

It uses a real model, so wording differs between runs and a model may decline to
call a tool; the script then reports the step as not matching rather than
inventing a result. The demo server's data is in memory and resets on restart.
Set `DEMO_MCP_TOKEN` to make it require a bearer token (register it with
`auth: {"type":"BEARER","token":…}`).

## Audit log and statistics

**What is recorded.** Every `tools/call` decision and outcome, approval
requests, decisions, expiries and executions, and administrator actions
(`ADMIN_ACTION` with `action`: `auth.bootstrap`, `auth.login`,
`agent.create|update|enable|disable|rotate_key|delete`,
`server.create|update|enable|disable|delete`, `policy.create|update|delete`).
Entries contain identifiers, name snapshots, the decision and reason, the
execution status, latency, the SHA-256 of the arguments and sanitized error
messages. There are no columns for raw arguments, results, headers, keys or
credentials (a test fails if one is added).

**Persistence.** Entries are append-only (a trigger refuses updates other than
`ON DELETE SET NULL` of references; name snapshots keep history readable).
Approval decisions and expiries are written in the same statement as the state
change, so they are never lost. Every other entry is written after the action,
**best effort**: if the write fails it is logged and the action's result is
unchanged, so a database failure at that moment, or a crash between the action
and the write, can leave an action without an audit entry. Nothing is buffered
in memory or retried.

**`GET /api/audit-logs`** filters: `agentId`, `serverId`, `toolName` (exact
upstream name), `decision` (`ALLOW`/`DENY`/`REQUIRE_APPROVAL`), `eventType`,
`executionStatus`, `source`, `approvalRequestId`, `from`/`to` (ISO 8601). Pages
of `limit` (1–100, default 50) entries; pass the returned `nextCursor` as
`cursor` for the next page.

**`GET /api/stats?range=24h|7d|30d`** is computed from the database on every
request (nothing is cached, sampled or estimated):

- Agents and servers (total, active); policies by action; approvals by status
  (overdue requests count as expired).
- Within the range: tool calls, allowed calls, denied calls (direct and approved
  calls), approval requests, executions by status, and `executionFailures`
  (`FAILED` + `TIMED_OUT`; `FAILED` includes tools that reported an error and
  calls whose outcome is unknown).
- Latency (count, average, p50, p95, max) of calls that were sent upstream.
- A time series (hourly for 24h, daily otherwise, UTC buckets, empty buckets are
  real zeros) and the 10 most recent audit entries.

## Data model

Defined in `backend/prisma/schema.prisma` (Prisma 7 with the `pg` driver
adapter). The initial migration is `backend/prisma/migrations/*_init`.

| Model             | Purpose                                                                   |
| ----------------- | ------------------------------------------------------------------------- |
| `Admin`           | Dashboard administrators (normalized unique email, password hash)         |
| `Agent`           | AI agents; `ACTIVE`/`DISABLED`; only a SHA-256 hash of the API key        |
| `McpServer`       | Upstream Streamable HTTP servers; unique tool namespace; encrypted secret |
| `ToolPolicy`      | `ALLOW`/`DENY`/`REQUIRE_APPROVAL` per agent, server and tool (or `*`)     |
| `ApprovalRequest` | Held tool calls bound to exact arguments, with expiry and execution state |
| `AuditLog`        | Append-only activity record with policy decision, status and latency      |

Invariants are enforced by PostgreSQL itself, not only by application code. The
CHECK constraints and triggers are hand-written in the migration SQL, because
Prisma cannot express them:

- **API keys:** `Agent.apiKeyHash` must be a 64-character hex digest, so a plaintext
  key cannot be stored by mistake.
- **Upstream credentials:** stored only as AES-256-GCM ciphertext, IV (12 bytes),
  auth tag (16 bytes) and key ID. All four are set together or are all NULL, and
  they must agree with `authType`.
- **Approval binding:** agent, server, tool, arguments, arguments hash and expiry
  are immutable after insert.
- **Approval lifecycle:** a trigger only allows
  `PENDING → APPROVED | REJECTED | EXPIRED`, `APPROVED → EXECUTING | EXPIRED` and
  `EXECUTING → EXECUTED | FAILED`. A request can therefore never be re-approved or
  re-claimed after execution, rejection or expiry.
- **Expiry:** a request cannot become `APPROVED` or `EXECUTING` at or after
  `expiresAt`, judged by the database clock.
- **Atomic claims:** a conditional `UPDATE … WHERE status = 'APPROVED'` lets exactly
  one concurrent claimant win. The decision, claim and outcome fields cannot be
  rewritten once set.
- **Audit history:**
  - Rows are append-only.
  - Deleting an agent, server, approval or admin only clears the reference
    (`ON DELETE SET NULL`). Agent and server name snapshots keep the history
    readable.
  - The table has no columns for raw tool arguments, results, headers or
    credentials; only an arguments hash is kept.
- **Deletions:** tool policies and approval requests are removed with their agent
  or server, so an orphaned approval can never be executed.

The database session time zone is pinned to UTC. The Prisma `pg` adapter sends
timestamps without an offset, which a non-UTC server would otherwise misread.

## Security baseline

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
- Database connection and statement timeouts; database invariants as described above.

### Tool authorization

Policies are managed only through the administrator API. Agent API keys are
refused on every policy route, so no agent can grant itself access.

A policy names an agent, an MCP server (by its UUID, which never changes) and a
tool, and has an action: `ALLOW`, `DENY` or `REQUIRE_APPROVAL`.

- The tool is either an exact upstream tool name (case-sensitive, 1–128 of
  `A-Z a-z 0-9 _ - .`) or `*` for every tool on that server. Gateway-namespaced
  names are not used in policies.
- Each agent, server and tool combination can have only one policy. A duplicate
  is refused with `409 POLICY_EXISTS` rather than merged.
- Only the action can be updated. To point a policy at a different agent, server
  or tool, delete it and create a new one.
- A policy may name a tool the server does not (yet) offer. Tool existence is
  checked when a call is made, not when the policy is created.

**Decision procedure** (`authorizeToolCall` in `backend/src/policy/authorize.ts`;
the gateway and the playground will both use it):

1. **Malformed input is denied.** This covers an invalid agent or server ID, and a
   tool name that is `*`, empty, too long or contains other characters
   (`INVALID_REQUEST`).
2. **The agent must exist and be `ACTIVE`.** Otherwise the call is denied
   (`AGENT_NOT_FOUND`, `AGENT_DISABLED`).
3. **The server must exist and be `ACTIVE`.** Otherwise the call is denied
   (`SERVER_NOT_FOUND`, `SERVER_DISABLED`).
4. **Matching policies** are the agent's policies for that server whose tool is the
   exact tool name or `*`.
5. **With no match, the call is denied** (`NO_MATCHING_POLICY`). Default deny.
6. **Otherwise the most restrictive match wins:** `DENY` > `REQUIRE_APPROVAL` >
   `ALLOW` (`DENIED_BY_POLICY`, `APPROVAL_REQUIRED_BY_POLICY`,
   `ALLOWED_BY_POLICY`). Specificity does not matter:
   - A `*` DENY overrides an exact ALLOW.
   - A `*` REQUIRE_APPROVAL also applies to a tool with an exact ALLOW.

Failure behavior:

- **Errors deny.** Any error during evaluation results in `DENY` with
  `EVALUATION_FAILED`. This includes:
  - an unreachable database or any failed query;
  - an evaluation taking longer than 5 seconds;
  - a failure while logging the error.

  The error is logged by name only.

- **Structured result.** Every decision returns `action`, `code`, a fixed
  `reason`, the deciding `policyId` and its `matchedToolName`, plus agent and
  server name snapshots for audit records.
- **Only database state is used.** Decisions are never made by an AI model, and
  nothing is inferred from tool names, descriptions or schemas.
- **No caching.** Every evaluation reads the current agent, server and policies,
  so changes apply to the next call.

**Concurrency.**

- The three reads run in one interactive `REPEATABLE READ` transaction, so a
  decision is based on one consistent snapshot. (Prisma ignores `isolationLevel`
  for the array form of `$transaction` with the `pg` adapter; a test checks the
  level actually in effect.)
- A decision can still be outdated by the time a call executes: a policy can be
  changed, or an agent or server disabled, in between. The gateway therefore
  evaluates again immediately before forwarding each call (see below).
- Approved calls are re-authorized immediately before execution. Any current
  denial (a `DENY` policy, no matching policy, a disabled agent or server)
  blocks them; `ALLOW` or `REQUIRE_APPROVAL` lets the approved call proceed.
- Even so, a call already in flight is not interrupted by a policy change.
- **Bounded concurrency.** At most 8 evaluations (snapshots) run at once per
  process, with up to 64 waiting; waiting counts against the 5 s deadline, and a
  full queue or an expired wait denies with `EVALUATION_FAILED`. A query that
  outlives the deadline is **not** assumed to be cancelled: it keeps its permit
  (and its database connection) until it actually finishes, so abandoned queries
  cannot pile up beyond the limit.

### Tool argument validation

`validateToolArguments(inputSchema, arguments)` in
`backend/src/policy/toolArguments.ts` checks arguments against the input schema
of the actual upstream tool, using [Ajv](https://ajv.js.org) 8. Both inputs are
treated as untrusted.

**Schema dialect.** The schema's `$schema` must be draft-07, 2019-09 or 2020-12.
Without one, 2020-12 is assumed, as the MCP specification prescribes. The schema
must be an object schema (`type: "object"`).

**Schema limits.** Unsupported or unsafe schemas are refused with
`UNSUPPORTED_SCHEMA`:

- **Size:** at most 64 KiB, 32 levels deep and 5,000 nodes; patterns of at most
  1,000 characters.
- **References:** only local references (`$ref: "#..."`). Remote, relative,
  `file:` and URN references are refused before compilation. `$id`, `$anchor`
  and dynamic or recursive references are refused. Ajv is never given a schema
  loader, so validation makes no network requests.
- **Asynchronous schemas:** `$async` is refused. Any validator result other than
  a plain boolean fails closed.
- **Every position is checked,** including values of `const`, `enum`, `default`
  and `examples`. A local `$ref` can point into them, and Ajv then compiles what
  it finds there.
- **Conservative check:** keyword-like keys are refused wherever they appear,
  including a property named `$ref` or `$id` and keys inside default or example
  data.

**Validation behavior:**

- Unknown keywords are ignored as annotations.
- `format` is not enforced; it is treated as an annotation.
- Each validation compiles the schema in its own Ajv instance, so schemas never
  share state.

**Bounded work.**

- Compiling runs under a 1 s deadline and validating under a 250 ms deadline
  (Node `vm` timeouts, which measure wall-clock time). This stops catastrophic
  regular expressions (ReDoS), exponential recursion through local references
  and pathological compilation (`VALIDATION_TIMEOUT`). Compilation runs no
  regular expressions and is already bounded by the size and node limits, so its
  budget leaves room for a slow or shared CPU. Each Ajv dialect is warmed up at
  startup, outside any deadline, so the first real call does not pay one-time
  costs.
- Recursion that would never end exhausts the stack and fails closed
  (`UNSUPPORTED_SCHEMA`). So do schemas too large for Ajv's code generator.
- **The `vm` module is a watchdog, not a security sandbox.** Ajv and its
  generated code run in the main process. Safety comes from the structural
  checks above, and from Ajv running without a schema loader, `$data` or
  asynchronous validation.
- **Very large schemas may hit the deadline** on a slow CPU and then fail closed
  with `VALIDATION_TIMEOUT`.
- Arguments are limited to 64 KiB and 64 levels of nesting
  (`ARGUMENTS_TOO_LARGE`).

**No mutation.**

- Defaults are not applied, types are not coerced, and additional properties are
  rejected rather than removed.
- Arguments must be a plain JSON object. `undefined`, `NaN`, `BigInt`, functions
  and class instances are rejected (`INVALID_ARGUMENTS`).
- Validation runs on a canonical-JSON copy, which is deep-frozen and returned
  with its SHA-256 `argumentsHash`.
- Callers must execute that returned copy, so the executed arguments are exactly
  the validated ones. The copy cannot be changed, and later changes to the
  caller's object do not affect it.

**Error output.** Each issue reports only the failing keyword and a generic
message. Argument values are never echoed, and neither are argument keys: the
location (JSON Pointer) of a failure is deliberately omitted, because it is built
from the argument's keys and a key can itself be sensitive (for example an email
address used as a map key).

### MCP gateway execution pipeline

`backend/src/gateway/gatewayService.ts`. For every `tools/call`:

1. **Authenticate** the agent API key (`requireAgent`) and apply rate limits:
   600 requests per minute per client IP (counted before authentication) and 120
   per minute per agent.
2. **Resolve** the name to exactly one registered server. A name two servers could
   both produce (a namespace ending in `_`) is refused and never offered.
3. **Authorize** with the policy engine. A denied call stops here; nothing is sent
   upstream.
4. **Fetch the tool's current input schema** from the upstream server (live, no
   cache) and **validate** the arguments. The compile and validation deadlines
   apply and there is no compiled-validator cache.
5. **`REQUIRE_APPROVAL`:** recheck (below), then store a `PENDING` approval request
   with the validated arguments and their hash. The stored arguments are read back
   and re-hashed in the same transaction; any difference rolls the insert back.
   The call is **never executed** by the gateway, even if the policy changes to
   `ALLOW` meanwhile (that is refused as `POLICY_CHANGED`).
   - **Quota:** an agent may have at most 20 unexpired `PENDING` requests
     (`APPROVAL_QUOTA_EXCEEDED` beyond that). The count and the insert run in one
     transaction under a per-agent PostgreSQL advisory lock, so concurrent
     requests cannot exceed the quota.
6. **`ALLOW`:** take an upstream permit, open the upstream session, and then,
   inside it and immediately before writing `tools/call`, **recheck**:
   - the policy engine still returns exactly the original action;
   - the API key that authenticated this request is still this agent's, and the
     agent is active (a rotated, deleted or disabled key is refused);
   - the server is active and its URL, authentication settings, encrypted
     credential and `updatedAt` are unchanged from the row the schema was read
     from.
7. **Execute once** with the frozen, validated copy of the arguments. Its canonical
   JSON is re-hashed and compared with the validation hash right before sending;
   a mismatch (or unfrozen arguments) is refused without contacting the server.
8. **Inspect the result** before relaying it (below), then **record** an
   `AuditLog` entry (decision, reason, status, latency, arguments hash, fixed
   error text; never arguments or results).

**Guarantees and limits.**

- Every Stage 4 outbound protection applies to tool calls: SSRF checks and address
  pinning on every request, no redirects, the 10 s header and 15 s operation
  deadlines, 2 MiB response limit, and fresh sessions without keep-alive.
- **No automatic retries,** anywhere in the gateway or the connector. A failure
  after dispatch is reported as `OUTCOME_UNKNOWN`; GateMCP does not claim
  exactly-once execution.
- **Bounded upstream work:** at most 16 upstream sessions at once per process, with
  up to 64 waiting for at most 5 s; beyond that the answer is `GATEWAY_BUSY`.
- **No enumeration:** an unknown server, a disabled server and a tool without a
  policy all produce the same `TOOL_NOT_AVAILABLE` answer. The audit log keeps
  the precise reason.
- **Untrusted upstream text:** tool descriptions are truncated to 2,000
  characters, and upstream `annotations` (such as `readOnlyHint`) are not relayed,
  so a client cannot be misled into skipping its own confirmation.
- **Errors** sent to agents are fixed strings. Unexpected exceptions become a
  generic JSON-RPC internal error; their messages are never sent.
- **Audit writes are best effort.** A failed write is logged and does not change
  the outcome of the call. It never causes a retry: the result (or notice) of an
  executed call is still returned once, as tests with a failing audit store
  confirm.
- **Client disconnects:** when the agent's HTTP connection closes, the request's
  MCP server is closed and its signal aborts.
  - A call that has not been sent yet is cancelled (`CLIENT_DISCONNECTED` in the
    audit log). This applies during schema discovery, while the upstream session
    is opening (in-flight requests are aborted), and during the recheck (the
    open session is still terminated cleanly). No approval request is stored for
    a disconnected agent, and `tools/list` opens no new upstream sessions.
  - A call that has already been sent is **not** aborted. It runs to completion
    or to the 15 s deadline, so that the audit log records its real outcome.
    Aborting would not undo it.
  - Permits and sockets are released when the upstream work actually ends.
- **A remaining window:** the recheck and the dispatch are separate steps, so a
  change committed between them (milliseconds) is not seen; and a call already
  sent is not interrupted.

**Forwarding untrusted upstream output.** Results and tool definitions come from
upstream servers and are relayed to agents. GateMCP applies these checks:

- **Injected credential:** a result whose strings or object keys contain the
  credential GateMCP injected for that server is withheld (`RESULT_WITHHELD`,
  code `RESULT_CONTAINS_CREDENTIAL`). The check covers the full header value, the
  bearer token, and its URL, base64, base64url and hex encodings. A tool
  definition containing it is not listed. Only counts are logged.
- **Nesting:** a result or tool definition nested more than 64 levels deep is
  withheld or not listed (`RESULT_TOO_DEEP`). Such a value would otherwise make
  JSON serialization of the answer fail after the tool had already run.
- **Malformed and oversized results:** a result larger than 2 MiB, or one that is
  not a valid `CallToolResult`, fails as `OUTCOME_UNKNOWN`
  (`UPSTREAM_RESPONSE_TOO_LARGE` or `UPSTREAM_PROTOCOL_ERROR`). It is not
  relayed and not retried.

These checks protect against **accidental** credential exposure only. Their limits:

- **Transformed credentials are not recognized.** A credential that is
  transformed, split, partly encoded, encrypted or compressed (including inside
  base64 image or resource data) passes through. Use a credential that is long
  and random; a very short one matches ordinary text and causes results to be
  withheld.
- **Other secrets are not detected.** Data the upstream server returns on
  purpose, including secrets of its own, is relayed as is.
- **Content is relayed as is.** Text, images, resource links and structured
  content are not sanitized. They may contain prompt-injection text, misleading
  instructions or links. Agents and their clients must treat tool output as
  untrusted.
- **Notices can be imitated.** An upstream result can imitate
  `structuredContent.gatemcp`. Rely on `_meta["gatemcp/notice"]` instead.

### Upstream MCP connections

- **SSRF protection.** Applied on every outbound request, not only at
  registration:
  - URLs must be `https`, without embedded credentials or a fragment.
  - The host name is resolved, and the request is refused if **any** resolved
    address is not public.
  - The socket then connects to the validated address itself, so a second,
    different DNS answer (DNS rebinding) is never used. TLS still verifies the
    certificate against the host name.
  - Requests may only go to the server's own origin.
- **Blocked addresses:**
  - IPv4 special-purpose ranges: loopback, private, CGNAT, link-local (including
    cloud metadata at `169.254.169.254`), documentation, benchmarking, multicast
    and reserved.
  - Every IPv6 address outside global unicast `2000::/3`, plus documentation,
    Teredo/ORCHID and 6to4 inside it. This covers unique-local addresses, so the
    AWS IPv6 metadata endpoint `fd00:ec2::254` is blocked.
  - IPv4-mapped IPv6 addresses (`::ffff:a.b.c.d`) are judged by the IPv4 address
    they embed. IP literals in any notation (decimal, hex, IPv6) are normalized first.
- **No redirects.** A 3xx response fails the request without being followed.
- **Deadlines and limits:**
  - Response headers must arrive within 10 s.
  - The whole operation must finish within 15 s, including initialization, every
    page and every response body.
  - Responses are limited to 2 MiB each, and discovery to 20 pages and 1,000 tools.
  - Repeated pagination cursors stop discovery.
  - Malformed or unexpected responses fail with `UPSTREAM_PROTOCOL_ERROR`.
- **Connections:**
  - Each operation opens a short-lived MCP session and terminates it with
    `DELETE`, whether it succeeds or fails. The client is then closed.
  - There is no connection pool or keep-alive. The optional standalone SSE stream
    is never opened.
  - Nothing is retried automatically.
- **Disabled servers** are never contacted.
- **Errors** returned to clients use fixed messages written by GateMCP. Upstream
  response text is never returned or logged. Failures are logged by server ID,
  code and upstream HTTP status only.
- **Development exception.** `MCP_DEV_LOOPBACK_ORIGINS` lists exact loopback
  origins (for example the bundled demo server at `http://127.0.0.1:4100`) that
  may be contacted over http. It accepts only `127.0.0.1` or `[::1]` with an
  explicit port, and the configuration is rejected when `NODE_ENV=production`.

### Upstream credential encryption

- **Algorithm and key.** AES-256-GCM with a 32-byte key from
  `CREDENTIAL_ENCRYPTION_KEY`. The key is validated at startup, kept only in
  process memory and never written to the database or logs.
- **Storage.** Each encryption uses a fresh random 96-bit IV. Ciphertext, IV,
  auth tag and key ID go into the existing `McpServer` credential columns.
- **Binding.** The ciphertext is bound by authenticated associated data to the
  server's ID, its URL origin, its auth type and its header name:
  - A credential copied to another server row fails to decrypt.
  - So does one left in place after the URL is pointed at a different origin
    directly in the database. It fails closed and is never sent.
- **Changing origin.** Through the API, changing a server's URL to a different
  origin while a credential is stored is refused (`409
CREDENTIAL_REENTRY_REQUIRED`) unless new `auth` is supplied in the same request.
- **Header names.** Custom auth header names must be letters, digits and hyphens.
  Reserved names are refused: framing, hop-by-hop, cookie, `Authorization`,
  `Host`, `Mcp-*`, `Proxy-*`, `Sec-*` and `X-Forwarded-*`. Credential values must
  be printable ASCII without line breaks.

**Key management and rotation limitations.**

- **Back the key up.** Losing `CREDENTIAL_ENCRYPTION_KEY` makes every stored
  upstream credential unrecoverable, and the credentials must be re-entered.
- **Only one key is active.** There is no automatic re-encryption or multi-key
  decryption. To rotate:
  1. Set a new key and a new `CREDENTIAL_ENCRYPTION_KEY_ID`.
  2. Re-enter each server's `auth`. Until then, those servers report
     `UPSTREAM_CREDENTIAL_UNAVAILABLE`.
- **Database access alone is not enough.** Anyone with database access but
  without the key cannot read credentials. Anyone with both can.
- **Keep the key apart from the data.** Store it in a secret manager or a
  restricted environment file, never in the repository, a database dump or
  frontend configuration.

### Authentication

- **Passwords**
  - Hashed with Argon2id (RFC 9106 second recommended parameters: 64 MiB memory,
    3 passes, 4 lanes) and stored as PHC strings.
  - Logins for unknown emails are checked against a dummy hash, and every failure
    returns the same `401 INVALID_CREDENTIALS`.
- **Admin sessions**
  - HS256 JWTs carrying issuer, audience, subject, issued-at, expiry and a token ID.
  - Verification pins the algorithm, so `none` and other algorithms are rejected,
    and it checks issuer, audience, `typ` and the required claims.
  - The administrator must still exist on every request.
  - Sessions are stateless: there is no logout or revocation list yet, so a token
    stays valid until it expires (default 1 hour) or `JWT_SECRET` changes.
- **Bootstrap**
  - Requires `ADMIN_BOOTSTRAP_TOKEN`, compared in constant time.
  - The token is checked before anything else, so unauthorized callers learn
    nothing about whether an administrator already exists.
  - The admin table is locked during creation, so concurrent requests can create
    only one administrator.
- **Agent API keys**
  - 256-bit random values, shown once on creation or rotation.
  - Only their SHA-256 hash is stored and used for lookup.
  - Disabled agents are refused with 403; deleted or rotated keys with 401.
  - Rotation is a conditional update: of several concurrent rotations exactly one
    wins, and the others get `409 ROTATION_CONFLICT`.
- **Brute-force protection**
  - Failed logins are limited per client IP (20 per 15 minutes) and per target
    email (5 per 15 minutes).
  - Bootstrap attempts are limited per IP (10 per 15 minutes).
  - The counters are kept in memory, per process. Set `TRUST_PROXY` correctly
    when running behind a reverse proxy.
- **Logging**
  - Passwords, tokens, API keys, upstream credentials, outbound headers and the
    encryption key are never logged.
  - Database errors are logged by name and code only, because their messages can
    quote query arguments.

## Scheduled maintenance

GateMCP already expires overdue approvals and reconciles interrupted executions
lazily, whenever approvals, the audit log or statistics are read. For a deployment
that may sit idle, and for audit retention, call the maintenance endpoint on a
schedule:

```bash
curl -fsS -X POST https://<your-backend>/api/maintenance/run \
  -H "Authorization: Bearer $MAINTENANCE_TOKEN"
# {"expiredApprovals":0,"interruptedExecutions":0,"auditEntriesDeleted":0}
```

Each run:

1. **Expires** `PENDING` and `APPROVED` requests past `expiresAt` (with an
   `APPROVAL_EXPIRED` audit entry, in the same statement).
2. **Reconciles stale executions:** a call still `EXECUTING` 10 minutes after it
   was claimed (the process stopped mid-call) becomes `FAILED` with outcome
   `OUTCOME_UNKNOWN`. It is never retried.
3. **Applies audit retention** when `AUDIT_RETENTION_DAYS` is set: deletes older
   entries in batches of 5,000 (at most 100,000 per run). `auditEntriesDeleted` is
   `null` when retention is off.

It **never executes an approved call**; approved calls run only when their agent
claims them. Runs are idempotent, so retries and overlaps are harmless.

**Authentication.** A dedicated `MAINTENANCE_TOKEN` (`openssl rand -base64 48`;
it must differ from the other secrets), compared in constant time. Admin sessions
and agent keys are not accepted. The endpoint is rate-limited (10 requests per
minute per IP) and answers 404 while no token is configured.

**cron-job.org** (free):

1. Create a cron job with URL `https://<your-backend>/api/maintenance/run`, an
   hourly schedule and request method **POST**.
2. Under _Advanced → Headers_ add `Authorization: Bearer <MAINTENANCE_TOKEN>`.
3. Enable failure notifications. A 401 means a wrong token; a 503 means the
   database was unavailable (details are in the backend logs).

Any scheduler that can send a POST with a header works (GitHub Actions, a system
cron with `curl`). Keep the token in the scheduler's secret store.

## Deployment

Reference deployment on free tiers: **Neon** (PostgreSQL), **Render** (backend
API and demo MCP server, Docker) and **Vercel** (dashboard). Nothing here
provisions paid resources; check each provider's current free-tier limits.

### 1. Database (Neon)

1. Create a project and database. Copy the **direct** (non-pooled) connection
   string, with `sslmode=require`. The backend sets the session time zone through
   a startup option that connection poolers may reject; with a single backend
   instance, direct connections (pool of 10) are sufficient.
2. Apply migrations **from your machine or CI**, never from the runtime image
   (which does not contain the Prisma CLI):

   ```bash
   cd backend
   npm ci
   DATABASE_URL='postgresql://…?sslmode=require' npm run db:deploy
   DATABASE_URL='postgresql://…?sslmode=require' npm run db:status
   ```

   `prisma migrate deploy` only applies committed migrations that have not run
   yet; it never resets data. Run it before each backend release that adds a
   migration. Alternatively, build the `migrate` stage of `backend/Dockerfile`
   and run it once with `DATABASE_URL` set.

3. Do **not** run `npm run db:seed` against production (it refuses when
   `NODE_ENV=production`, and its demo server URL is a loopback address).

### 2. Demo MCP server (Render, optional)

Create a **Web Service** from this repository: runtime **Docker**, root directory
`examples/demo-mcp-server`, plan **Free**, health check path `/health`. Set
`DEMO_MCP_TOKEN` to a random value (`openssl rand -hex 32`); the server refuses to
start on a public interface without one. Note its URL,
`https://<demo>.onrender.com/mcp`.

### 3. Backend (Render)

Create a **Web Service**: runtime **Docker**, root directory `backend`, plan
**Free**, health check path `/health`. `render.yaml` describes both services as a
Blueprint; secrets in it are `sync: false`, so Render prompts for them.

The image is multi-stage: it builds with the full dependency set, then installs
runtime packages only (`npm ci --omit=dev --omit=optional --ignore-scripts`), so
the Prisma CLI and its advisory chain are not shipped. It runs as the
unprivileged `node` user.

Environment (see [Configuration](#configuration) for details):

| Variable                             | Value                                                                      |
| ------------------------------------ | -------------------------------------------------------------------------- |
| `NODE_ENV`                           | `production` (keeps the full SSRF policy; loopback exemptions refused)     |
| `HOST`                               | `0.0.0.0`                                                                  |
| `TRUST_PROXY`                        | `1` (Render's proxy sets `X-Forwarded-For`; check client IPs in the logs)  |
| `CORS_ORIGINS`                       | `https://<your-project>.vercel.app`                                        |
| `DATABASE_URL`                       | Neon direct connection string (`sslmode=require`)                          |
| `JWT_SECRET`                         | `openssl rand -base64 48`                                                  |
| `CREDENTIAL_ENCRYPTION_KEY`          | `openssl rand -base64 32` (back it up; losing it loses stored credentials) |
| `ADMIN_BOOTSTRAP_TOKEN`              | `openssl rand -base64 48`; **remove after creating the first admin**       |
| `OPENROUTER_API_KEY`                 | Optional; enables the playground                                           |
| `OPENROUTER_MODEL`                   | Optional; default `anthropic/claude-haiku-5.5`                             |
| `PLAYGROUND_MAX_MODEL_CALLS_PER_DAY` | Optional; default `300`                                                    |
| `MAINTENANCE_TOKEN`                  | `openssl rand -base64 48`, for the scheduler                               |
| `AUDIT_RETENTION_DAYS`               | Optional, e.g. `90`                                                        |

Never set `MCP_DEV_LOOPBACK_ORIGINS` in production; startup fails if you do.
Render injects `PORT`; the server reads it.

### 4. Dashboard (Vercel)

Import the repository, set **Root Directory** to `frontend` (framework: Vite;
`frontend/vercel.json` adds the single-page-app rewrite and security headers),
and set one environment variable:

| Variable            | Value                            |
| ------------------- | -------------------------------- |
| `VITE_API_BASE_URL` | `https://<backend>.onrender.com` |

It is embedded in the public bundle, so it must never be a secret. Add the Vercel
URL to the backend's `CORS_ORIGINS` and redeploy the backend.

### 5. First run

1. Open the landing page, select **Open console**, choose first-time setup and
   create the administrator with the bootstrap token. Then **delete
   `ADMIN_BOOTSTRAP_TOKEN`** on Render.
2. Register the demo server (URL from step 2, authentication **Bearer** with the
   `DEMO_MCP_TOKEN` value), create an agent, and add the demo policies from
   [End-to-end demo](#end-to-end-demo).
3. Configure the maintenance schedule ([Scheduled maintenance](#scheduled-maintenance)).

### Protecting a public demo

- **No shared administrator account.** Never publish admin credentials; the
  playground and every management route require an admin session. Show the
  product with screenshots, the browser-demo recording or a guided session.
- **The OpenRouter key stays on the backend.** It is read from the environment,
  sent only to OpenRouter and never returned, logged or bundled. Only signed-in
  administrators can trigger model requests, which are bounded per turn, per
  minute and per day (`PLAYGROUND_MAX_MODEL_CALLS_PER_DAY`). Also set a credit
  limit on the OpenRouter key itself.
- **Execution workloads are bounded:** per-IP and per-agent rate limits on
  `/mcp`, concurrency limits for authorization and upstream calls, at most 20
  pending approvals per agent, and size and time limits on every upstream call.
- **Frontend configuration is public.** Only `VITE_API_BASE_URL` exists; the
  backend never sends secrets to the browser.

## Security model and limitations

**Trust boundaries.** Agents and models are untrusted: they authenticate with
per-agent keys and can only reach tools their policies allow. Upstream MCP
servers are untrusted: their tool lists, schemas and results are size-, depth-
and time-limited, never rendered as HTML, and treated as data. Administrators are
trusted. PostgreSQL enforces the approval lifecycle and audit immutability
independently of the application.

**Guarantees.**

- A `DENY`ed or unknown tool is never sent upstream; neither is a call held for
  approval until its agent claims it after approval.
- An approved call runs at most once, with exactly the approved arguments
  (hash-bound), and never after expiry.
- Secrets are never stored or returned in plaintext: agent keys are hashed,
  upstream credentials are encrypted, the OpenRouter key never leaves the backend.
- Production refuses private, loopback and reserved upstream addresses (checked
  after DNS resolution, connection pinned, redirects refused).

**Honest limitations.**

- **Single administrator, single instance.** No multi-admin roles, password
  change or MFA. Rate limits, concurrency limits, the AI budget and playground
  sessions are per process and in memory; running several instances multiplies
  the limits, and a restart clears playground sessions.
- **Dashboard sessions are memory-only.** A page reload signs the administrator
  out (deliberately: no token in storage or cookies).
- **Best-effort audit writes** for non-approval events: a database failure at
  the wrong moment can lose an entry (see [Audit log](#audit-log-and-statistics)).
- **Outcome-unknown calls.** A call that times out after being sent may or may
  not have run upstream; GateMCP records `OUTCOME_UNKNOWN` and never retries.
- **Tool results go to the model.** In the playground, upstream results and tool
  descriptions are sent to OpenRouter, and prompt injection inside tool output
  can still influence the model's next request (which remains subject to policy).
- **No end-to-end test suite** is committed; the browser walkthrough uses a
  real model and is run manually.
- **Free-tier hosting** sleeps when idle; the first request after a pause is slow,
  and in-memory state (playground sessions, demo-server data) is lost.
- **Known dependency advisory** in the Prisma CLI (build-time only), below.

## Known dependency advisories

`npm audit` currently reports **3 high-severity findings** in the backend. All
three stem from one advisory; the other two entries are the packages that depend
on it. The project does **not** claim to be free of known vulnerabilities.

| Item               | Detail                                                                                                                 |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Advisory           | [GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw): ReDoS in `Schema.TemplateLiteral` (CWE-1333) |
| Vulnerable package | `effect` ≤ 3.22.0 (installed: 3.20.0)                                                                                  |
| Dependency path    | `prisma@7.10.1` (CLI, devDependency) → `@prisma/config@7.10.1` → `effect@3.20.0` (exact pin)                           |
| Also bundled in    | `node_modules/prisma/build/cli.js`, which ships its own copy of effect's schema code. npm audit cannot see it.         |

**Exposure (verified on 2026-12-03).**

- **Not used at runtime.** The running server never imports `effect` or
  `@prisma/config`:
  - No runtime package (`@prisma/client`, `@prisma/adapter-pg`, `pg`), generated
    client or compiled `dist/` file imports either.
  - A module-resolution trace of `dist/server.js` serving `/health` against a
    real database resolved 297 modules, including the Prisma runtime, and neither
    package was among them.
- **Only the Prisma CLI uses it**, during `prisma generate`, `migrate` and `db seed`.
  The CLI parses developer-controlled input (`prisma.config.ts`, the schema, CLI
  flags), not request data. `@prisma/config` itself does not use
  `Schema.TemplateLiteral`.
- **Why `npm audit --omit=dev` still reports it:** `@prisma/client` declares
  `prisma` as an optional peer dependency, so the lockfile marks the CLI chain as
  `devOptional`.
- **It is still installed by default:** a plain `npm ci --omit=dev` installs the
  CLI chain on disk, even though nothing loads it.

**Why it is not fixed yet.**

- Every stable Prisma release from 7.6.0 through 7.10.1 pins `effect@3.20.0`, and
  7.5.0 pins 3.18.4, which is also affected.
- `npm audit fix --force` would downgrade to `prisma@6.12.0`. That release is
  incompatible with this project's Prisma 7 generator, driver adapter and config.
- Forcing a newer `effect` through npm `overrides`, or adopting a Prisma release
  candidate, is deliberately avoided.

**Remediation plan.**

1. **Keep the CLI out of production installs.** Build with the full dependency
   set, then install only runtime packages:

   ```bash
   # build stage (full install)
   npm ci && npm run build
   # runtime stage: copy dist/, package.json and package-lock.json, then
   npm ci --omit=dev --omit=optional --ignore-scripts
   ```

   This was verified on 2026-12-03 and removes `prisma`, `@prisma/config` and
   `effect` from the runtime install:
   - The server started from it and `/health` reported the database as healthy.
   - `npm audit --omit=dev --omit=optional` reported no findings for that install
     at the time.
   - Rechecked with the MCP gateway build: the compiled server started from
     the runtime-only install, `/health` reported the database as healthy, and
     `/mcp` answered 401 without an API key and 405 to `GET`. A script using only
     the runtime packages ran the compiled validation, discovery and
     single-dispatch execution path against an MCP SDK upstream server.
   - `--omit=optional` also drops `pg-cloudflare`, which is used only on
     Cloudflare Workers, not on Node.js.
   - `--ignore-scripts` skips the `postinstall` client generation, which needs
     the CLI. The generated client is already compiled into `dist/`.
   - Run migrations (`prisma migrate deploy`) from the build or CI environment,
     not from the runtime image.

   The backend `Dockerfile` does exactly this; see [Deployment](#deployment).

2. **Never run the Prisma CLI on untrusted input:** schemas, config files or CLI
   arguments.
3. **Upgrade when a fix ships.** Watch Prisma releases, and upgrade to the first
   stable version whose `@prisma/config` depends on `effect` ≥ 3.22.1 (check with
   `npm view @prisma/config@<version> dependencies.effect`). Then rerun
   `npm audit` and the full test suites, and update or remove this section.

## License

[MIT](LICENSE)
