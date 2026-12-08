# Aivanta security

This document describes what Aivanta protects, against whom, how, and how to run it safely. It is
written for the people who install and operate Aivanta. Design details are in
[DECISIONS.md](DECISIONS.md) (ADR-018, ADR-024, ADR-025 and ADR-027).

To report a vulnerability, contact the maintainers privately; do not open a public issue.

## 1. Threat model

### What is worth protecting

| Asset | Where it lives | Why it matters |
|---|---|---|
| AI provider API keys | `providerConnections.encryptedApiKey` | They cost money and can read provider-side data |
| Vault secrets, SMTP password | `secrets.encryptedValue` | Used in browser tasks and workflows |
| Browser session profiles | `browserSessions.encryptedState` | Signed-in cookies for third-party sites |
| Webhook tokens and signing secrets | `triggers.webhook.encrypted*` | Anyone holding them can start runs |
| TOTP secrets, recovery codes | `users.totpSecret` (encrypted), `users.recoveryCodeHashes` (hashed) | Second sign-in factor |
| Passwords, sessions, API tokens | argon2id hashes, SHA-256 token hashes | Account takeover |
| Prompts, run inputs and outputs, artifacts | MongoDB, `.data/artifacts` | Business data |
| The master key | Environment only (`TRIGGERX_MASTER_KEY`) | Decrypts every secret above |
| The MongoDB URI | Environment only | Full database access |

### Who might attack

- **Someone on the internet** who can reach the API: credential stuffing, brute force, injection,
  abuse of public webhook endpoints, denial of service.
- **A signed-in member** who tries to exceed their role (a viewer changing data, an editor
  managing users), or to make the server reach internal systems (SSRF) through providers,
  webhooks, workflow HTTP nodes, notification channels or browser tasks.
- **A malicious website** visited by a signed-in user (CSRF, clickjacking), or a web page that a
  browser task opens.
- **A leaked credential**: a copied API token, a stolen laptop with a session, a pasted log line.

### Entry points

The API (`/api/*`, `/hooks/*` for inbound webhooks, `/health`, `/ready`, `/metrics`), the web app
(static files), the worker's local health port, outbound connections made for users (AI
providers, webhooks, HTTP nodes, email, browser tasks), and the MongoDB connection.

### Out of scope

Running Aivanta on a compromised host, a malicious admin (admins can see and change everything
in the workspace by design), and attacks on the AI providers themselves.

## 2. Controls

### Authentication and sessions

- Passwords are hashed with argon2id (19 MiB, 2 iterations). Sign-in failures are throttled per
  email and per network (`LOGIN_MAX_FAILURES`, `AUTH_RATE_LIMIT_PER_15_MIN`) and audited.
- Sessions are opaque random tokens stored as SHA-256 hashes with idle and absolute expiry, in an
  `httpOnly`, `SameSite=Lax` cookie (`__Host-` prefixed and `Secure` in production).
- **Two-factor sign-in (TOTP):** optional per user, or required for everyone by an admin
  (Settings → Security). Codes cannot be replayed; 10 one-time recovery codes are stored hashed.
  Wrong codes count toward the sign-in lockout.
- **Sessions page:** every user can see where they are signed in and sign out any session, or all
  others. Changing a password signs out the other sessions.

### Personal API tokens

Create them under **Settings → API tokens**. A token:

- looks like `tx_pat_…`, is shown once, and is stored only as a SHA-256 hash;
- acts as its owner with the owner's role, limited to its scopes: `read` (GET requests) and
  optionally `write` (everything else);
- can expire (7 days to 1 year) and can be revoked at any time; revoked, expired and unknown tokens
  get `401`; tokens of disabled or removed members stop working at once;
- cannot manage sessions, two-factor sign-in or other tokens (those need a signed-in browser).

Use it as a bearer token. No cookie or CSRF header is needed:

