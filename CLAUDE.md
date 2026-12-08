# Aivanta — Project Instructions

> **Every session:** read this file fully, then `docs/PROGRESS.md` (current phase and status), then that phase's section in `docs/PROJECT_ROADMAP.md` (requirements and acceptance criteria). The roadmap is the source of truth for scope; this file is the source of truth for how work is done.

---

## 1. Project vision

**Aivanta is a self-hosted AI automation and orchestration platform** (tagline: *Your AI. Your workflows. Your schedule. Automatically.*). Users connect AI providers, write reusable prompts, and attach them to triggers: schedules, webhooks, events, or a manual button. A 24/7 worker runs each job reliably, with retries, timeouts and crash recovery. It can drive a real browser when a task needs one and chain steps into multi-step workflows. Everything can be watched from one dashboard.

### Core user journeys (v1 is done when all of these work end to end)

1. **Connect** an AI provider (OpenAI, Anthropic, Google Gemini, OpenRouter, or any OpenAI-compatible endpoint such as Ollama) and verify it.
2. **Write** a versioned prompt template with variables and try it in a playground.
3. **Schedule** that prompt, e.g. "every weekday at 09:00 in my timezone", and inspect each run's output, logs, tokens, cost and duration.
4. **Expose a webhook** that runs a prompt with the incoming payload and POSTs the result to another system.
5. **Automate a browser** (log in, navigate, extract data, take screenshots) on a schedule, optionally passing page content to AI.
6. **Build a visual workflow** (AI → condition → browser → HTTP → notify) and run it from any trigger.
7. **Leave it running for weeks.** Missed schedules are handled by policy, crashes are recovered, failures raise alerts, and every action is audited.

### Non-goals for v1

Billing and payments, multiple workspaces in the UI, native mobile apps, a plugin marketplace, and running arbitrary user-supplied code on the server.

### Product model

v1 ships as **one shared workspace**. Users sign in with a role in that workspace: `admin`, `editor` or `viewer`. The data model is **workspace-ready** (see §2.5), so multi-workspace support can be added later without a rewrite.

---

## 2. Technical architecture

### 2.1 Stack (locked — change only with user approval, record the change in `docs/DECISIONS.md`)

| Layer | Choice |
|---|---|
| Language / runtime | TypeScript (strict, ESM) on Node.js 24 LTS |
| Monorepo | pnpm 10 workspaces + Turborepo (task pipeline and local cache; telemetry disabled; no remote cache) |
| Frontend (`apps/web`) | React 19 + Vite SPA, TypeScript, Tailwind CSS v4, shadcn/ui (Radix-based) components, lucide-react icons, React Router, TanStack Query, react-hook-form + zod, Recharts, CodeMirror 6, React Flow `@xyflow/react` (Phase 10), MSW for mock mode |
| Backend (`apps/api`) | Node.js + TypeScript + **Express 5**, with zod validation middleware, `helmet`, `cors`, `cookie-parser`, `express-rate-limit` (MongoDB-backed store), `pino-http`, and OpenAPI generated from zod (`@asteasolutions/zod-to-openapi` + `swagger-ui-express`, development only) |
| Worker (`apps/worker`) | Standalone Node + TypeScript process: scheduler, job consumer, executors, alerting and retention jobs. Playwright (Chromium) for browser automation (Phase 9) |
| Database | **MongoDB Atlas — the primary and only application database.** Connection via env (`MONGODB_URI`, `MONGODB_DB_NAME`). No PostgreSQL, embedded-postgres or Drizzle |
| ODM | **Mongoose** (strict schemas, schema validation, declared indexes, timestamps) |
| Job queue | **Persistent MongoDB-backed queue** (`jobs` collection) behind a `JobQueue` interface in `packages/queue`. Atomic claiming, execution leases, retries, idempotency keys and crash recovery. **No Redis or Docker in development.** Redis + BullMQ can be added later as a second implementation of the same interface, with user approval and only if there is a real need |
| Test database | `mongodb-memory-server` running as a replica set: real `mongod` binaries cached inside the project. Used **only** by automated tests, never by the running application (see the open decision in PROGRESS.md) |
| Auth | Server-side sessions in MongoDB (opaque token stored hashed, TTL index), httpOnly cookies, argon2id (`@node-rs/argon2`), TOTP 2FA (Phase 11) |
| AI SDKs | `openai`, `@anthropic-ai/sdk`, `@google/genai`; OpenRouter and OpenAI-compatible endpoints through the `openai` SDK with a custom `baseURL` |
| Time / scheduling | Luxon (timezones) + `cron-parser` |
| Logging | pino (structured JSON) |
| Testing | Vitest, Testing Library, Playwright Test (E2E), `msw/node` (HTTP mocking), axe-core (accessibility), supertest (API) |
| Packaging (Phase 12) | Dockerfiles + docker-compose prepared for deployment; Docker is not needed before then |

