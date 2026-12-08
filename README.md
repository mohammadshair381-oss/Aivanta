# Aivanta

**Your AI. Your workflows. Your schedule. Automatically.**

Aivanta is an independent AI automation and orchestration platform that connects AI providers, manages prompts, schedules triggers, executes browser tasks, and automates complex workflows around the clock. It is self-hosted: a 24/7 worker runs every job with retries, timeouts and crash recovery, and one dashboard shows what ran, what it cost and what failed.

> Status: v1.0.0, release-ready for self-hosting. Aivanta was previously named **TriggerX**; a few internal identifiers keep that name for compatibility (environment variables such as `TRIGGERX_MASTER_KEY`, webhook signature headers, metric names, export formats) — see [docs/REBRAND.md](docs/REBRAND.md). Using it: [docs/USER_GUIDE.md](docs/USER_GUIDE.md). Deploying it: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Running it: [docs/OPERATIONS.md](docs/OPERATIONS.md). Build history: [docs/PROGRESS.md](docs/PROGRESS.md).

## Architecture at a glance

| Part | Tech | Path |
|---|---|---|
| Web dashboard | React 19 + Vite + TypeScript | `apps/web` |
| API | Node.js + TypeScript + Express 5 | `apps/api` |
| Worker (24/7 execution) | Node.js + TypeScript | `apps/worker` |
| Database | MongoDB Atlas via Mongoose | `packages/db` |
| Contracts / shared logic | zod schemas, pure utilities | `packages/shared`, `packages/core` |
| Job queue | MongoDB-backed, behind a `JobQueue` interface | `packages/queue` |

The three apps are independent: web talks to the API over HTTP only, and the API and worker communicate only through MongoDB. See [CLAUDE.md](CLAUDE.md) for the full architecture and rules.

## Quick start

### Prerequisites

- **Node.js 24** (see `.nvmrc`). On Windows, if your Node is older than 24.22 the project scripts automatically use a checksum-verified Node 24.22.3 kept in `.cache/node` (older 24.x builds crash under test load — see `docs/DECISIONS.md` ADR-012/013). You can pre-fetch it with `pnpm setup:node`.
- **pnpm 10** (`packageManager` is pinned in `package.json`)
- A **MongoDB Atlas** database for development (the free tier is fine). Create a database user with `readWrite` on your dev database and allow your IP address in Atlas → Network Access.

No Docker, Redis or local MongoDB server is required. All package-manager caches, test database binaries and browser downloads stay inside the project folder (`.pnpm-store/`, `.cache/`).

### 1. Install

```bash
pnpm install
```

### 2. Configure

One file configures everything locally: copy the root `.env.example` to `.env` (in the repository root) and set `MONGODB_URI` to your Atlas development database. The API, the worker and the database commands all read it; each app still validates only its own settings. The web app reads only its public `VITE_*` values from it.

```bash
cp .env.example .env        # PowerShell: Copy-Item .env.example .env
```

Then generate a master key for encrypting provider API keys and put it in `.env` as `TRIGGERX_MASTER_KEY` (required in production; without it the API refuses to store keys). Keep a copy somewhere safe: stored keys cannot be recovered without it.

```bash
pnpm secrets:generate-key
```

### 3. Prepare the database

```bash
pnpm db:ping      # checks connectivity (reads .env)
pnpm db:migrate   # applies data migrations
pnpm db:indexes   # creates declared indexes
```

If `db:ping` fails with `querySrv ECONNREFUSED _mongodb._tcp...` although `nslookup -type=SRV _mongodb._tcp.<your cluster host>` works, Node.js cannot reach your network's DNS server for the Atlas SRV lookup. Set `MONGODB_DNS_SERVERS` in `.env` to DNS servers that work for you (for example `8.8.8.8,1.1.1.1`); only the `mongodb+srv://` lookup uses them.

### 4. Run

```bash
pnpm dev          # web + api + worker
```