```sh
curl -H "Authorization: Bearer $AIVANTA_TOKEN" https://aivanta.example.com/api/runs?status=failed
curl -X POST -H "Authorization: Bearer $AIVANTA_TOKEN" -H "Content-Type: application/json" \
     -d '{"input":{"topic":"news"}}' https://aivanta.example.com/api/triggers/<id>/run
```

The OpenAPI document (`/openapi.json` in development) lists every endpoint.

### Authorization

Every route declares its access (public, any member, or a set of roles) in one registry. The
authorization-matrix test is generated from that registry and checks every endpoint for every role
and for anonymous callers, so a new route cannot be forgotten. All data access goes through
repositories that require a workspace, and tests prove that one workspace never sees another's
data.

### Requests from the browser

- **CSRF:** state-changing requests need an allowed `Origin` and, for cookie sessions, the
  per-session synchronizer token header.
- **Security headers** on every API response (helmet): `Content-Security-Policy: default-src
  'none'`, `X-Content-Type-Options`, `Strict-Transport-Security`, `Referrer-Policy: no-referrer`,
  frame protection; `X-Powered-By` is removed.
- **Web app CSP:** production builds include a policy that allows only the app's own scripts and
  connections to the API origin (no `eval`: zod runs in its `jitless` mode). Both supplied web
  servers — `apps/web/serve.mjs` and the nginx image — also send it as a header with
  `frame-ancestors 'none'`, plus `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`
  and `Permissions-Policy`; the build writes these to `dist/security-headers.json` for any other
  server.
- **CORS** allows only `WEB_ORIGINS`, with credentials.

### Input handling

- Every body, query string, route parameter, webhook payload and provider response is validated
  with zod; Mongoose validates again on write.
- **NoSQL injection:** `strictQuery` and `sanitizeFilter` are on; operators written by the code are
  explicitly marked trusted. Tests send `$`-operator payloads in bodies, query strings and webhook
  payloads.
- **Size limits:** JSON bodies are limited to 1 MB, inbound webhooks to `WEBHOOK_MAX_BODY_KB`.
- **Rate limits:** all API calls (`API_RATE_LIMIT_PER_MINUTE`), sign-in and 2FA
  (`AUTH_RATE_LIMIT_PER_15_MIN`), interactive provider calls and each inbound webhook
  (`WEBHOOK_RATE_LIMIT_PER_MINUTE`). Counters live in MongoDB, so they hold across API instances.
- Templates are a small safe language: no user code ever runs on the server.

### Outbound requests (SSRF)

Every request Aivanta makes for a user passes one guard (`packages/core`):

- only `http`/`https`; loopback, private, link-local, cloud metadata and other reserved ranges are
  refused, including IPv4 written in decimal, octal or hex, and IPv4 hidden in IPv6 (mapped,
  compatible, NAT64, 6to4) and Teredo;
- the address is checked again **when the connection is made**, so a DNS answer that changes
  between check and use (DNS rebinding) is refused;
- redirects are not followed automatically (browser tasks check every redirect hop);
- private destinations are allowed only through explicit admin settings (Settings → Network for
  OpenAI-compatible providers, HTTP nodes and browser tasks).

### Secrets

- Encrypted at rest with AES-256-GCM under the master key, each bound to its record with
  associated data, so a ciphertext cannot be moved to another record.
- Never returned by the API after they are saved (only short previews). An automated test calls
  every GET endpoint and fails if any response contains a stored secret, hash or ciphertext.
- **Redaction:** logs (pino redaction list), stored run logs, run errors and audit details mask API
  keys, bearer tokens, password fields, private keys and credentials in URIs, including MongoDB
  URIs.
- **Artifact storage credentials** (`ARTIFACTS_S3_ACCESS_KEY_ID`, `ARTIFACTS_S3_SECRET_ACCESS_KEY`,
  hosted deployments only) live in the environment like the master key. Use a key limited to the
  one bucket, keep the bucket private (no public access, no public bucket domain), and never
  hand out object URLs: the API reads objects with its own credentials and serves them only to
  signed-in members, after the same workspace check as before. Objects are stored with
  `Content-Disposition: attachment`, so even a bucket opened by mistake does not render HTML
  snapshots. Storage errors name the operation and key, never the credentials.