Pin exact dependency versions, choosing the latest stable release at install time. Record major library choices as ADRs in `docs/DECISIONS.md`.

### 2.2 Repository layout

```
TriggerX/                     ← repository folder (keeps its original name; the product is Aivanta)
├─ CLAUDE.md                  ← this file
├─ README.md                  ← quick start (Phase 1, completed in Phase 12)
├─ turbo.json                 ← Turborepo task pipeline
├─ render.yaml                ← Render Blueprint: API (native Node) + worker (Docker); apps/web/vercel.json for Vercel
├─ docs/
│  ├─ PROJECT_ROADMAP.md      ← phase scope + acceptance criteria (source of truth)
│  ├─ PROGRESS.md             ← live status, evidence, blockers
│  ├─ DECISIONS.md            ← architecture decision records (Phase 1+)
│  ├─ RELIABILITY.md          ← delivery guarantees in detail (Phase 8)
│  ├─ SECURITY.md             ← threat model + controls (Phase 11)
│  ├─ reports/                ← soak / QA reports
│  └─ screenshots/            ← UI review screenshots per phase
├─ apps/
│  ├─ web/                    ← React SPA (no DB access, no secrets)
│  ├─ api/                    ← Express 5 REST + SSE + inbound webhooks
│  └─ worker/                 ← scheduler, job consumer, executors, alerts
├─ packages/
│  ├─ shared/                 ← zod contracts (API request/response), enums, pure utils
│  ├─ db/                     ← Mongoose connection manager, models, indexes, migrations, repositories
│  ├─ queue/                  ← JobQueue interface + MongoDB implementation + contract test suite
│  ├─ providers/              ← AI provider adapters + mock provider (Phase 4)
│  ├─ core/                   ← pure domain logic shared by api+worker: template engine,
│  │                            cron/schedule math, crypto, SSRF guard, validation
│  └─ config/                 ← shared tsconfig / eslint / prettier presets
├─ tests/e2e/                 ← Playwright end-to-end suites + local fixture website
├─ scripts/                   ← cross-platform Node scripts (db, supervise, soak, backup)
└─ .data/  .cache/  .pnpm-store/  .turbo/   ← runtime data and caches (gitignored)
```

### 2.3 Independence rules (frontend / backend / worker)

1. **No app imports another app.** `apps/*` may import only `packages/*`. An automated boundary check in `pnpm verify` fails on any violation.
2. **web ↔ api only over HTTP** (REST + Server-Sent Events) using contracts from `packages/shared`. The web app never touches the database or holds secrets.
3. **api ↔ worker only through MongoDB**: documents, the job queue (`packages/queue`) and change streams (with a polling fallback). They never call each other over HTTP and share no in-process state.
4. **Packages are libraries.** No side effects on import, no direct `process.env` reads (config is passed in), and no knowledge of which app uses them.
5. **Each app stands alone.** It has its own `package.json`, env schema (validated at startup), build, start and test commands, and can be started, tested and deployed alone. Local settings for all apps live in **one** root `.env` (template: root `.env.example`, approved 2026-12-01, ADR-031); each app reads only the keys its own schema defines, and the web app exposes only `VITE_*` values to the browser.
6. **The API never does background work.** All triggered, scheduled or long-running execution happens in the worker. The *only* exception is interactive, user-initiated provider calls with a hard timeout (≤ 60 s): "test connection" (Phase 4) and the prompt playground (Phase 5).
7. **The worker has no user-facing API.** It exposes only a local health/metrics endpoint.
8. **Queue access goes through `JobQueue`.** No code outside `packages/queue` reads or writes the `jobs` collection directly, so the backend can be swapped (e.g. BullMQ) without touching the apps.