- Dashboard: http://localhost:5173 — on first run open **/register**: the first account becomes the workspace admin; registration then closes (admins add members under Settings → Users, or reopen sign-up there)
- API health: http://localhost:4000/health
- API reference (development only): http://localhost:4000/docs
- Worker health (local only): http://127.0.0.1:4100/health

The API never migrates a real database on startup or restart (ADR-043). `pnpm db:migrate` shows what pending migrations would change (a dry run that writes nothing); after reviewing it and taking a backup (`pnpm db:backup`), apply with `pnpm db:migrate -- --apply`, then `pnpm db:indexes`. `DB_AUTO_MIGRATE=true` works only for local test databases (the E2E and soak harnesses).

Webhook triggers receive requests at `<PUBLIC_API_URL>/hooks/<token>`. Set `PUBLIC_API_URL` in `.env` to the address other systems use to reach the API (default `http://localhost:4000`). Related limits: `WEBHOOK_MAX_BODY_KB` (default 256), `WEBHOOK_RATE_LIMIT_PER_MINUTE` per webhook URL (default 60) and `SCHEDULE_MIN_INTERVAL_SECONDS` (default 30).

Schedules fire from the worker: one worker at a time is the scheduler leader (others stand by and take over within about 11 seconds). Its settings are in `.env` (`SCHEDULER_*`: tick, lease length, misfire grace period, transactions). **Triggers → Upcoming runs** lists the next 7 days and warns when no worker is running the scheduler. Daylight-saving rules and misfire handling are described in ADR-023 (`docs/DECISIONS.md`).

Runs execute on the worker: each worker claims up to `WORKER_CONCURRENCY` jobs from the MongoDB job queue, retries failures by the trigger's policy and recovers runs from workers that stopped. The worker reads the same `TRIGGERX_MASTER_KEY` from `.env`, so it can use stored provider keys. Run as many workers as you like; for a single long-running worker, `pnpm worker:supervise` restarts it after a crash and recycles it when memory grows. What Aivanta guarantees (and what it does not) is described in [docs/RELIABILITY.md](docs/RELIABILITY.md).

Browser tasks (**Browser Tasks** in the dashboard) run headless Chromium on the worker. Install it once with `pnpm browsers:install` (it goes into `.cache/ms-playwright` inside the project; nothing is installed system-wide). Each task gets an isolated browser context; requests are limited to the task's allowed sites and pass the SSRF guard, so private and local addresses are refused unless an admin lists the host under **Settings → Network** (cloud-metadata and link-local addresses are always refused, including through redirects). Steps can use stored secrets as `{{ secrets.NAME }}` (**Settings → Secrets**; values are encrypted and masked in run records) and a saved sign-in (**Settings → Browser sessions**): import a Playwright storage-state JSON there, or sign in by hand in a local window with `pnpm browser:capture-session -- --name "Shop admin" --url https://example.com/login`. Screenshots and HTML snapshots are kept in `ARTIFACTS_DIR` (default `.data/artifacts`, the same folder for API and worker) or, with `ARTIFACTS_STORE=s3`, in a private S3-compatible bucket shared by API and worker; either way they are only served to signed-in members, and retention removes them with the run payloads.

### Agent tasks (OpenCode, local only)