- **Key rotation:** set the new key as `TRIGGERX_MASTER_KEY`, list the old one in
  `TRIGGERX_MASTER_KEY_PREVIOUS`, and run `pnpm secrets:rotate` until it reports nothing left to
  rotate; then remove the old key. Rotation covers every encrypted field and is safe to interrupt.

### Agent tasks (OpenCode, local only — ADR-039, ADR-040, ADR-041)

- Only admins can submit an agent task or run one again. Each submission is audited
  (`agent_task.create`).
- **What OpenCode receives.** In either runtime: its server password, one model key and its
  config. Never the database URI, the master key or any other secret.
- **Which model key.** By default `pnpm opencode:start` reuses the key Aivanta already stores
  for that provider. A short-lived helper decrypts it and passes it over a Node IPC channel, never
  through a terminal, file or log, and each handover is audited (`provider.key_shared`). While
  OpenCode runs, the key sits in its process environment, readable by anything running as your
  Windows user (as is a key set in `OPENCODE_MODEL_API_KEY`). To keep Aivanta's key away from
  OpenCode, set a separate `OPENCODE_MODEL_API_KEY`.
- **Access.** Its server answers only on 127.0.0.1 and only with that password: the start
  command checks the listening address with the operating system. Log output is masked.
- **Session rules.** Every session works in the workspace folder with deny-by-default rules:
  file tools only, no shell, no web, no sub-agents, nothing outside the workspace. Any permission
  request is refused, and project config in the workspace is ignored, so files the agent writes
  cannot loosen these rules. These rules are enforced by OpenCode itself.
- **Results are checked.** A task only completes after the worker reads the named file from the
  workspace folder and finds the expected text. An existing file at that path fails the task
  rather than being overwritten.
- **Folder tasks (ADR-044).** A task whose target is a folder works in that folder only, and the
  worker enforces the rules on the host, whatever the agent does:
  - The folder must be inside `OPENCODE_WORKSPACE_DIR`, checked on the real path, so a junction or
    symlink cannot point the task elsewhere. Only admins can create, run, pause or delete them.
  - Before the agent starts, the worker copies the folder's files (at most 5,000 files and 200 MB)
    to `.data/agent-runs/<run>/before/` and records their SHA-256 hashes. The copies are removed
    after 7 days.
  - The agent may create and overwrite files in the folder; it has no delete or rename tool.
  - Every file the agent writes is resolved to its real path. A write outside the folder (also
    through a link inside it) stops the agent, fails the run and is recorded in the audit log
    (`agent.outside_write`).
  - When a run fails, times out or is cancelled, every file it changed is put back from the copy.
    Files it created are kept and listed in the run log.
  - `file_changed` checks pass only if the file's hash differs from the copy and it was written
    during the run.
  - These checks run after each tool call, so a write outside the folder is detected, not
    prevented: in the native runtime OpenCode's own rules are what stops it (see below).
- **Website tasks (ADR-046).** The agent drives a real browser (Playwright MCP). Only admins can
  create, run, pause or delete them.
  - **Network:** the browser reaches the network only through a proxy started for that run. It
    allows the task's website (and its subdomains), plus the saved sign-in's domains.
    - It applies the same address rules as browser tasks: private or loopback hosts only if an
      admin allowed them; link-local and cloud-metadata addresses never.
    - It connects to the address it checked, and refuses everything else: other sites, redirects
      away, this PC's own services, Chromium's background traffic, and `file:` pages (which
      Playwright MCP also blocks).
  - **Isolation:** the browser starts with a clean environment (no OpenCode password, no model
    keys), the project's Chromium with its sandbox on, an in-memory profile, and no tools offered
    by web pages.
  - **Tools:** only 11 browser tools: no JavaScript evaluation, uploads, PDF, extra tabs or file
    tools.
  - **Sign-in:** a saved sign-in is decrypted into a file inside the run folder, deleted when the
    run ends.
  - **One at a time:** one website run per PC. The run log lists what the proxy blocked.