### 2.4 Runtime data flow

```
 User's browser ──HTTPS──► apps/web (static SPA)
        │                        │ REST + SSE
        │                        ▼
 External systems ──webhook──► apps/api (Express 5) ── writes definitions, creates runs + enqueues jobs,
                                 │                       streams run events (SSE) from change streams
                                 ▼
                    MongoDB Atlas  ◄── definitions · runs · jobs (queue) · logs · audit
                                 ▲
                                 │ atomic claim + lease · heartbeats · change streams / polling
                          apps/worker
                            ├─ scheduler (single leader via lease lock) → creates runs + jobs
                            ├─ job consumer → executors: prompt · browser · workflow · http
                            ├─ recovery sweeper + run/job reconciler
                            └─ alert evaluator · retention cleanup
                                 │
                                 ▼
               AI providers · target websites · outbound webhooks · SMTP
```

**Runs vs jobs:** the `runs` collection is the domain record (what happened, visible in the UI). The `jobs` collection is the delivery mechanism (what still needs to be processed). A job is enqueued idempotently with `jobId = runId`, inside a transaction when one is available. A **reconciler** in the worker enqueues any `queued` run that has no live job, so drift between the two can never lose work. That stays true if the queue later moves to Redis.

### 2.5 Data model (MongoDB collections — evolve per phase)

| Area | Collections |
|---|---|
| Tenancy & identity | `workspaces`, `memberships` (userId + workspaceId + role), `users`, `sessions`, `apiTokens`, `auditEvents`, `settings` |
| Secrets | `providerConnections` (encrypted key), `secrets` (named encrypted values), `browserSessions` (encrypted storage state) |
| Definitions | `prompts` / `promptVersions`, `browserTasks` / `browserTaskVersions`, `workflows` / `workflowVersions`, `triggers` |
| Execution | `runs`, `runAttempts`, `runSteps`, `runLogs`, `artifacts`, `deliveries` (outbound webhooks), `jobs` (queue — owned by `packages/queue`) |
| Publishing automations (ADR-033) | `publishingAccounts` (encrypted Page token), `automations`, `socialPosts` (one per run) |
| Operations | `workers` (heartbeats), `locks` (leader election / leases), `schedulerState`, `alertRules`, `notificationChannels`, `notifications`, `migrations` |

**Workspace-ready conventions (mandatory):**
- Every workspace-owned document has a required, indexed `workspaceId`. `users` are global, and roles live in `memberships`, not on the user.
- `workspaceId` is the **first field** of every compound index and every uniqueness rule (e.g. prompt name is unique per workspace).
- All data access goes through repositories in `packages/db` that **require a workspace context**. A query without `workspaceId` on a workspace-owned collection throws. Tests prove that data from one workspace never appears in another.
- v1 creates exactly one default workspace at bootstrap; the UI does not expose switching yet.

**General conventions:**
- MongoDB `ObjectId` IDs, Mongoose `timestamps` (UTC), soft delete (`archivedAt`) for user definitions, immutable version documents.
- Money is stored as integer micro-USD (no floating point).
- Every query pattern is backed by a declared index. Hot paths (queue claim, scheduler due-scan, run lists) have integration tests asserting that `explain()` shows no `COLLSCAN`.
- Validation is layered: zod at every boundary, plus Mongoose schema validation (required, enums, ranges) with `runValidators` on updates.
- NoSQL injection defense: `strictQuery`, Mongoose `sanitizeFilter`, and zod-parsed input only, so user input can never inject `$` operators.
- Use TTL indexes for expiring data (sessions, logs past retention, expired locks).

### 2.6 Delivery guarantees (always describe reliability in these terms — never claim "exactly-once")

