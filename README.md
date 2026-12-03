# GateMCP

GateMCP is a lightweight security, policy enforcement and human approval
gateway for AI agents that use [Model Context Protocol](https://modelcontextprotocol.io)
tools. It sits between agents and upstream MCP servers, decides whether each
tool call is allowed, denied or needs a human's approval, and records what happened.

> **Status: early development.** Implemented so far: the application foundation
> (Express API with configuration validation, centralized error handling and a
> health endpoint; React/Vite/Tailwind frontend that reports backend health), the
> PostgreSQL schema and persistence layer, and administrator authentication with
> agent API key management. MCP connectivity, tool policies, the MCP gateway, the
> approval workflow, audit logging endpoints, the dashboard pages and the AI
> playground are **not implemented yet**.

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
cp .env.example .env   # set DATABASE_URL, TEST_DATABASE_URL, JWT_SECRET and,
                       # for first-time setup, ADMIN_BOOTSTRAP_TOKEN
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
the demo tools. It prints the demo agent's API key **once**, when the agent is
first created; only the key's SHA-256 hash is stored. Re-running the seed never
rotates or re-displays the key. No administrator is seeded. The demo MCP server
itself is added in a later stage.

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

The page shows whether the backend at `VITE_API_BASE_URL` is reachable.

## Configuration

### Backend (`backend/.env`)

Validated at startup with Zod. The process exits with a list of invalid
variable names (values are never printed) if configuration is wrong.

| Variable                | Default                 | Description                                                      |
| ----------------------- | ----------------------- | ---------------------------------------------------------------- |
| `NODE_ENV`              | `development`           | `development`, `test` or `production`                            |
| `HOST`                  | `127.0.0.1`             | Listen interface. Use `0.0.0.0` only behind a firewall/proxy.    |
| `PORT`                  | `4000`                  | Listen port (1–65535)                                            |
| `CORS_ORIGINS`          | `http://localhost:5173` | Comma-separated bare browser origins. Wildcards are rejected.    |
| `LOG_LEVEL`             | `info`                  | `silent`, `error`, `warn`, `info` or `debug`                     |
| `DATABASE_URL`          | _(required)_            | `postgresql://` connection URL for the application database      |
| `JWT_SECRET`            | _(required)_            | HS256 key for admin sessions; ≥ 32 chars, no placeholders        |
| `JWT_TTL_SECONDS`       | `3600`                  | Admin session lifetime (300–86400 seconds)                       |
| `ADMIN_BOOTSTRAP_TOKEN` | _(unset)_               | Authorizes the one-time first-admin bootstrap; unset disables it |
| `TRUST_PROXY`           | `0`                     | Trusted reverse-proxy hops; sets the client IP for rate limits   |

Generate secrets with `openssl rand -base64 48`. `JWT_SECRET` and
`ADMIN_BOOTSTRAP_TOKEN` must differ. Changing `JWT_SECRET` invalidates every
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

## API (implemented so far)

All bodies are JSON. Errors have the shape
`{"error":{"code","message","details?","requestId"}}`. Responses that carry
credentials are sent with `Cache-Control: no-store`.

| Method & path                     | Auth            | Purpose                                                     |
| --------------------------------- | --------------- | ----------------------------------------------------------- |
| `GET /health`                     | none            | Liveness and database reachability                          |
| `POST /api/auth/bootstrap`        | bootstrap token | Create the first administrator (one time)                   |
| `POST /api/auth/login`            | none            | Exchange email + password for an admin session token        |
| `GET /api/auth/me`                | admin           | Current administrator                                       |
| `GET /api/agents?status=`         | admin           | List agents (`ACTIVE` / `DISABLED` filter)                  |
| `POST /api/agents`                | admin           | Create an agent; the response includes its API key **once** |
| `GET /api/agents/:id`             | admin           | Get one agent                                               |
| `PATCH /api/agents/:id`           | admin           | Update `name` and/or `description`                          |
| `POST /api/agents/:id/disable`    | admin           | Disable an agent (its key is refused with 403)              |
| `POST /api/agents/:id/enable`     | admin           | Re-enable an agent                                          |
| `POST /api/agents/:id/rotate-key` | admin           | Issue a new key; the old key stops working immediately      |
| `DELETE /api/agents/:id`          | admin           | Delete an agent (audit history is kept)                     |
| `GET /api/agent/me`               | agent key       | Which agent a key belongs to                                |

Send credentials as `Authorization: Bearer <token>`:

- **Admin** routes need a session token from `/api/auth/login`.
- **Agent** routes need an agent API key (`gmcp_…`).

Neither credential works on the other kind of route.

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
  they must agree with `authType`. The encryption itself is implemented in a later
  stage.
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
- Database connection and statement timeouts; database invariants as described above.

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
  - Passwords, tokens, API keys and authorization headers are never logged.
  - Database errors are logged by name and code only, because their messages can
    quote query arguments.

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
   - `--omit=optional` also drops `pg-cloudflare`, which is used only on
     Cloudflare Workers, not on Node.js.
   - `--ignore-scripts` skips the `postinstall` client generation, which needs
     the CLI. The generated client is already compiled into `dist/`.
   - Run migrations (`prisma migrate deploy`) from the build or CI environment,
     not from the runtime image.

   Full deployment instructions follow in the release stage.

2. **Never run the Prisma CLI on untrusted input:** schemas, config files or CLI
   arguments.
3. **Upgrade when a fix ships.** Watch Prisma releases, and upgrade to the first
   stable version whose `@prisma/config` depends on `effect` ≥ 3.22.1 (check with
   `npm view @prisma/config@<version> dependencies.effect`). Then rerun
   `npm audit` and the full test suites, and update or remove this section.

## License

No license has been chosen yet.