**Agent tasks** in the dashboard (admins) hand a plain-language instruction to [OpenCode](https://opencode.ai), an AI agent that does the work with its own file tools in one workspace folder. Each task is a run: queued → running → **Completed** (succeeded), failed, timed out or cancelled. Every tool the agent uses appears in the run's log while it works.

A task only completes when Aivanta has checked the result itself. Name a file under **Check the result** and the worker reads it from the workspace folder after OpenCode finishes; the task fails if the file is missing or the text differs. If that file already exists before the task starts, the task fails rather than overwrite it. Without a file to check, the agent must at least have used its tools. Each task makes paid calls to the model provider.

**Native Windows runtime (default, no Docker).** `pnpm opencode:start` starts the installed OpenCode (2.4.x) on `127.0.0.1` only, protected by its server password, working in `OPENCODE_WORKSPACE_DIR`.
- It gets a clean environment: its password, one model key and its config (the model, plus rules that allow only file tools: no shell commands, no web, nothing outside the workspace). It never gets the database URI or the master key.
- Its home, settings, data and log live in `.data/opencode` in this project, so it does not use your own OpenCode settings or write to your user profile.
- **This is not a security boundary.** OpenCode runs as your Windows user, and the workspace and the rules are enforced by OpenCode itself, not by Windows. Use a workspace folder with nothing valuable in it, and only give tasks you would let a person do with your account. See docs/SECURITY.md.

Setup (once):

1. Install OpenCode 2.4.x, if it isn't already: `npm install -g @opencode/cli@2.4.2`.
2. Create the workspace folder, e.g. `D:\Aivanta-OpenCode-Test`. It must be outside this project folder.
3. Add to the root `.env`, with no quotes and no comments on the lines:
   ```
   OPENCODE_RUNTIME=native
   OPENCODE_URL=http://127.0.0.1:4096
   OPENCODE_SERVER_PASSWORD=<at least 16 random characters>
   OPENCODE_WORKSPACE_DIR=D:\Aivanta-OpenCode-Test
   OPENCODE_MODEL=google/gemini-3.5-flash-lite
   ```
   Supported providers are `google`, `openai`, `anthropic` and `openrouter`. **The model key:** OpenCode reuses the key of your Aivanta connection for that provider (Providers page; for `google/…` models, your Gemini connection). If you have several connections of that type, name one with `OPENCODE_PROVIDER_CONNECTION=<name>`. To give OpenCode a separate key instead, add `OPENCODE_MODEL_API_KEY=<key>`. The worker pins every task to `OPENCODE_MODEL`, and the run's log shows the model that answered.
4. Start OpenCode with `pnpm opencode:start`. Manage it with `pnpm opencode:status` (process, password check, listening address), `pnpm opencode:logs` (secrets masked) and `pnpm opencode:stop`. After changing the `OPENCODE_*` settings, stop and start it again.
5. Run `pnpm dev`, or restart the worker, so it picks up the `OPENCODE_*` settings.

**Docker runtime (optional).** Set `OPENCODE_RUNTIME=docker` to run OpenCode in its own container instead.
- It needs Docker Desktop.
- The container is non-root and read-only, with all capabilities dropped, CPU, memory and process limits, a loopback-only port, and only the workspace mounted at `/workspace`.
- `pnpm opencode:build` builds the image (`deploy/opencode/Dockerfile`); the other commands are the same as for the native runtime.

Acceptance test: open **Agent tasks**, enter the instruction *"Create a folder named Aivanta-Test inside /workspace. Inside it, create a file named hello.txt containing exactly: Hello from OpenCode! Read the file back and verify its contents."*, set **File in the workspace** to `Aivanta-Test/hello.txt` and **Exact text** to `Hello from OpenCode!`, then **Run task**. The run page shows:
- "Task accepted"
- "OpenCode execution started" with the model
- the tools OpenCode used, and "Model used: …"
- "Verified by Aivanta: …"
- the status **Completed**

`D:\Aivanta-OpenCode-Test\Aivanta-Test\hello.txt` then contains `Hello from OpenCode!`. To run the test again, move or delete that folder first; existing files are never overwritten. Without a usable model the task fails with OpenCode's own reason, e.g. `provider.no-route: No model is available …`.

Workflows (**Workflows** in the dashboard) chain steps on a canvas: prompts, browser tasks, HTTP requests, conditions and switches, loops over lists, parallel paths and joins, delays, variables and notifications (webhook, or email through the SMTP server an admin sets under **Settings → Email**). Start blank, from one of the starter templates, or import an exported JSON file. A test run takes sample input, and the run page draws the workflow with each step's status, input and output. Steps are saved as they finish, so a run that a stopped worker leaves behind continues on another worker from the last finished step (see [docs/RELIABILITY.md](docs/RELIABILITY.md)); long delays wait without keeping a worker busy. Triggers can run workflows like prompts and browser tasks.

Run one app alone with `pnpm dev:web`, `pnpm dev:api` or `pnpm dev:worker`.

To explore the dashboard without a database or API, run the web app in mock mode — it serves realistic sample data from an in-browser mock of the REST API:

```bash
# PowerShell: $env:VITE_API_MODE="mock"; pnpm dev:web     Git Bash: VITE_API_MODE=mock pnpm dev:web
```

## Production

Deployments run the production builds, not `pnpm dev`. In short (details, Atlas setup, TLS and Windows services in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)):