| Layer | Guarantee | Mechanism |
|---|---|---|
| **Run creation** (schedule slot, webhook with `Idempotency-Key`, chained event, manual request ID) | **Deduplicated** — at most one run per idempotency key | Unique indexes (e.g. `{workspaceId, triggerId, scheduledFor}`); a duplicate insert is treated as "already created" |
| **Job delivery & execution** | **At-least-once** — every enqueued job eventually ends as succeeded, failed or dead-lettered; it is never silently lost. A job **may run more than once** if a worker crashes, stalls or loses its lease | Persistent `jobs` collection, leases plus heartbeats, recovery sweeper, run/job reconciler, retry policy, dead-letter state |
| **Concurrent processing** | At most one **valid** lease holder per job at a time; a stale holder's late writes are rejected | Atomic `findOneAndUpdate` claim, plus a lease token (fencing) checked on every heartbeat and completion |
| **Workflow/browser step checkpoints** | Completed steps are not re-executed after recovery; the step **in progress** during a crash may run again | Step result persisted before the workflow advances |
| **External actions** (AI calls, outbound webhooks, HTTP nodes, emails, browser actions on websites) | **No exactly-once guarantee — at-least-once at best.** They may repeat after a crash, lease expiry, timeout or retry, and an AI call that timed out locally may still have completed (and been billed) at the provider | Stable `Idempotency-Key` header (per run + step) where the receiver supports it, every attempt recorded and visible, configurable retry policy, UI warnings on non-idempotent steps |

`docs/RELIABILITY.md` (Phase 8) documents these guarantees for users. UI copy and docs must match this table.

### 2.7 MongoDB connection management

- One shared Mongoose connection per process, created by the connection manager in `packages/db`. Never open a connection per request.
- Configurable pool size, `serverSelectionTimeoutMS`, socket timeouts, `retryWrites` / `retryReads`. Startup connects with bounded retry and backoff, then fails with a clear message.
- Connection events (connected, disconnected, reconnected, error) are logged; the URI is always **redacted** (credentials never appear in logs or errors).
- Readiness (`/ready`) reflects live connection state. Shutdown closes the connection only after in-flight work drains.
- `autoIndex` is off outside tests. Indexes are applied explicitly with `pnpm db:indexes`, and the deploy process runs it with migrations.
- **Environments:** development uses the Atlas database named in the root `.env`. Automated tests use the in-memory replica set only. Production uses a separate Atlas cluster or database that the user configures.

### 2.8 Local runtime

| Service | Address |
|---|---|
| web (Vite dev) | http://localhost:5173 |
| api | http://localhost:4000 |
| worker health/metrics | http://127.0.0.1:4100 |
| database | MongoDB Atlas via `MONGODB_URI` (development database, e.g. `triggerx_dev`) |

Local runtime data (artifacts, screenshots) lives under `.data/`; caches live under `.cache/` and `.turbo/`.

### 2.9 Keep everything inside the project folder

- `.npmrc` sets `store-dir=.pnpm-store`.
- Playwright browsers go to `PLAYWRIGHT_BROWSERS_PATH=.cache/ms-playwright`; MongoDB test binaries go to `MONGOMS_DOWNLOAD_DIR=.cache/mongodb-binaries`; the Turborepo cache lives in `.turbo/`.
- Set `TURBO_TELEMETRY_DISABLED=1`. Never configure a remote cache without approval.
- Never write to the user profile, `%APPDATA%`, `%LOCALAPPDATA%`, system folders or the registry. Never install global npm packages, Windows services or system software.

---

## 3. Development rules

### 3.1 Phase workflow

1. **Start of session:** read `CLAUDE.md` → `docs/PROGRESS.md` → the current phase in `docs/PROJECT_ROADMAP.md`.
2. **Phases are strictly sequential.** Work only on the current phase. Do not skip phases, combine phases, or pull later-phase features forward. Minimal interfaces or placeholders that a later phase will fill in are allowed only when the current phase needs them; note each one in PROGRESS.md.
3. **Starting a phase:** set its status to `In Progress` with the date in PROGRESS.md.
4. **Build loop:** implement → write tests → run → fix, until the phase gate passes.
5. **Phase gate (Definition of Done)** — all of the following must be true:
   - `pnpm verify` passes (boundary check plus Turborepo lint with zero warnings, typecheck, all tests, build).
   - The phase's E2E tests pass (from Phase 2 on).
   - **Every** acceptance criterion is verified, with evidence recorded in PROGRESS.md: the test name, command output summary, screenshot path or report path.
   - Regression: all tests from earlier phases still pass.
   - UI changes have been checked visually in a real browser at desktop (1280 px) and mobile (375 px) widths.
   - There is no TODO/FIXME, stub or commented-out code unless it is listed under "Known issues" for the phase.
   - `README.md`, `.env.example` files and the commands in §3.5 are current.
