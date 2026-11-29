# Architecture Decision Records

Format: context → decision → consequences. Newest last. Changing an accepted decision needs user approval (CLAUDE.md §2.1, §3.2).

---

## ADR-001 — Monorepo with pnpm workspaces + Turborepo, everything kept inside the project

**Status:** Accepted (2026-11-28, user-approved stack)

**Context.** Three independent apps (web, api, worker) share contracts and domain logic. The user requires that all work stays inside `D:\Projects\TriggerX`.

**Decision.** pnpm 10 workspaces (`apps/*`, `packages/*`) with Turborepo 2 for task orchestration and local caching. `.npmrc` keeps the pnpm store, cache and state in `.pnpm-store/` and `.cache/`. Turborepo runs through `scripts/turbo.mjs`, which disables telemetry and update checks and points `MONGOMS_DOWNLOAD_DIR` / `PLAYWRIGHT_BROWSERS_PATH` into `.cache/`. No remote cache. The `dev` task passes app variables through (Turborepo's strict env mode otherwise filters them).

**Consequences.** Fresh setup needs only Node 24 + pnpm. Caches are large (MongoDB test binary ~770 MB, Chromium) but stay in gitignored folders.

## ADR-002 — TypeScript 6.0, source-exported internal packages, tsup-bundled apps

**Status:** Accepted (2026-11-28)

**Context.** TypeScript 7 (native compiler) is the newest release, but `typescript-eslint` 8.74 supports TypeScript `>=4.8.4 <6.1.0`.

**Decision.** Pin TypeScript 6.0.3. Workspace packages export their TypeScript source directly (`"exports": "./src/index.ts"`), so there is no package build step; Vite, Vitest and tsx consume the source. The api and worker are bundled with tsup (esbuild) for production, inlining `@triggerx/*` packages and keeping third-party dependencies external. Module resolution is `Bundler`; `strict` + `noUncheckedIndexedAccess` + `verbatimModuleSyntax`.

**Consequences.** Fast iteration, one source of truth per package. Revisit TypeScript 7 once typescript-eslint supports it.

## ADR-003 — Express 5 for the API

**Status:** Accepted (2026-11-28, user decision; replaces the earlier Fastify proposal)

**Decision.** Express 5 with `pino-http` (request IDs via `genReqId`, echoed as `X-Request-Id`), `cors` restricted to configured origins, `express.json` with a 1 MB limit, and one error middleware producing the envelope `{ error: { code, message, details?, requestId } }`. Express 5's native async error propagation is relied on; internal details are exposed only in development. `createApp()` is pure (dependencies injected) so tests use supertest without a network listener.

## ADR-004 — MongoDB Atlas as the only application database, via an isolated Mongoose instance

**Status:** Accepted (2026-11-28, user decision; PostgreSQL/Drizzle removed)

**Decision.** `packages/db` creates a dedicated `new mongoose.Mongoose()` per process (no global-singleton side effects) with `strictQuery`, `sanitizeFilter` (NoSQL operator-injection defense), `runValidators`, `autoCreate: false`, `bufferCommands: false` (fail fast instead of hanging) and `autoIndex` off outside tests. One connection per process with configurable pool/timeouts, `retryWrites`/`retryReads`, bounded startup retry with exponential backoff, logged connection events, and credentials redacted from every log line and error. Config is passed in; packages never read `process.env` (the `db:*` CLI entry points are the only exception).

**Consequences.** The live Atlas checks wait for the user's dev `MONGODB_URI` (decision D2, deferred). Everything else is verified against a real MongoDB 8.0 replica set (ADR-005).

## ADR-005 — Automated tests use mongodb-memory-server as a replica set (MongoDB 8.0.34)

**Status:** Accepted (2026-11-28, user decision D1)

**Decision.** `mongodb-memory-server-core` (no install script) starts a single-node **replica set**, so transactions and change streams behave like Atlas. The version is pinned to 8.0.34 to match Atlas's 8.0 line. Binaries live in `.cache/mongodb-binaries`, data files in `.cache/mongodb-data` (stale folders from killed runs are swept automatically). Each package's Vitest global setup starts one replica set; each test file uses its own uniquely named database. Tests never touch Atlas.

## ADR-006 — Modular MongoDB-backed job queue

**Status:** Accepted (2026-11-28, user decision); implemented in Phase 8

**Decision.** `packages/queue` owns the `jobs` collection behind a backend-agnostic `JobQueue` interface (enqueue with idempotency key, atomic claim, lease extension, complete/fail/retry, cancel, recover). `runs` is the domain record and `jobs` the delivery mechanism; jobs are enqueued idempotently with `jobId = runId`, and a reconciler re-enqueues queued runs with no live job. No other package may touch `jobs` — enforced by the boundary checker (ADR-009). Redis + BullMQ can be added later as another implementation, only with approval and a demonstrated need.

## ADR-007 — Delivery guarantees: deduplicated run creation, at-least-once execution

**Status:** Accepted (2026-11-28, user decision)

**Decision.** Never claim "exactly-once". Run creation is deduplicated by unique indexes on idempotency keys; job execution is at-least-once with fenced leases; external actions (AI calls, webhooks, HTTP, email, browser) have no exactly-once guarantee and are mitigated with idempotency keys and recorded attempts. Full table in CLAUDE.md §2.6; user-facing documentation arrives in Phase 8 (`docs/RELIABILITY.md`).

## ADR-008 — Workspace-ready data model

**Status:** Accepted (2026-11-28, user decision)

**Decision.** v1 ships one shared workspace, but every workspace-owned document carries an indexed `workspaceId` that leads every compound/unique index; roles live in `memberships`; repositories refuse queries without workspace context. Implemented from Phase 3 (P3-15).

## ADR-009 — Independence rules enforced by an automated boundary checker

**Status:** Accepted (2026-11-28)

**Decision.** `packages/config/boundaries` scans every workspace's `package.json` and source imports (static, re-export, dynamic, `require`) and fails `pnpm verify` when an app imports/depends on another app, a package imports an app, a workspace reaches into another via a relative path, or code outside `@triggerx/queue` references the `jobs` collection. Fixture trees prove each rule catches deliberate violations.

## ADR-010 — Explicit index management and claim-based migrations

**Status:** Accepted (2026-11-28)

**Decision.** Indexes are declared on Mongoose schemas and applied with `pnpm db:indexes` (idempotent `createIndexes`); extraneous indexes are reported and dropped only with `--prune` (approval required on Atlas). Data migrations are append-only TypeScript modules applied by `pnpm db:migrate`; each is claimed by inserting a `running` record keyed by its id, so concurrent runners cannot apply the same migration twice. Failed migrations are retried on the next run; a migration stuck in `running` (crashed runner) stops the runner for manual inspection rather than being re-run blindly.

## ADR-011 — Fail-fast env validation and redacted structured logging

**Status:** Accepted (2026-11-28)

**Decision.** Each app validates its env with zod via `parseEnv` (`@triggerx/core`); empty values count as unset, and every bad key is reported in one readable message before the process exits with code 1. The web app validates `VITE_*` variables both in `vite.config.ts` and at runtime. Logging uses pino (`@triggerx/core/logger`) with redaction paths for passwords, tokens, API keys, cookies and URIs, plus a message hook and error serializer that strip credentials from any connection string.

## ADR-012 — DB-backed test suites use Vitest's `threads` pool; tests wait on conditions, not sleeps

**Status:** Accepted (2026-11-28)

**Context.** During the Phase 1 fresh-clone check, running the db, api and worker suites in parallel (as `pnpm verify` does) intermittently crashed a Vitest `forks` worker natively on Windows (exit code `0xC0000409`, no V8 fatal-error report). Bisection showed: (1) streaming a multi-megabyte body into an in-process server that rejects it mid-upload made the crash frequent (~1 in 5 runs); with that test isolated the rate fell to ~1 in 16, now in an unrelated file (`runner.test.ts`). A stress test of the real API process with 1,600 oversized requests from a separate client process never crashed — the product is unaffected; the hazard is the test harness. Separately, several assertions relied on fixed sleeps and failed under heavy parallel load.

**Decision.** `packages/db`, `apps/api` and `apps/worker` run Vitest with `pool: 'threads'` (no per-worker named-pipe IPC). Oversized-payload behaviour is tested in-process with a small configurable limit, and the real 1 MB default is verified against a separate API process. Time-dependent tests wait for conditions (`vi.waitFor`, explicit "request received" signals) instead of fixed sleeps, and concurrency tests assert invariants that hold under every interleaving. Tests that spawn app processes build the child environment with `childProcessEnv()` (`@triggerx/db/testing`): the full parent environment minus TriggerX variables. Inside worker threads `process.env` is a case-sensitive copy, and Git Bash spells `SYSTEMROOT` differently from PowerShell; a child started without it aborts on Windows (exit 134).

**Root cause of the native crash.** Switching to `threads` removed the IPC hypothesis but not the crash (now taking down the Vitest process). On the installed **Node 24.15.0** the crash hit ~10% of runs whether suites ran in parallel (3/25) or one package at a time (2/20). On a checksum-verified **Node 24.22.3** in `.cache/node`: 0/25 parallel and 0/20 serial. Conclusion: a Node 24.15 runtime bug on Windows, fixed in later 24.x releases. Remedy: ADR-013.

**Consequences.** New tests must follow the rules above (CLAUDE.md §3.4: flaky tests are bugs).

## ADR-013 — Pinned project-local Node runtime on affected Windows hosts

**Status:** Accepted (2026-11-28) — interim until the system Node is upgraded (PROGRESS.md D5, needs user approval)

**Context.** ADR-012 showed Node 24.15 crashes natively under the project's test load on Windows, and 24.22.3 does not. Upgrading the system Node is a system-wide install, which requires user approval; the phase gate must be reliable now.

**Decision.** `scripts/turbo.mjs` (used by `dev`, `build`, `lint`, `typecheck`, `test`, and thus `verify`) checks the host: on Windows x64 with Node 24.x older than 24.22 it downloads Node 24.22.3 once into `.cache/node` (SHA-256 pinned in `scripts/node-runtime.mjs`, extracted with Windows' built-in `tar.exe`), prepends it to `PATH` and runs Turborepo and all tasks on it, printing a notice. Other hosts are unaffected. This stays within the approved stack (Node 24 LTS) and inside the project folder, like the MongoDB test binaries and Playwright browsers.

**Consequences.** Reliable gate without system changes. Once the system Node is ≥ 24.22 the pinned runtime is no longer used and `.cache/node` can be deleted. Production deployment (Phase 12) must specify Node ≥ 24.22.


## ADR-014 — Dashboard mock mode: MSW handlers resolved in-page, no service worker

**Status:** Accepted (2026-11-28)

**Context.** Phase 2 builds the whole UI against mock data (`VITE_API_MODE=mock`) using MSW handlers that implement the shared REST contracts. MSW's service worker routes *every* same-origin request (JS chunks, fonts) through a main-thread round trip; E2E traces showed 8–10 s per route chunk under CPU load, leaving pages blank on first visit.

**Decision.** Mock mode wraps `window.fetch`: requests to the API origin are answered by `getResponse(handlers, request)` (MSW's documented utility); everything else goes straight to the network. No service worker is registered, and the mock module is lazy-loaded only in mock mode. The same handlers serve Vitest through `msw/node`. A session flag (`triggerx:mock-scenario` = `error` | `empty` | `slow`) drives the E2E state tests.

**Consequences.** Mock mode is fast and deterministic, and leaves no stale service-worker registrations in developers' browsers. Mocked requests do not appear in the browser's Network panel. From Phase 3 the default is the live API; mock mode stays available for UI work and E2E state tests.

## ADR-015 — Authentication: server-side sessions, synchronizer-token CSRF, Mongo-backed abuse limits

**Status:** Accepted (2026-11-28)

**Decision.**
- **Sessions:** 256-bit random opaque token in an httpOnly, SameSite=Lax cookie (`__Host-` prefixed and Secure when `COOKIE_SECURE`); only its SHA-256 hash is stored. Sliding idle expiry (refreshed at most once a minute) capped by an absolute lifetime; a TTL index removes expired sessions. Every request re-reads the user and membership, so disabling a user or changing a role takes effect immediately.
- **Passwords:** argon2id at the OWASP baseline (19 MiB, t=2, p=1), minimum 12 characters; unknown accounts are checked against a dummy hash so timing does not reveal whether an email exists.
- **CSRF:** state-changing requests must come from an allowed `Origin` (or no cross-site `Sec-Fetch-Site`), and cookie-authenticated ones must echo the session's CSRF token in `X-CSRF-Token`. The token is returned by `/api/auth/me` and sign-in, held in memory by the SPA, and stored in the session document (useless without the hashed session token).
- **Abuse limits:** per-IP limits (`express-rate-limit` with a MongoDB store, so they hold across instances) for all API calls and, more tightly, for sign-in/sign-up/password change. Per-account lockout after 5 consecutive failures for 15 minutes — applied to unknown emails too, with one generic error message, so neither responses nor lockouts reveal which accounts exist.
- **Authorization:** a declarative route registry (`apps/api/src/http/route.ts`) carries each route's access level (`public` / `authenticated` / roles); the same table drives routing, validation, response shaping (responses are parsed by their contract, which strips unknown fields), OpenAPI and a generated authorization-matrix test.
- **Bootstrap:** the first registration creates the default workspace, user and admin membership in one transaction; a unique workspace slug makes concurrent bootstraps safe. Registration is then closed unless an admin opens it (new members join as viewers). The workspace always keeps at least one active admin.

**Consequences.** API tokens, session listing/revocation UI and TOTP arrive in Phase 11 on top of the same session model.

## ADR-016 — E2E runs mock and live projects with bounded parallelism

**Status:** Accepted (2026-11-28)

**Decision.** Playwright has two kinds of projects: `desktop`/`mobile` against a mock-mode production build (every page and state) and `live` against the real stack — in-memory replica set, the real API process and a live-mode build — started by a global setup only when the live project runs. Both `vite preview` servers pass `--bypass-lock` (Vite 8 allows one preview per project by default). Workers are capped at 4 (`PLAYWRIGHT_WORKERS` overrides): with 6 workers free memory on the 8 GB dev machine fell to 0.09 GB and paging stalled a static request for 27 s; with 4 it stays ≥ 0.58 GB.

## ADR-017 — Provider adapters: official SDKs behind one normalized interface, with environment isolation

**Status:** Accepted (2026-11-28)

**Context.** Phase 4 needs OpenAI, Anthropic, Google Gemini, OpenRouter, any OpenAI-compatible endpoint and a deterministic Mock behind one interface that later phases (playground, executor, browser AI steps) call without provider-specific code.

**Decision.**
- `packages/providers` exposes `createProvider(config)` → `ProviderAdapter { generate, listModels, testConnection }` with a normalized request (system, messages, temperature, maxTokens, topP, stop, text/JSON + JSON Schema, timeout, AbortSignal) and response (text, finishReason, input/output tokens, latency, resolved model, provider request ID).
- SDKs: `openai` 7.65.0 (also used for OpenRouter and OpenAI-compatible servers via `baseURL`), `@anthropic-ai/sdk` 1.14.0, `@google/genai` 3.6.1. Structured output: OpenAI `json_schema` response format, Anthropic a forced tool call whose input schema is the JSON Schema, Gemini `responseJsonSchema`.
- **SDK retries are disabled** (`maxRetries: 0`); TriggerX owns timeouts (an AbortSignal deadline per call) and, from Phase 8, the retry policy, so attempts are counted and visible.
- **Environment isolation:** every SDK client gets an explicit API key, base URL (and `vertexai: false` for Gemini); a hosted provider without a key is rejected before the SDK is built. This stops the SDKs from silently using `OPENAI_API_KEY`, `ANTHROPIC_BASE_URL`, credential files and similar settings of the host.
- **Errors** map onto one taxonomy (`auth`, `permission`, `rate_limited` + `retryAfterMs`, `quota_exceeded`, `invalid_request`, `content_filtered`, `timeout`, `provider_unavailable`, `network`, `unknown`) with a `retryable` flag. A caller abort is passed through as a cancellation, not a provider error. Messages are shortened and key-like strings masked.
- **Pricing:** USD per million tokens, so cost in integer micro-USD is `inputTokens × inPrice + outputTokens × outPrice`; unknown price or usage gives `null`, never 0. Only the Mock provider ships with a price; admins enter real prices in Settings → Pricing, because built-in prices go stale.

**Consequences.** Adding a provider means one adapter plus the shared behaviour suite (`src/testing/adapter-suite.ts`). Tests mock HTTP with `msw/node` and a network guard; the SDK versions are pinned, and their wire format is covered by those tests.

## ADR-018 — Secrets at rest: AES-256-GCM keyring with key IDs, record-bound AAD and online rotation

**Status:** Accepted (2026-11-28)

**Decision.** `Keyring` in `packages/core` encrypts with AES-256-GCM, a random 96-bit IV per value, and the payload format `v1.<keyId>.<iv>.<tag>.<ciphertext>`. The additional authenticated data binds each ciphertext to its record (`providerConnections:<workspaceId>:<connectionId>`), so a value copied to another record or workspace fails to decrypt. Keys come from `TRIGGERX_MASTER_KEY` (`<keyId>:<base64 32 bytes>`, required in production) plus `TRIGGERX_MASTER_KEY_PREVIOUS` (decrypt-only). `pnpm secrets:rotate` re-encrypts every record under the current key with compare-and-set updates, skips records already current, reports records no configured key can decrypt (by ID only), and is safe to interrupt and re-run. `pnpm secrets:generate-key` prints a new key. Without a key in development the API still starts but refuses to store API keys (503 with instructions). The encrypted field is `select: false` and never leaves the API; responses carry only a mask (`sk-…abcd`).

**Consequences.** Losing the master key makes stored provider keys unrecoverable (users re-enter them). The worker will need the same key from Phase 8, when it calls providers.

## ADR-019 — Outbound URL guard and provider calls from the API

**Status:** Accepted (2026-11-28)

**Decision.**
- `assertSafeUrl` in `packages/core` allows only http(s) URLs without embedded credentials. It resolves the host and checks **every** returned address. Link-local, unspecified, multicast, documentation and reserved ranges (including cloud metadata `169.254.169.254`) are always blocked. Loopback and private ranges (RFC 1918, CGNAT, ULA, `::1`) are allowed only when the caller says so. IPv4-mapped IPv6 addresses are judged by their IPv4 part.
- Provider base URLs exist only for the OpenAI-compatible type (hosted providers use their official endpoints). Private addresses need the admin-only workspace setting `allowPrivateNetworkProviders` (off by default). The check runs when a URL is saved **and again before every call**.
- Test connection and model listing are the interactive exception to "the API does no background work" (CLAUDE.md §2.3.6): a 30 s hard timeout and a separate per-IP rate limit (`PROVIDER_CALL_RATE_LIMIT_PER_MINUTE`, default 30). A provider failure is returned as a normal result (`{ ok: false, error: { category, message, retryable } }`), not as an HTTP 5xx, so the UI can show it clearly. Model lists are cached on the connection for 1 h; when listing fails the cached list (if any) is returned with the error, and the UI always accepts a typed model ID.
- Provider connections are hard-deleted (with an audit event) so a deleted key does not linger in the database.

**Consequences.** A DNS answer can still change between the check and the SDK's own connection (DNS rebinding). Pinning the connection to the checked address is part of the Phase 11 SSRF hardening; it is listed as a known issue for Phase 4.

## ADR-020 — Prompt templates, versions and the playground

**Status:** Accepted (2026-11-29)

**Context.** Phase 5 needs reusable prompt templates that are safe to render with untrusted input (webhook payloads arrive in Phase 6), immutable history with diff and restore, and an interactive playground.

**Decision.**
- **Own template language, not a general engine.** `packages/core/src/template` implements `{{ path | filter }}` with dotted paths and array indexes, five fixed filters (`upper`, `lower`, `trim`, `json`, `default(literal)`) and `\{{` escaping. There are no expressions, calls or loops. Values are read only through own properties of plain objects and arrays. `__proto__`, `prototype` and `constructor` are rejected at parse time, and input is copied into prototype-free objects. Handlebars/Liquid/Nunjucks were rejected: their helpers, partials and prototype-access options are attack surface this feature does not need. Templates are limited to 50,000 characters and rendered output to 1 MB.
- **Typed variables:** `string | number | boolean | json | enum`, each with required, default (stored as text and parsed by type), description and enum options. Definitions are inferred from usage (dotted path or `json` → json; numeric/boolean `default(…)` → number/boolean) and synced in the editor while typing; definitions the user already has are kept, and mismatches are warnings. A template variable without a definition is a save-time validation error.
- **Versions:** the `prompts` document holds the current definition for listing; every save writes an immutable `promptVersions` snapshot (name, description, tags, content and settings), in one transaction with a compare-and-set on `latestVersion`. A stale `baseVersion` gets 409, so concurrent editors cannot overwrite each other. Version documents reject every update operation. Restoring copies an old snapshot into a new version (`restoredFrom`). Prompts are archived (`archivedAt`), never deleted; archived prompts are read-only.
- **JSON output** is validated with **Ajv 8** (`ajv@8.20.0`, the de facto JSON Schema validator; compiled validators cached by schema text, schemas over 100 KB rejected). Schemas are checked at save time; model output wrapped in a Markdown code fence is accepted.
- **Playground** is the second interactive provider call allowed in the API (CLAUDE.md §2.3.6): editors only, the per-IP provider-call rate limit, a 60 s hard timeout. It runs the editor's current (possibly unsaved) content, stores the last 20 runs per prompt (`playgroundRuns`), and reports provider failures as part of the result. Cost uses the Settings → Pricing table and is labelled an estimate.
- **Import/export** files carry `format: "triggerx.prompts"` and `schemaVersion: 1`. Connections travel by name and type (IDs differ between installations). On import, every prompt is validated before any is created, name clashes get a numeric suffix, and unmatched connections are reported.
- **Diff** is a small line-based LCS in `packages/shared` (no dependency); the web compares two version snapshots field by field.

**Consequences.** The template language can grow (e.g. more filters) without breaking existing templates; anything that would execute code stays out. The editor imports the template engine through `@triggerx/core/template` (pure, no Node built-ins), so mock mode and the API render identically.