```bash
pnpm install --frozen-lockfile && pnpm build      # web (set VITE_API_URL) + api + worker; the build checks each server bundle starts
pnpm db:migrate && pnpm db:indexes                # idempotent: run on every deploy
pnpm admin:bootstrap < admin-password.txt         # first admin (BOOTSTRAP_ADMIN_EMAIL / _NAME); no-op once users exist
pnpm start:api; pnpm worker:supervise; pnpm start:web
```

With Docker: `docker-compose.yml` and `deploy/docker/` (API, worker with Chromium, nginx web), connecting to MongoDB Atlas through `deploy/env/*.env`. A PM2 process file is in `deploy/pm2/`.

On managed platforms: the dashboard on Vercel (`apps/web/vercel.json`), the API and worker on Render (`render.yaml`), MongoDB Atlas, and screenshots in a private S3-compatible bucket (`ARTIFACTS_STORE=s3`). Step by step in [docs/VERCEL_RENDER_DEPLOYMENT.md](docs/VERCEL_RENDER_DEPLOYMENT.md); both Render services share one environment group, filled from `deploy/env/render-api.env` (template `deploy/env/render-api.env.example`). Vercel gets only `VITE_API_URL` and `VITE_API_MODE`.

## Commands

| Command | Purpose |
|---|---|
| `pnpm dev` / `dev:web` / `dev:api` / `dev:worker` | Run the apps in watch mode |
| `pnpm build` | Production builds; the API and worker bundles are smoke-checked after building |
| `pnpm start:api` / `start:worker` / `start:web` | Run the production builds (the web app through the dependency-free `apps/web/serve.mjs`) |
| `pnpm admin:bootstrap` | Create the workspace and first admin from the command line (password on stdin); does nothing once users exist |
| `pnpm verify` | Full quality gate: boundary check, secret scan, formatting, lint, typecheck, tests, build (incl. bundle budget), E2E |
| `pnpm test` | Unit + integration tests (uses an in-memory MongoDB replica set, never Atlas) |
| `pnpm coverage` | Line coverage per package, checked against the targets (≥ 80 % packages and the worker's engine and scheduler, ≥ 70 % API) |
| `pnpm test:e2e` | Playwright end-to-end tests of the dashboard (production build in mock mode; Chromium is downloaded into `.cache/ms-playwright`) |
| `pnpm test:e2e:cross-browser` | The UI suite on Chromium, Firefox and WebKit (browsers downloaded into `.cache/ms-playwright`) |
| `pnpm screenshots` | Regenerate the UI review screenshots in `docs/screenshots/` |
| `pnpm worker:supervise` | Run the worker under a supervisor: restart after crashes (with backoff), recycle above `SUPERVISOR_MAX_RSS_MB` (default 512). Installs no OS service |
| `pnpm browsers:install` | Download Chromium for browser tasks into `.cache/ms-playwright` (project-local) |
| `pnpm opencode:start` / `opencode:stop` / `opencode:status` / `opencode:logs` / `opencode:build` | The OpenCode runtime for agent tasks: native on Windows by default, or Docker with `OPENCODE_RUNTIME=docker` (see Agent tasks) |
| `pnpm browser:capture-session -- --name <name> --url <login page>` | Sign in by hand in a local browser window and save the session (encrypted) for browser tasks |
| `pnpm soak` | Soak test: API + 3 workers on an in-memory database with the Mock provider and injected worker kills for `SOAK_MINUTES` (default 60); writes `docs/reports/phase-8-soak.md` |
| `pnpm soak:final` | The release soak: production builds, every trigger type plus browser and workflow runs, worker kills, 4 hours by default; writes `docs/reports/final-soak.md` (run `pnpm build` first) |
| `pnpm perf` | Performance check on the production builds (50 virtual users, dashboard LCP, bundle size); writes `docs/reports/performance.md` |
| `pnpm openapi:export` | Regenerate the API reference `docs/api/openapi.json` from the route registry (a test fails when it is stale) |
| `pnpm setup:node` | Windows only: download the pinned project-local Node runtime (used automatically when needed) |
| `pnpm lint` / `typecheck` / `build` / `format` | Individual checks |
| `pnpm check:boundaries` | Verify apps never import each other |
| `pnpm db:ping` / `db:migrate` / `db:indexes` | Database maintenance against the configured database |
| `pnpm db:backup [folder]` | Export every collection (Extended JSON, with indexes and checksums) and the artifacts folder into `.data/backups/` or the given folder. Read-only on the database |
| `pnpm db:worker-block` | Show (or with `-- --apply` / `-- --remove`, add or remove) the rules that block an unrecognized worker; see docs/SECURITY.md |
| `pnpm db:restore <folder>` | Restore a backup into an **empty** database (it never overwrites or drops data) and verify every checksum |
| `pnpm secrets:scan` | Scan the repository for credentials and committed `.env` files (also part of `pnpm verify`) |
| `pnpm secrets:generate-key` | Print a new master key for `TRIGGERX_MASTER_KEY` |
| `pnpm secrets:rotate` | Re-encrypt every stored secret with the current key (old keys go in `TRIGGERX_MASTER_KEY_PREVIOUS` until it reports all secrets are current) |
| `pnpm providers:live-smoke -- --i-understand-this-calls-real-providers` | **Opt-in, costs money:** calls real providers with keys you set in `SMOKE_*` variables. Never part of automated tests |

The first `pnpm test` run downloads the MongoDB 8.0 test binary (~770 MB) into `.cache/mongodb-binaries`; later runs reuse it.

## Documentation

- [CLAUDE.md](CLAUDE.md) — vision, architecture, development rules, delivery guarantees, approval boundaries
- [docs/PROJECT_ROADMAP.md](docs/PROJECT_ROADMAP.md) — 12 phases with acceptance criteria
- [docs/PROGRESS.md](docs/PROGRESS.md) — live status and verification evidence
- [docs/DECISIONS.md](docs/DECISIONS.md) — architecture decision records
- [docs/REBRAND.md](docs/REBRAND.md) — the TriggerX → Aivanta rename: identifiers kept for compatibility and upgrade notes
- [docs/SECURITY.md](docs/SECURITY.md) — threat model, controls, API tokens, secure configuration, backup and restore
- [docs/USER_GUIDE.md](docs/USER_GUIDE.md), [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md), [docs/OPERATIONS.md](docs/OPERATIONS.md) — using, deploying and running Aivanta
- [docs/AUTOMATION_GUIDE.md](docs/AUTOMATION_GUIDE.md) — how to automate a task: where to put what (files vs dashboard), how, and why, with worked examples
- [docs/VERCEL_RENDER_DEPLOYMENT.md](docs/VERCEL_RENDER_DEPLOYMENT.md) — hosted setup: Vercel (dashboard), Render (API and worker), MongoDB Atlas, S3-compatible artifact storage
- [docs/api/openapi.json](docs/api/openapi.json) — the REST API reference
- [docs/reports/](docs/reports/) — soak, performance and QA reports