6. **Close the phase:** tick the criteria, record evidence, known issues and the completion date in PROGRESS.md, and add ADRs to DECISIONS.md where needed.
7. **Local checkpoint (approved by the user, 2026-11-28):** `git commit` with message `phase N: <name> complete`. Commit locally only; **never push** without approval.
8. **Report and continue:** give the user a short phase summary (what was built, test results, known issues), then **start the next phase immediately without waiting for approval**, unless a stop condition (§3.2) applies.

Never mark a criterion complete without verifying it. If a criterion cannot be met as written, stop (§3.2). Do not weaken the criterion quietly.

### 3.2 Stop conditions — pause and ask the user

- The next action falls under **Requires approval** (§5).
- An acceptance criterion still cannot be met after three genuine fix attempts, or meeting it would require changing the requirement.
- A decision would change the locked stack (§2.1), the independence rules (§2.3), the delivery guarantees (§2.6), the product scope or a core data-model concept.
- The environment needs something that can only be installed system-wide (e.g. Docker, a Windows service), or the Atlas development database is unreachable or unconfigured.
- Requirements conflict with each other or are ambiguous in a way that materially changes the outcome.

When stopping, add the blocker to PROGRESS.md → "Blockers & pending approvals". Then give the user the options, with a recommendation. Continue with unblocked work in the **same** phase while waiting if possible; never move to the next phase.

### 3.3 Code standards

- TypeScript `strict` plus `noUncheckedIndexedAccess`. No `any`; at an unavoidable boundary use `unknown` and narrow it.
- **Validate all external input with zod:** HTTP bodies, query strings and params, env vars, webhook payloads, provider responses, imported files. Mongoose schemas add a second layer of validation at the database.
- API contracts live in `packages/shared` and are imported by both web and api. Never duplicate a contract by hand.
- **Express 5:** async handlers rely on Express 5's native promise-rejection handling. A single error middleware produces the envelope `{ "error": { "code", "message", "details?", "requestId" } }`. Use typed error classes; never leak stack traces or internal messages outside development.
- **Logging:** pino JSON with `requestId` / `runId` / `jobId` / `workerId` correlation. Never log passwords, API keys, session tokens, cookies, secret values, decrypted credentials or the MongoDB URI; a redaction list is enforced in the logger config.
- **Configuration** comes only from each app's validated env schema. Keep the root `.env.example`, `deploy/env/*.env.example` and `render.yaml` in sync (tests check them). Never commit `.env` files or secrets.
- **Database:** models and indexes are declared in `packages/db`. Data changes that existing documents need go through versioned migration scripts (`migrations` collection). Never edit a migration that has already been applied. Use transactions only where multi-document atomicity is truly required; design for idempotency first.
- **Time:** store UTC. Use the user's timezone for display and schedules. Time-dependent logic takes an injectable clock.
- **Security by default:** every outbound HTTP or browser request from user configuration passes through the shared SSRF guard in `packages/core`. Encrypt secrets at rest with AES-256-GCM.
- Keep modules small and focused; split files longer than about 400 lines. Do not add speculative abstractions or dead code.
- **Dependencies:** prefer well-maintained, widely used packages and pin exact versions. Justify significant new runtime dependencies in DECISIONS.md.
- Prettier formatting. ESLint must report zero warnings.
- **Naming:** the product is **Aivanta** (formerly TriggerX); workspace packages are `@aivanta/*`, and new code, UI text and docs say Aivanta. Identifiers that existing installations, integrations or stored data depend on keep the TriggerX name: `TRIGGERX_*` environment variables, the `X-TriggerX-Signature` / `X-TriggerX-Timestamp` webhook headers, `triggerx_` Prometheus metrics, the `triggerx.prompts` / `triggerx.workflow` / `triggerx-backup/1` file formats, the `triggerx_dev` default database name, the `tx_session` cookie and `tx_pat_` token prefix, and browser storage keys. Never rename one without a migration path; the list and reasons are in `docs/REBRAND.md`.