- **Native Windows runtime (the default).**
  - **This is not an isolation boundary.** OpenCode runs as your Windows user, with that user's
    access to files, programs and the network. The workspace folder and the "file tools only"
    rules are instructions OpenCode follows, not limits enforced by Windows.
  - **What breaks them.** A bug in OpenCode, a model that ignores its instructions, or text the
    agent reads (prompt injection from a file in the workspace) can reach anything your account
    can reach.
  - **Mitigations.** OpenCode gets a clean environment, and its home, settings and data live in
    `.data/opencode`: it does not see your own OpenCode settings or credentials.
  - **Use it accordingly.** Keep nothing valuable in the workspace folder, keep tasks to what you
    would let a person do with your account, and stop OpenCode when it is not needed
    (`pnpm opencode:stop`).
- **Docker runtime (optional).** The container is the boundary:
  - non-root, read-only root filesystem, all capabilities dropped, `no-new-privileges`;
  - CPU, memory and process limits;
  - no Docker socket, port published only on 127.0.0.1;
  - one bind mount: the workspace folder, refused if it is a whole drive or overlaps the project.

  The container can still reach the network (it needs the model provider), and anyone who can
  run `docker inspect` on the machine can read its password and model key.

### Auditing

Sign-ins (including failures and 2FA), member and role changes, definition changes, runs started
or cancelled by people, secrets, tokens, alert rules, channels and settings are recorded with the
actor, IP and user agent. Admins can filter the log and export it as CSV (Settings → Audit log);
cells that a spreadsheet would treat as formulas are neutralised.

### Monitoring endpoints

- `/health` (liveness) and `/ready` (database, migrations, indexes; heartbeat on the worker)
  reveal no secrets.
- `/metrics` on the API answers only on loopback unless `METRICS_TOKEN` is set; behind a reverse
  proxy it requires the token. The worker's `/metrics` is on its health port, bound to
  `127.0.0.1` by default; set `WORKER_METRICS_TOKEN` if that port is reachable by others.

### Dependencies and repository

- Exact versions are pinned and installed from the lockfile. `pnpm audit --audit-level high`
  reported no known vulnerabilities at the Phase 11 gate (2026-11-30).
- `pnpm secrets:scan` (run by `pnpm verify`) fails on credential shapes in tracked files and on any
  committed `.env` file.

## 3. Secure configuration guide

### Environment

- Generate a master key with `pnpm secrets:generate-key` and give the API and the worker the same
  value (the root `.env` locally, the `aivanta-shared` group on Render, both `deploy/env` files
  with Docker). Keep a copy offline: without it, stored secrets are lost.
  The API refuses to start in production without it.
- Never commit `.env` files (Git, Docker builds and Vercel CLI uploads all exclude them). Vercel
  receives only the public `VITE_API_URL` and `VITE_API_MODE`. Give each environment its own
  master key, database and `METRICS_TOKEN`.
- Set `NODE_ENV=production`, `WEB_ORIGINS` to your web app's exact origin(s),
  `PUBLIC_API_URL` to the public API URL, and `TRUST_PROXY_HOPS` to the number of reverse proxies
  in front of the API (so rate limits see the real client address).
- Keep `WORKER_HEALTH_HOST=127.0.0.1` unless a monitoring agent elsewhere needs it, and then set
  `WORKER_METRICS_TOKEN`.

### TLS

- Serve the web app and the API over HTTPS only, behind a reverse proxy that terminates TLS
  (TLS 1.2+), redirects HTTP to HTTPS and sends HSTS. Session cookies are then `Secure` and
  `__Host-` prefixed automatically.
- Send the web app's CSP as a header (see above).