### 3.4 Testing standards

- **Unit / integration:** Vitest. Integration tests run against `mongodb-memory-server` as a **replica set** (so transactions and change streams behave like Atlas), with an isolated database per test file. **Automated tests never touch the Atlas development or production databases.**
- **E2E:** Playwright Test, with web, api and worker started together against an in-memory replica set.
- **Concurrency and crash tests are mandatory** for the queue, scheduler and workflow engine: multiple workers in parallel, hard kills mid-job, lease expiry, and verification of the §2.6 guarantees.
- The `JobQueue` contract test suite must pass against every queue implementation.
- **No real external network calls in automated tests.** AI providers are mocked at the HTTP level (`msw/node`) or use the Mock provider. Browser automation tests target the local fixture website in `tests/e2e/fixtures/`. A network guard fails any test that tries to reach the internet (the local in-memory MongoDB is allowed).
- Every bug fix gets a regression test. A flaky test counts as a bug and must be fixed, never retried until it passes.
- **Coverage targets:** ≥ 80 % lines for `packages/*` and the worker engine/scheduler; ≥ 70 % for `apps/api`. The UI needs component tests for complex components plus E2E coverage of user journeys.

### 3.5 Canonical commands (created in Phase 1 — keep this list accurate)

| Command | Purpose |
|---|---|
| `pnpm install` | Install dependencies (project-local store) |
| `pnpm db:ping` | Verify connectivity to the configured MongoDB (URI redacted in output) and report whether the database user has only `readWrite` on the app database |
| `pnpm db:worker-block` / `db:worker-block -- --apply` / `-- --remove` | Show / add / remove the database rules that block the unrecognized worker (needs `collMod`; PROGRESS D9) |
| `pnpm db:indexes` | Create/sync declared indexes on the configured database |
| `pnpm db:migrate` / `db:migrate -- --apply` | Dry run of pending data migrations (writes nothing) / apply them, only after a backup and the owner's approval (ADR-043; the API never migrates on startup) |
| `pnpm dev` | Run web + api + worker together (Turborepo) |
| `pnpm dev:web` / `dev:api` / `dev:worker` | Run one app alone |
| `pnpm verify` | **Phase gate:** boundary check + secret scan + formatting + lint + typecheck + tests + build (with bundle budget) + E2E (via Turborepo) |
| `pnpm screenshots` | Regenerate UI review screenshots (`docs/screenshots/`) |
| `pnpm test` / `pnpm test:e2e` | Unit+integration tests / end-to-end tests |
| `pnpm coverage` | Line coverage per package; fails below the §3.4 targets (run at every phase gate) |
| `pnpm worker:supervise` | Run the worker under the crash-restarting, memory-recycling supervisor (no OS service) |
| `pnpm browsers:install` | Download Playwright Chromium into `.cache/ms-playwright` (project-local) |
| `pnpm browser:capture-session` | Local headed "capture login" that saves an encrypted browser session profile (Phase 9) |
| `pnpm opencode:start` / `stop` / `status` / `logs` / `build` | The OpenCode runtime for agent tasks: native on Windows by default, optional Docker (`OPENCODE_RUNTIME`; local only — ADR-039, ADR-040) |
| `pnpm soak` | Soak test (API + 3 workers, Mock provider, injected kills; `SOAK_MINUTES`, default 60) → `docs/reports/` |
| `pnpm soak:final` / `pnpm perf` | Release soak on the production builds (4 h default) / performance budgets → `docs/reports/` (Phase 12) |
| `pnpm start:api` / `start:worker` / `start:web` | Run the production builds (Phase 12) |
| `pnpm admin:bootstrap` / `openapi:export` | First admin from the command line / regenerate `docs/api/openapi.json` (Phase 12) |
| `pnpm test:e2e:cross-browser` | UI E2E suite on Chromium, Firefox and WebKit (Phase 12) |
| `pnpm setup:node` | Windows: fetch the pinned project-local Node 24.22.3 (auto-used when system Node < 24.22 — ADR-013) |
| `pnpm secrets:generate-key` / `secrets:rotate` | Create a master key / re-encrypt stored secrets under the current key (ADR-018) |
| `pnpm secrets:scan` | Repository secret scan (credential shapes, committed `.env` files); part of `pnpm verify` (ADR-027) |
| `pnpm db:backup [folder]` / `db:restore <folder>` | EJSON backup of every collection + indexes + artifacts / restore into an empty database with checksum verification (ADR-027) |
| `pnpm providers:live-smoke` | Opt-in real-provider check; needs an explicit flag and user keys — **never run without user approval** |
| `pnpm lint` / `typecheck` / `build` / `format` | Individual checks |

Root scripts must work in both PowerShell and Git Bash. Use Node scripts in `scripts/` instead of shell-specific syntax.

### 3.6 File and data safety

- Work only inside `D:\Projects\TriggerX`.
- **Never overwrite or delete a file you did not create**, or a file the user has modified, without asking. Read a file before overwriting it.
- **Never drop, clear or bulk-delete collections or databases on Atlas** (dev or prod) without asking. Creating collections and indexes and running migrations on the **development** database is routine. Tests use in-memory databases only.
- Never read from or write to a **production** database without approval.
- No destructive git operations (`reset --hard`, `clean -fdx`, force anything, history rewrites) without approval.

### 3.7 Windows environment notes

- The primary shell is PowerShell 5.1; Git Bash is also available. `&&` does not work in PowerShell 5.1.
- `.gitattributes` uses `* text=auto eol=lf`. Build paths with `path.join`/`path.resolve`; never hardcode separators.
- Signals: handle `SIGINT` and `SIGTERM`, but on Windows `SIGTERM` is not reliably delivered. The supervisor stops the worker gracefully through an IPC `shutdown` message.
- Ports may already be in use; fail with a clear message that names the port and the env var that overrides it.

---

## 4. Phase requirements (summary)

Full scope, out-of-scope lists and numbered acceptance criteria are in **`docs/PROJECT_ROADMAP.md`**.

| # | Phase | Goal | Key deliverables |
|---|---|---|---|
| 1 | Project Foundation | A working, verifiable monorepo skeleton | pnpm + Turborepo workspace, TS/ESLint/Prettier, boundary check, MongoDB Atlas connection manager + Mongoose + index/migration tooling, in-memory replica set for tests, env validation, booting web/api/worker with health checks, `pnpm verify`, ADR log |
| 2 | Dashboard UI | The complete UI shell and design system, running on mock data | Tailwind + shadcn/ui design system, dark/light themes, app shell + routing, every page built against MSW mocks, typed API client, a11y + responsive checks |
| 3 | Backend & Authentication | Secure multi-user API foundation | Express 5 layered API, OpenAPI, workspace + membership model with enforced scoping, argon2id, sessions, CSRF, brute-force protection, RBAC (admin/editor/viewer), user management, UI wired to the live API |
| 4 | AI Provider Connections | Reliable, secure access to AI models | Provider adapter package (OpenAI, Anthropic, Gemini, OpenRouter, OpenAI-compatible, Mock), normalized errors/usage, encrypted credentials, test connection, model listing, cost estimates, Providers UI |
| 5 | Prompt Management | Versioned, testable prompt templates | Safe template engine, typed variables, model settings, immutable versions + diff/restore, render preview, playground, JSON output validation, import/export, editor UI |
| 6 | Trigger Management | Define *when* and *what* runs | Manual/schedule/webhook/event triggers, targets, input mapping, cron preview, webhook endpoint + HMAC, chain cycle detection, policies, deduplicated run creation, trigger wizard UI |
| 7 | Scheduling Engine | Timezone-correct firing with no duplicate runs per slot | Lease-based leader election, idempotent run creation + compare-and-set advance, unique slot index, DST handling, misfire policies, jitter, pause/resume, accuracy ≤ 2 s, upcoming-fires UI |
| 8 | 24/7 Execution Engine | Runs execute reliably, forever (at-least-once) | Modular `JobQueue` + MongoDB implementation, atomic claim + fenced leases, run state machine, prompt executor, retries, timeouts/cancel, concurrency + rate limits, crash recovery + reconciler, supervisor, outbound webhooks, change-stream SSE, retention, RELIABILITY.md, concurrency/crash/soak tests |
| 9 | Browser Automation | Scheduled, reliable browser tasks | Project-local Playwright, step-based task model, AI extraction step, isolated contexts + pooling, artifacts, encrypted session profiles, secrets, SSRF/domain guard, task editor UI |
| 10 | Workflow Automation | Visual multi-step automations | Workflow graph model + versions, node types, checkpointed crash-resumable engine, React Flow builder, live run overlay, templates |
| 11 | Monitoring & Security | Observable and hardened | Metrics dashboard, Prometheus metrics, alert rules + channels, audit log UI, API tokens, session management + TOTP, SSRF/CSP/rate-limit/NoSQL-injection hardening, secret redaction, authz matrix, backup/restore, SECURITY.md |
| 12 | Deployment & Final QA | Release-ready v1.0.0 | Production builds, Dockerfiles + compose (Atlas as DB), non-container guide, CI definition, full docs, cross-browser E2E, 4-hour soak, performance/a11y/security audits, QA report. **Actual deployment only after user approval** |