### MongoDB Atlas

- **DNS for SRV lookups:** with `MONGODB_DNS_SERVERS` set, the listed servers decide which hosts a
  `mongodb+srv://` URI expands to. Use resolvers you trust. The driver still accepts only hosts
  under the cluster's own domain, and TLS verifies each host's certificate. Unset, the system's
  DNS servers are used.
- **Network access:** allow only the public IP addresses of the machines that run the API and the
  worker. Do not use `0.0.0.0/0`. Prefer private endpoints or VPC peering where your plan offers
  them.
- **Database users (least privilege):** create one user per environment with the built-in
  `readWrite` role on the Aivanta database only (not `atlasAdmin`, not `readWriteAnyDatabase`).
  Use a separate user for backups if you run `pnpm db:backup` from another machine (`read` is
  enough). Use long random passwords or X.509/AWS IAM authentication, and rotate them.
  `pnpm db:ping` prints the user's roles and warns about anything beyond `readWrite` on the
  configured database.
- **Blocking an unrecognized worker** (`pnpm db:worker-block`, PROGRESS D9): collection rules on
  `jobs` and `locks` make MongoDB refuse any job claim or lease by a worker whose ID matches the
  blocked pattern (error 121), and the rule on `workers` (added 2026-12-08) refuses its heartbeat
  under that ID or that hostname, so it never shows as an online worker. Without options it only shows the state; `-- --apply` adds the rules,
  `-- --remove` takes them off, and it never replaces rules it did not create. Changing collection
  rules needs `collMod` (for example `dbAdmin`), which the app's `readWrite` user does not have.
  This is defence in depth: the real fix is that the worker's credentials no longer work. Backups
  do not carry these rules, so apply them again after a restore.
- **TLS** is always on with Atlas (`mongodb+srv://`); never add `tls=false` or
  `tlsAllowInvalidCertificates` to the URI.
- Turn on Atlas **backups** (cloud backup with point-in-time restore on dedicated tiers) and
  database auditing if your tier offers it. Keep development and production in separate projects
  or clusters.
- The URI is a secret: it is redacted from logs, but treat it like a password.

### Email and webhooks

- The SMTP password is a vault secret. Use a relay account limited to sending.
- Prefer channels and webhooks that verify the `Idempotency-Key` header; Aivanta may send a
  notification or delivery more than once after a crash (see [RELIABILITY.md](RELIABILITY.md)).

### Incident and remediation (2026-12-05, ADR-043)

Evidence: `.data/security-incident-2026-12-05/evidence.json` (git-ignored; no token hashes, encrypted values or key previews).

**Confirmed by the database records:**
- **The worker.** `applys-MacBook-Pro.local-23215` (macOS hostname, process 23215, Aivanta 1.0.0) registered on 2026-12-03 07:25 UTC and still heartbeats.
  - It ran three runs of the "YouTube gaming videos" browser task on 3 December: two test runs at 08:17 and 08:26, and the scheduled run at 09:20 UTC.
  - On 4 December it processed one after-run step.
  - It held the alert-evaluator lock until it was blocked on 2026-12-05.
- **The Mac browser.** On 3 December it signed in four times as the owner's account (Chrome on macOS 10.15.7, through an API on that machine, `127.0.0.1`).
  - It created the Gemini connection (07:41) and tested it, created the prompt "Summarise YouTube gaming results" (07:44), started two browser-task test runs and updated the connection (08:25).
  - Its four sessions were still valid.
- **A client named "claude-code setup script"** created the YouTube trigger at 08:28 and updated it at 09:16 UTC. Which machine it ran on cannot be determined: the API recorded `127.0.0.1`.
- **The YouTube browser task (08:04 UTC) has no `browser_task.create` audit event**, although the API records one for every browser task it creates. It was written to the database without going through the API.
- **No secrets, browser sign-ins or publishing accounts are stored** besides the one Gemini key.
- **Reads are not audited**, so what was read cannot be established. With the connection string (`atlasAdmin`) and the master key, everything in the database was readable.
- **The master key was shared.** The Gemini key the Mac created decrypts with this PC's master key, so the Mac used the same `TRIGGERX_MASTER_KEY`.

**Context, not proof:** on 3 December at 09:41 UTC the owner pasted into this project's Claude Code session a request that describes the same YouTube prompt and browser task, and fixes for two bugs (browser-task "Retries", sign-in CSRF lockout). The Mac activity may be linked to work done that day; the owner does not recognize the machine.

**Done (2026-12-05):**
1. **Evidence preserved** before any change.
2. **Worker blocked** by database validators on `jobs` and `locks`. Since then it has claimed 0 jobs and holds no lock.
3. **Four Mac sessions revoked** through the app's repository, each audited (`user.session_revoke`). Only the owner's Windows session remains.
4. **Master key rotated** with `pnpm secrets:rotate`.
   - The new current key is `k20261205`; the old `k20261202` is kept as `TRIGGERX_MASTER_KEY_PREVIOUS` (needed to restore the 2026-12-05 backup).
   - 1 secret was re-encrypted. The old key alone no longer decrypts it.
   - The dev API and worker were restarted onto the new key.

**Recovery.**
- The backup `.data/backups/aivanta-2026-12-05-before-phase2-safeguards` (38/38 checksums verified) holds one encrypted value, under `k20261202`. Restore it into an empty database with `pnpm db:restore <folder>` while `k20261202` is in `TRIGGERX_MASTER_KEY_PREVIOUS`, then run `pnpm secrets:rotate`.
- Keep both keys in a password manager. Remove the previous key only when that backup is no longer needed.

**Still needed from the owner:**
1. Atlas: a new database user with `readWrite` on `aivanta` only, the new connection string in `.env`, then delete the old `atlasAdmin` user. This ends the Mac's database access.
2. Review Atlas → Network Access, and the Atlas access history for the old user's source addresses.
3. Replace the Gemini API key in Google AI Studio and on the Providers page.
4. Change the Aivanta account password: the Mac signed in with it.
5. When the old database user is deleted, the worker validators can be removed.

## 4. Backup and restore

- **Atlas native backups are the primary production option:** scheduled cloud backups with
  point-in-time recovery, restored through the Atlas UI or API into a new cluster.
- **Driver-based backup** for any MongoDB (including the development database), plus the artifacts
  folder that Atlas does not hold:
  - `pnpm db:backup [folder]` writes every collection as canonical Extended JSON (types preserved),
    each collection's indexes, a manifest with document counts and SHA-256 checksums, and a copy
    of `.data/artifacts` (screenshots and HTML snapshots). The default folder is
    `.data/backups/<database>-<time>`. It only reads from the database.
  - `pnpm db:restore <folder>` restores into the database configured in `.env`. It
    refuses to run if any target collection already has data (it never overwrites or drops), checks
    every file against its checksum before writing, recreates indexes, and verifies the restored
    data against the checksums. Restore into a new, empty database, then point the apps at it.
  - Backup files contain encrypted secrets: they are useless without the master key, and the master
    key must be backed up separately.
- The round trip is tested by restoring into a fresh in-memory database and comparing counts and
  checksums (`packages/db/src/backup.test.ts`).

## 5. If something leaks

| What leaked | Do this |
|---|---|
| An API token | Revoke it under Settings → API tokens; check the audit log for `api_token.*` and its use |
| A session (lost laptop) | Sign out that session under Settings → Security, or sign out everywhere else; change the password |
| A provider API key | Rotate it at the provider, then update the connection in Aivanta |
| A webhook URL or signing secret | Rotate it on the trigger page (the old one stops working at once) |
| The master key | Generate a new key, set the old one as previous, run `pnpm secrets:rotate`, remove the old key; then rotate the provider keys and secrets it protected |
| The MongoDB URI | Change the database user's password in Atlas and update both `.env` files |