---

## 5. Approval boundaries

### Allowed without asking (routine work)

- Creating and editing project files inside `D:\Projects\TriggerX`.
- Installing npm dependencies into the project with pnpm (project-local store); downloading Playwright browsers and MongoDB test binaries into project folders.
- Starting, stopping and restarting local dev servers, in-memory test databases and worker processes on localhost.
- **On the Atlas development database the user configured:** connecting, creating collections and indexes, running migrations, and reading/writing application data through the app.
- Running tests, linters, builds, soak tests (Mock provider, in-memory replica set) and local browser automation against the local fixture site.
- Local git operations: `init`, `add`, `commit` (**local commit after each completed phase is approved**), local branches, local tags.
- Moving to the next phase once the current phase gate passes.

### Requires explicit user approval (stop and ask first)

- **Any deployment** to any server, cloud, hosting or container registry.
- **Purchasing anything**: subscriptions, domains, cloud resources, Atlas tier upgrades, paid API tiers.
- **Real external account operations**: creating or changing accounts, Atlas projects, clusters, database users or network access rules; making real calls to AI providers with the user's keys (costs money). The live provider smoke test runs only on explicit request.
- Dropping or bulk-deleting Atlas collections or databases, or touching a **production** database.
- Running load or soak tests against Atlas.
- Sending real emails, messages or webhooks to external (non-localhost) destinations.
- Running browser automation against real third-party websites.
- Pushing to GitHub or any git remote, or creating remote repositories, PRs or issues.
- Installing system-wide software or services (Docker, MongoDB server, Redis, Windows services, global npm packages, PM2 startup) or changing system settings.
- Adding Redis/BullMQ or any other new infrastructure dependency.
- Exposing local ports publicly (tunnels, firewall changes).
- Deleting or overwriting user-created files or data.
- Changing the locked stack, independence rules, delivery guarantees, phase order or acceptance criteria.

### Never

- Work outside `D:\Projects\TriggerX`.
- Commit secrets, API keys, MongoDB URIs with credentials, or `.env` files.
- Disable security controls or tests to get a phase through its gate.
- Report a criterion, test or phase as passing when it has not been verified, or describe any part of the system as "exactly-once".

---

## 6. Documentation to maintain

| File | Updated when |
|---|---|
| `docs/PROGRESS.md` | At the start and end of every phase, when a criterion is verified, and when a blocker appears |
| `docs/DECISIONS.md` | Whenever a significant technical decision is made (ADR format: context, decision, consequences) |
| `README.md` | Whenever setup or commands change |
| `.env.example`, `deploy/env/*.env.example` | Whenever an env var is added or changed |
| `docs/RELIABILITY.md` | Phase 8 onward, whenever delivery behavior changes |
| `docs/SECURITY.md` | Phase 11 onward |
| `docs/VERCEL_RENDER_DEPLOYMENT.md` | Whenever `render.yaml`, `apps/web/vercel.json` or the hosted deployment settings change |
| `docs/REBRAND.md` | Whenever an identifier that keeps the TriggerX name is added, migrated or retired |
| `docs/reports/*` | Soak tests (Phases 8 and 12) and the final QA report (Phase 12) |
