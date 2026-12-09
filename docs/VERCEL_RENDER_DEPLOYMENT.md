# Deploying Aivanta on Vercel, Render and MongoDB Atlas

This guide is for the person who sets up a hosted Aivanta installation with:

| Part | Runs on | Configured by |
|---|---|---|
| Dashboard (`apps/web`) | Vercel (static site) | [`apps/web/vercel.json`](../apps/web/vercel.json) |
| API (`apps/api`) | Render Web Service, native Node.js runtime | [`render.yaml`](../render.yaml), service `aivanta-api` |
| Worker (`apps/worker`) | Render Background Worker, Docker (Chromium included) | [`render.yaml`](../render.yaml), service `aivanta-worker` |
| Database | MongoDB Atlas | `MONGODB_URI`, `MONGODB_DB_NAME` |
| Screenshots and HTML snapshots | A private S3-compatible bucket (Cloudflare R2 or Amazon S3) | `ARTIFACTS_STORE=s3`, `ARTIFACTS_S3_*` |

For one server with Docker Compose or PM2 instead, see [DEPLOYMENT.md](DEPLOYMENT.md).

**Before you start.** Every step below creates accounts or paid resources with Vercel, Render, MongoDB
Atlas, a domain registrar and a storage provider. Render and Vercel deploy from the GitHub repository
(branch `main`). None of the accounts or services has been created; each step is yours to approve.
Nothing here is verified against the real services until you complete §8.

**Deployment readiness — local checks and GitHub CI verified; no production services deployed** (2026-12-08):
- The builds work, and a production-mode run of the built API and worker passed.
- GitHub CI passes on commit `0a6223e` (run `48083339323`): verify (including E2E), coverage and
  the dependency audit.
- Whether deploys may apply migrations automatically is awaiting the owner's decision (§4.4).
- The 2026-12-08 four-hour soak is reported as **failed**
  ([reports/final-soak.md](reports/final-soak.md)): 3 attempts were lost on live workers, and no
  run was lost, stuck or duplicated.

Details and open items: [PROGRESS.md](PROGRESS.md), "Deployment readiness review".

---

## 1. How the pieces fit

```
 Browser ── https://app.<your-domain> ──► Vercel (static dashboard)
    │
    └──── https://api.<your-domain> ────► Render web service: aivanta-api ──┐
                     ▲                                                       │
 Other systems ──────┘ (webhooks)                                            ├──► MongoDB Atlas
                                          Render background worker ─────────┤
                                          aivanta-worker (scheduler, jobs,   │
                                          Chromium)                          └──► Private bucket
                                                                                  (R2 / S3)
```

- The API and the worker never call each other; they share the database and the bucket.
- The worker writes screenshots and HTML snapshots to the bucket; the API reads them back and sends
  them only to signed-in members of the workspace. The bucket is never public and the dashboard never
  receives a storage URL.
- Use **one domain you own** for both the dashboard and the API (§5). This is required, not cosmetic:
  sign-in does not work across `*.vercel.app` and `*.onrender.com`.

---

## 2. MongoDB Atlas

Production uses its own Atlas project or cluster, separate from development.

| | Development | Production |
|---|---|---|
| Where it is set | The root `.env` on your machine (never committed; template `.env.example`) | The Render environment group `aivanta-shared` (§4.3) |
| Database name (`MONGODB_DB_NAME`) | `triggerx_dev` (the default; kept for existing data, see [REBRAND.md](REBRAND.md)) | `aivanta` (in the group) |
| Cluster | Any (the free M0 tier is fine) | A separate cluster or project; a dedicated tier with backups is recommended |
| Automated tests | Never touch Atlas: they use an in-memory database | — |

Steps:

1. Create (or choose) the production project and cluster in the region closest to your Render region.
2. **Database Access →** add a user with password (or X.509) authentication and the built-in role
   **readWrite** on the database `aivanta` only. Use a long random password.
3. **Network Access →** allow the Render services' outbound IP addresses. In Render, open each
   service → **Connect → Outbound** and add every listed range to the Atlas IP access list. Avoid
   `0.0.0.0/0`; if you must use it temporarily, the database password is then your only protection.
   Vercel needs no access: the dashboard never talks to the database.
4. **Connect → Drivers** → copy the `mongodb+srv://…` string, insert the user and password
   (URL-encode special characters in the password). This is `MONGODB_URI`. Do not add a database
   name to it; `MONGODB_DB_NAME` sets that.
5. Keep the URI out of files, tickets and chat. You will paste it into Render once (§4).

### 2.1 Using an existing database instead (for example `aivanta` on `aivanta-cluster`)

The hosted services can also use a database that already holds data. Then:

- **`TRIGGERX_MASTER_KEY` must be the key that database's secrets were encrypted with.** Do not
  generate a new one (§7 step 4). Provider API keys, saved secrets, browser sign-ins and Facebook
  Page tokens are stored encrypted; with a different key they cannot be read, and runs that need
  them fail. Copy the current key (and `TRIGGERX_MASTER_KEY_PREVIOUS`, if set) from where it is
  kept now into the Render group.
- **Migrations.** Check first with `pnpm db:migrate` (a dry run that writes nothing). On
  2026-12-08 `aivanta` had no pending migrations. The pre-deploy command applies any that are
  pending on every deploy (§4.4).
- **Database user.** Give Render its own user with **readWrite** on that database only. Do not
  reuse a user with `atlasAdmin` or other admin roles.
- **The unrecognized-worker block** (`pnpm db:worker-block`, ADR-045) lives in that database's
  collection rules, so the hosted services inherit it unchanged. It refuses only IDs and
  hostnames starting with `applys-MacBook-Pro.local`; Render's worker (container hostname plus
  process ID) is not affected. A new, empty production database does not have the block; add it
  there with `pnpm db:worker-block -- --apply` (needs a user with `dbAdmin`), and re-apply after
  any restore.
- **Network Access** must allow Render's outbound addresses (step 3) in addition to whatever is
  allowed now. Remove `0.0.0.0/0` if it is present.
- **Other workers on the same database** (for example your own PC running `pnpm worker:supervise`)
  share the work with Render's worker. That is safe (leases, one scheduler leader), but every
  worker on the database must use the **same** master key and the **same** artifact store
  (`ARTIFACTS_STORE=s3` and the bucket settings). Otherwise screenshots taken on your PC cannot
  be shown by the hosted API.

---

## 3. Object storage for browser artifacts

The API and the worker run on different machines, so screenshots and HTML snapshots go to a bucket
both can reach. Any S3-compatible service works. Create a **private** bucket and a key that can
only use that bucket.

### Cloudflare R2

1. **R2 → Create bucket**, e.g. `aivanta-artifacts`. Leave public access **off** and do not enable
   the r2.dev subdomain or a custom domain for it.
2. **R2 → Manage API tokens → Create API token** with **Object Read & Write**, limited to this
   bucket. Note the **Access Key ID** and **Secret Access Key** (shown once).
3. Settings for Render:
   - `ARTIFACTS_S3_BUCKET` = the bucket name
   - `ARTIFACTS_S3_REGION` = `auto`
   - `ARTIFACTS_S3_ENDPOINT` = `https://<account-id>.r2.cloudflarestorage.com`
   - `ARTIFACTS_S3_ACCESS_KEY_ID`, `ARTIFACTS_S3_SECRET_ACCESS_KEY` = the token's keys

### Amazon S3

1. Create a bucket with **Block all public access** on (the default), in your Render region.
2. Create an IAM user (or role) for Aivanta with only this policy (replace the bucket name):

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
         "Resource": "arn:aws:s3:::<bucket>/*"
       },
       { "Effect": "Allow", "Action": "s3:ListBucket", "Resource": "arn:aws:s3:::<bucket>" }
     ]
   }
   ```

3. Create an access key for it. Settings for Render: `ARTIFACTS_S3_BUCKET`, `ARTIFACTS_S3_REGION`
   (e.g. `us-east-1`), the two key settings, and `ARTIFACTS_S3_ENDPOINT` set to the regional
   endpoint `https://s3.<region>.amazonaws.com`. (The endpoint may also be left unset for Amazon
   S3; giving it a value keeps it consistent with the import file and the Blueprint prompt.)

### Optional settings

- `ARTIFACTS_S3_PREFIX`: a folder inside the bucket, e.g. `aivanta/artifacts` (useful when the bucket
  is shared).
- `ARTIFACTS_S3_FORCE_PATH_STYLE=true`: for MinIO and other services that need path-style URLs.

Notes:
- Production refuses a plain `http://` endpoint.
- Retention deletes old artifacts from the bucket together with their runs. Leave bucket versioning
  off unless you want deleted objects kept (and paid for).
- `pnpm db:backup` / `db:restore` include the bucket's artifacts when run with the same settings
  ([OPERATIONS.md](OPERATIONS.md) §2).

---

## 4. Render: API and worker

`render.yaml` defines both services. In Render: **New → Blueprint**, connect the repository, choose
the branch, and Render reads `render.yaml`. Before applying it, edit `region` in `render.yaml` if
`oregon` is not the region closest to your Atlas cluster (both services must share a region).

Settings are split in two:
- **`render.yaml`** sets only the fixed values that differ between the services (runtime, host,
  proxy hops, build argument, concurrency).
- **The environment group `aivanta-shared`** holds every other setting, secrets included, and both
  services use it (`fromGroup`). The database, master key (and old keys during a rotation), web and
  API addresses and the bucket settings (prefix and path style included) are therefore always
  identical on both. Create and fill the group **before** applying the Blueprint (§4.3); Render
  ignores secret prompts in groups defined inside a Blueprint, so the group is not in `render.yaml`.

### 4.1 API — `aivanta-api` (Web Service, Node)

| Setting | Value |
|---|---|
| Runtime | Node (native). Node version from `NODE_VERSION` (24.22.3) |
| Root directory | repository root |
| Build command | `corepack enable && NODE_ENV=development pnpm install --frozen-lockfile --filter "@aivanta/api..." && pnpm --filter @aivanta/api run build` |
| Pre-deploy command | `node apps/api/dist/db-tool.main.js deploy` (applies migrations and indexes; safe on every deploy) |
| Start command | `node apps/api/dist/main.js` |
| Health check path | `/ready` |
| Plan | `starter` or higher (pre-deploy commands need a paid plan; free services also sleep, delaying webhooks) |

Why these settings:
- **Port and address.** The API reads Render's `PORT` (default 10000) when `API_PORT` is not set,
  and `API_HOST=0.0.0.0` makes it listen on all interfaces. Locally both still default to
  `127.0.0.1:4000`.
- **Build.** `NODE_ENV=development` applies only to the install step, because the build tools are
  devDependencies. The build ends with a start check of the bundle (`scripts/check-dist.mjs`).
- **Migrations before traffic.** Render runs the pre-deploy command after the build and before the
  new version starts. If it fails, the deploy stops and the previous version keeps serving.
- **Health.** `/ready` answers 200 only when the database is reachable and migrations and indexes
  are current, so Render sends traffic to a new version only when it can serve. `/health` is the
  plain liveness check (process up, database ping).
- **Proxies.** `TRUST_PROXY_HOPS=2` while the dashboard proxies the API through Vercel (§5.1):
  Vercel passes the visitor's address in `X-Forwarded-For`, and Render's proxy appends Vercel's, so
  two hops are trusted. Rate limits and the audit log then see real visitor addresses. Never set it
  higher than the number of proxies actually in front of the API. With your own domain and no Vercel
  proxy (§5), use `1`: only Render's proxy is in front, and a client cannot spoof its address.

API environment variables:

| Name | Value | Where |
|---|---|---|
| `NODE_ENV` | `production` | `render.yaml` |
| `NODE_VERSION` | `24.22.3` | `render.yaml` |
| `COREPACK_ENABLE_DOWNLOAD_PROMPT` | `0` | `render.yaml` |
| `API_HOST` | `0.0.0.0` | `render.yaml` |
| `TRUST_PROXY_HOPS` | `2` (Vercel proxy, §5.1); `1` with your own domain (§5) | `render.yaml` |
| `MONGODB_URI` | your Atlas URI (§2) | group (secret) |
| `MONGODB_DB_NAME` | `aivanta` | group |
| `TRIGGERX_MASTER_KEY` | output of `pnpm secrets:generate-key` | group (secret); keep a copy in a password manager: stored secrets cannot be recovered without it. The name keeps the former product name ([REBRAND.md](REBRAND.md)) |
| `WEB_ORIGINS` | `https://app.<your-domain>` | group; comma-separated if there are several |
| `PUBLIC_API_URL` | `https://api.<your-domain>` | group; webhook URLs shown to users are built from it |
| `ARTIFACTS_STORE` | `s3` | group |
| `ARTIFACTS_S3_BUCKET`, `ARTIFACTS_S3_REGION`, `ARTIFACTS_S3_ENDPOINT`, `ARTIFACTS_S3_ACCESS_KEY_ID`, `ARTIFACTS_S3_SECRET_ACCESS_KEY` | §3 | group (keys are secrets); for Amazon S3 the endpoint is `https://s3.<region>.amazonaws.com` |

Optional, in the group: `ARTIFACTS_S3_PREFIX`, `ARTIFACTS_S3_FORCE_PATH_STYLE`,
`TRIGGERX_MASTER_KEY_PREVIOUS` (during a key rotation), `LOG_LEVEL`, `METRICS_TOKEN` (≥ 24
characters, for Prometheus; without it `/metrics` is off behind Render's proxy), and the other
settings in [`deploy/env/api.env.example`](../deploy/env/api.env.example). `COOKIE_SECURE` is
already on in production. Never set `API_PORT` on Render: the API listens on Render's `PORT`.

### 4.2 Worker — `aivanta-worker` (Background Worker, Docker)

| Setting | Value |
|---|---|
| Runtime | Docker |
| Dockerfile | `./deploy/docker/node-app.Dockerfile`, context: repository root |
| Build argument | `APP=worker` (Render passes service variables to the build as arguments; `worker` is also the default) |
| Start | the image's command (`node dist/main.js`) |
| Shutdown delay | 60 s (`maxShutdownDelaySeconds`); the worker's own grace period is 30 s |
| Plan | `standard` (2 GB) or higher |

Render builds the Dockerfile's **last** stage and cannot select another, which is why the worker
(the last stage) uses Docker and the API uses the native runtime. The image installs Chromium and its
system libraries at the Playwright version the worker uses.

Worker environment variables:

| Name | Value | Where |
|---|---|---|
| `APP` | `worker` | `render.yaml` (build argument) |
| `NODE_ENV` | `production` | `render.yaml` |
| `WORKER_HEALTH_HOST` | `127.0.0.1` | `render.yaml`; health and metrics stay inside the container |
| `WORKER_CONCURRENCY` | `4` | `render.yaml`; jobs at a time per worker |
| `BROWSER_CONCURRENCY` | `2` | `render.yaml`; browser tasks at a time per worker |
| `MONGODB_URI`, `MONGODB_DB_NAME`, `TRIGGERX_MASTER_KEY`, `ARTIFACTS_STORE`, `ARTIFACTS_S3_*`, and optional `TRIGGERX_MASTER_KEY_PREVIOUS`, `WORKER_METRICS_TOKEN`, `LOG_LEVEL` | same as the API | the group `aivanta-shared` |

Only the Dockerfile's declared build arguments (`APP`, `NODE_IMAGE`) are used while building, so
the group's secrets never enter the image; `.dockerignore` keeps every `.env` file out of the
build context.

Memory and concurrency:

| Render plan | RAM | Suggested `BROWSER_CONCURRENCY` | Notes |
|---|---|---|---|
| Starter | 512 MB | `0` | Browser tasks off on this worker; prompts, webhooks and workflows only |
| Standard | 2 GB | `2` | The default in `render.yaml` |
| Pro | 4 GB | `3`–`4` | |

More workers are safe: jobs are claimed with leases, one worker at a time leads the scheduler, and
crashed work is recovered. Delivery stays **at-least-once** ([RELIABILITY.md](RELIABILITY.md)):
external actions (AI calls, webhooks, emails, browser steps) may repeat after a crash or retry.

### 4.3 The shared environment group `aivanta-shared`

One file holds every production setting that is not fixed in `render.yaml`:
`deploy/env/render-api.env`, from the template
[`deploy/env/render-api.env.example`](../deploy/env/render-api.env.example). Render imports it into
the group that both services use (**Import from .env**; older dashboards label it **Add from .env**).

1. Copy the template:

   ```bash
   cp deploy/env/render-api.env.example deploy/env/render-api.env
   # PowerShell: Copy-Item deploy/env/render-api.env.example deploy/env/render-api.env
   ```

   Git, Docker builds (`.dockerignore`) and Vercel CLI uploads (`.vercelignore`) all ignore
   `deploy/env/*.env`, and `pnpm secrets:scan` (part of `pnpm verify`) fails if one is ever added.
2. Replace every `<placeholder>`; uncomment optional settings you need. Keep comments on their
   own lines: text after a value is imported as part of the value.
3. In Render: **Environment Groups → New Environment Group**, name it `aivanta-shared` exactly,
   then **Add variable → Import from .env**, choose the file (or paste its contents), check the
   list and save.
4. Apply the Blueprint (§4). Both services start with the group's values.
5. Delete the filled-in copy, or keep it only in a password manager.

Later changes (a new bucket key, an S3 prefix, old master keys during a rotation) are made once, in
the group; Render redeploys both services with the same values. Do not add the fixed values from
`render.yaml` to the group, and never add `API_PORT`.

A setting that is missing or invalid stops the service at startup with a message naming the
variable; unfilled placeholders are caught this way, except a placeholder database URI or access
key, which fails at the first connection.

### 4.4 Automatic deploys, migrations and CI

- **Deploys follow CI.** `autoDeployTrigger: checksPass` makes Render deploy a pushed commit only
  after its GitHub checks (`.github/workflows/ci.yml`: verify, coverage, dependency audit) pass. A
  commit with failing CI is never deployed automatically. To deploy only when you press
  **Manual Deploy**, set `autoDeployTrigger: off` on both services.
- **Migrations run with every API deploy.** The pre-deploy command applies pending migrations, then
  indexes, before the new version takes traffic. Locally, migrations need an explicit
  `pnpm db:migrate -- --apply` after a backup and the owner's approval (ADR-043). To get that review
  on the hosted database too:
  1. Before merging a change that adds a migration, run `pnpm db:migrate` with the production
     settings. This is a dry run that lists every document it would change.
  2. Make a backup (`pnpm db:backup`, or an Atlas snapshot).
  3. Then let the deploy run.

  Index sync never drops an index.
- **Rollback.** Render → service → **Events** → pick an earlier deploy → **Rollback**. This rolls back
  the code only: data changes made by migrations stay, so restore the backup from step 2 if one
  must be undone.

### 4.5 What runs only on your own PC

Agent tasks (folder tasks and website tasks, ADR-039 to ADR-046) need OpenCode running on the same
machine as the worker. The Render worker has no OpenCode, so it never claims them (it does not
announce the `agent` capability). With no capable worker online, such a run logs *"Waiting for your
PC"* and fails after an hour. To use them with a hosted installation, run a worker on your PC
against the same database, with the same master key and artifact store (§2.1). Everything else
(prompts, schedules, webhooks, browser tasks, workflows, Facebook posts, alerts) runs on Render.

---

## 5. Domains, CORS and the session cookie

Use two names under **one domain you own**:

| Name | Points to | How |
|---|---|---|
| `app.<your-domain>` | Vercel project | Vercel → Project → Domains → add it, then create the DNS record Vercel shows |
| `api.<your-domain>` | Render `aivanta-api` | Render → service → Settings → Custom Domains → add it, then create the CNAME Render shows |

Both platforms issue TLS certificates automatically. Then set `WEB_ORIGINS=https://app.<your-domain>`
and `PUBLIC_API_URL=https://api.<your-domain>` on the API, and
`VITE_API_URL=https://api.<your-domain>` on Vercel, and redeploy both.

**Why one domain.** The session cookie (`__Host-tx_session`: `Secure`, `HttpOnly`, `SameSite=Lax`,
host-only) is set by the API. Browsers send `SameSite=Lax` cookies on the dashboard's API requests
only when the dashboard and the API are the **same site**:
- `app.example.com` and `api.example.com` share the site `example.com`, so this works with no code
  change.
- `*.vercel.app` and `*.onrender.com` are separate sites (both are on the public suffix list), so the
  browser would never store or send the cookie and sign-in would fail.

Making the cookie `SameSite=None` to get around this would weaken CSRF protection and still fail in
browsers that block third-party cookies, so it is not done.

What stays in force:
- **CORS:** the API answers credentialed requests only from origins listed in `WEB_ORIGINS`.
- **CSRF:** state-changing requests must come from an allowed `Origin` and carry the session's
  CSRF token in the `X-CSRF-Token` header.
- **Live updates:** the run stream (`EventSource` with credentials) works the same way.
- **API tokens:** scripts using `Authorization: Bearer tx_pat_…` are unaffected by cookies and CORS.

### 5.1 Without a domain: the dashboard proxies the API (current setup)

Current deployment: dashboard `https://aivanta-xyz.vercel.app`, API `https://aivanta-67tr.onrender.com`.
Without a shared domain, the dashboard sends its API calls to its **own** address, and Vercel
forwards them to Render (`rewrites` in [`apps/web/vercel.json`](../apps/web/vercel.json): `/api/*`
and `/ready`). The browser then sees one site, so the `SameSite=Lax` session cookie is first-party
and sign-in works in every browser, Safari included. No `SameSite=None` is needed.

Settings:

| Where | Setting | Value |
|---|---|---|
| Vercel (Production) | `VITE_API_URL` | `https://aivanta-xyz.vercel.app` (the dashboard's own address; redeploy after changing it) |
| Render `aivanta-api` | `WEB_ORIGINS` | `https://aivanta-xyz.vercel.app` |
| Render `aivanta-api` | `TRUST_PROXY_HOPS` | `2` (`render.yaml`; set it by hand on a service not created from the Blueprint) |
| Render `aivanta-api` | `PUBLIC_API_URL` | `https://aivanta-67tr.onrender.com` (unchanged: other systems send webhooks straight to Render) |

The Render address is written in `vercel.json`; change it there if the API moves.

Trade-offs:
- **Requests sent straight to Render can choose the IP address the API sees.** With two trusted
  hops, a caller who bypasses Vercel can add its own `X-Forwarded-For` entry. That affects per-IP
  rate limits and the IP addresses recorded in sessions and the audit log. The sign-in lockout counts
  failures per account, not per IP, and is not affected. Inbound webhooks are rate-limited per
  webhook, not per IP.
- **Live run updates** (`EventSource`) also pass through Vercel. Confirm after deploying that a
  running run's page updates live (§8). The page reconnects by itself if Vercel closes a long
  stream.
- **Moving to your own domain later** (§5) removes these trade-offs: delete the two `/api` and `/ready`
  rewrites, set `VITE_API_URL` to the API's own address and `TRUST_PROXY_HOPS` back to `1`.

Local development is unchanged: the dashboard (`localhost:5173`) calls the local API
(`localhost:4000`) directly. Both are on `localhost`, the same site, so no proxy is needed.

---

## 6. Vercel: the dashboard

In Vercel: **Add New → Project**, import the repository, then:

| Setting | Value |
|---|---|
| Root Directory | `apps/web` (keep **Include files outside the root directory** on: the build uses the shared packages) |
| Framework preset | Vite (from `vercel.json`) |
| Install command | `NODE_ENV=development pnpm install --frozen-lockfile --filter @aivanta/web...` (from `vercel.json`) |
| Build command | `pnpm run build` (Vite build plus the 300 KB initial-JS budget check) |
| Output directory | `dist` |
| Node.js version | 24.x (from `engines` in `apps/web/package.json`) |

Environment variables (Project → Settings → Environment Variables):

| Name | Production | Preview | Notes |
|---|---|---|---|
| `ENABLE_EXPERIMENTAL_COREPACK` | `1` | `1` | Lets Vercel use the pinned pnpm 10 from `package.json` |
| `VITE_API_URL` | `https://api.<your-domain>` | — (or a staging API, below) | Compiled into the bundle and its CSP. A Vercel build without it, or with `http://`, stops with an error |
| `VITE_API_MODE` | `live` | `mock` | Mock mode serves sample data in the browser, with no API |

Vercel receives nothing else: no file is uploaded for its environment, and the root `.vercelignore`
keeps `.env`, every `*.env` file, `deploy/env/` and local data out of `vercel deploy` uploads from a
local checkout (Git-connected builds never see Git-ignored files). Vite puts only `VITE_*` values in
the bundle.

`vercel.json` also:
- **SPA routing:** sends every path to `index.html` (so `/runs/<id>` loads directly and on refresh),
  except missing files under `/assets/`, which return 404.
- **Security headers:** sends the same headers as the self-hosted servers: `X-Content-Type-Options`,
  `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy` and `Cross-Origin-Opener-Policy`.
- **Content-Security-Policy:** the API-independent directives plus `frame-ancestors 'none'` go in
  the header. The build writes the rest (with your API origin) into a `<meta>` tag. Browsers enforce
  both, which equals the policy the other servers send; `src/vercel-config.test.ts` checks this.

**Production and preview behaviour.**
- **Production:** the domain `app.<your-domain>` serves the production branch, in live mode against
  the production API.
- **Previews:** each preview deployment gets a `*.vercel.app` address. Previews cannot sign in to the
  production API: their origin is not in `WEB_ORIGINS`, and the cookie would be cross-site. Use
  `VITE_API_MODE=mock` for previews (UI review with sample data). For previews against real data,
  run a separate staging API and give previews an address under your domain (for example a branch
  domain such as `staging.app.<your-domain>`). Add that origin to the **staging** API's
  `WEB_ORIGINS`, never to production's.

---

## 7. Order of setup

1. Push the repository to GitHub (needs your approval).
2. Atlas production cluster, database user and network access (§2); keep `MONGODB_URI` ready.
3. Bucket and access key (§3).
4. Generate the master key locally: `pnpm secrets:generate-key`. Store it in a password manager.
   **Existing database:** use its current key instead (§2.1).
5. Fill in `deploy/env/render-api.env` from its template and import it into the new Render
   environment group `aivanta-shared` (§4.3). `WEB_ORIGINS=https://app.<your-domain>` and
   `PUBLIC_API_URL=https://api.<your-domain>` can be set now, even before DNS exists.
6. Apply the Render Blueprint (§4).
7. Render custom domain `api.<your-domain>` (§5).
8. Vercel project and its two `VITE_*` variables (§6), custom domain `app.<your-domain>`.
9. Open `https://app.<your-domain>/register`. The first account becomes the workspace admin, then
   registration closes. Turn on 2FA under Settings → Security.
10. Validate (§8).

---

## 8. Validate the deployment

Aivanta is not production-ready on this setup until all of these pass on the real services:

- [ ] `https://api.<your-domain>/ready` → 200 with `"ready": true`; `/health` → 200 with `"db": "up"`.
- [ ] The Render deploy log shows `✔ Migrations` and `✔ Indexes` from the pre-deploy command.
- [ ] The worker log shows `artifact storage` with `s3 bucket "<name>"` and a worker heartbeat;
  Monitoring in the dashboard lists the worker.
- [ ] `https://app.<your-domain>/runs` loads directly and after a refresh (SPA routing). The response
  headers include `Content-Security-Policy` with `frame-ancestors 'none'`.
- [ ] Sign in works. In the browser's developer tools, the cookie `__Host-tx_session` exists for
  `api.<your-domain>` (with the Vercel proxy, §5.1: for the dashboard's own address) with `Secure`,
  `HttpOnly` and `SameSite=Lax`.
- [ ] With the Vercel proxy (§5.1): a running run's page updates live, and sign-in works in Safari.
- [ ] Settings → Security → sessions shows your own IP address, not Render's (proxy setting
  correct); the audit log (Settings → Audit) records the same address.
- [ ] A browser task with a screenshot, against a site you own or may automate, shows the screenshot
  on the run page. The object is in the bucket, and the bucket URL itself is not publicly readable.
- [ ] A webhook trigger shows a URL starting with `https://api.<your-domain>/hooks/`, and a signed test
  request starts a run.
- [ ] A scheduled trigger fires on time; Triggers → Upcoming runs shows the scheduler running.

Record the results, then keep [OPERATIONS.md](OPERATIONS.md) at hand: backups, key rotation, upgrades
and scaling apply unchanged.

---

## 9. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Render API: "No open ports detected" | `API_HOST` is not `0.0.0.0`, or `API_PORT` is set to something other than `PORT`. Remove `API_PORT` on Render. |
| Render build: `corepack` cannot enable pnpm | Replace `corepack enable` in the build command with `npm install -g pnpm@10.34.9`. |
| Blueprint: environment group `aivanta-shared` not found | Create the group (exact name) and import `deploy/env/render-api.env` before applying the Blueprint (§4.3). |
| Render deploy stops at pre-deploy | Usually Atlas network access or a wrong `MONGODB_URI`; the log names the problem without printing the URI. The previous version keeps running. |
| `/ready` stays 503 | `checks` in the response say which part is missing (database, migrations or indexes). |
| Sign-in "works" but the next page is signed out | The dashboard and API are not on the same site (§5), or `WEB_ORIGINS` does not match the dashboard address exactly (scheme and host, no trailing slash). |
| Requests fail with "Cross-origin request rejected" | The dashboard's origin is not in `WEB_ORIGINS`. |
| Vercel build: "VITE_API_URL must be set for Vercel builds" | Set `VITE_API_URL` for that environment, or `VITE_API_MODE=mock` for previews. |
| Vercel installs with npm or the wrong pnpm | Set `ENABLE_EXPERIMENTAL_COREPACK=1` and redeploy without the build cache. |
| Screenshots missing: "This file was removed by retention" | The API cannot read the object: check that the bucket settings are only in the group `aivanta-shared` (not overridden on one service) and that the key can read the bucket. |
| Worker restarts during browser tasks | Out of memory: lower `BROWSER_CONCURRENCY` or use a larger plan (§4.2). |
| A push is never deployed | `checksPass` waits for GitHub CI; open the commit's checks on GitHub and fix the failing step, or deploy by hand (§4.4). |
| Folder or website tasks log "Waiting for your PC" | Expected on Render: agent tasks need a worker with OpenCode on your PC (§4.5). |
| Provider calls fail with a decryption error after the move | `TRIGGERX_MASTER_KEY` differs from the key the database's secrets were encrypted with (§2.1). |

Where to look:
- **API logs:** Render → `aivanta-api` → **Logs**. These are JSON lines with a `requestId` that also
  appears in error responses. The deploy's pre-deploy output is under **Events** → the deploy.
- **Worker logs:** Render → `aivanta-worker` → **Logs**. These are JSON lines with `workerId`,
  `runId` and `jobId`. The worker's health port stays inside the container: use the dashboard's
  **Monitoring** page (worker heartbeats, queue, leases) instead.
- **Run history:** every run's log, attempts, tokens and cost are in the dashboard under **Runs**.
- **Secrets never appear in logs:** the database URI, keys, tokens and cookies are redacted.

---

## 10. Environment variable reference

"Group" means the Render environment group `aivanta-shared`, used by both Render services. Every
value marked secret goes only into the group or Vercel's settings, never into a file in the
repository. "Separate per environment" means staging and production need different values.

**Vercel (dashboard).** These are build-time values, compiled into public JavaScript, so none of
them may be secret.

| Variable | Required | Value / where to get it | Secret | Separate per environment |
|---|---|---|---|---|
| `VITE_API_URL` | Yes (live mode) | `https://api.<your-domain>`, the Render API's custom domain; with the Vercel proxy, the dashboard's own address (§5.1) | No | Yes |
| `VITE_API_MODE` | No (default `live`) | `live`; `mock` for previews without an API | No | Yes (previews: `mock`) |
| `ENABLE_EXPERIMENTAL_COREPACK` | Yes | `1` (uses the pnpm version pinned in `package.json`) | No | No |

**Render: both services (group `aivanta-shared`).**

| Variable | Required | Value / where to get it | Secret | Separate per environment |
|---|---|---|---|---|
| `MONGODB_URI` | Yes | Atlas → Connect → Drivers, with the readWrite user (§2) | **Yes** | Yes |
| `MONGODB_DB_NAME` | Yes | `aivanta` (production); e.g. `aivanta_staging` | No | Yes |
| `TRIGGERX_MASTER_KEY` | Yes | `pnpm secrets:generate-key`, or the existing database's key (§2.1) | **Yes** | Yes |
| `TRIGGERX_MASTER_KEY_PREVIOUS` | Only during a key rotation | the old keys, comma-separated | **Yes** | Yes |
| `WEB_ORIGINS` | Yes (API) | `https://app.<your-domain>`, the exact dashboard origin(s) | No | Yes |
| `PUBLIC_API_URL` | Yes (API) | `https://api.<your-domain>` | No | Yes |
| `ARTIFACTS_STORE` | Yes | `s3` | No | No |
| `ARTIFACTS_S3_BUCKET` | Yes | your bucket (§3) | No | Yes (or a separate prefix) |
| `ARTIFACTS_S3_REGION` | Yes | `auto` (R2) or the bucket's region | No | No |
| `ARTIFACTS_S3_ENDPOINT` | Yes | R2: `https://<account-id>.r2.cloudflarestorage.com`; S3: `https://s3.<region>.amazonaws.com` | No | No |
| `ARTIFACTS_S3_ACCESS_KEY_ID` | Yes | the bucket-only key (§3) | **Yes** | Yes |
| `ARTIFACTS_S3_SECRET_ACCESS_KEY` | Yes | the bucket-only key (§3) | **Yes** | Yes |
| `ARTIFACTS_S3_PREFIX` | No | folder inside the bucket | No | Yes if the bucket is shared |
| `ARTIFACTS_S3_FORCE_PATH_STYLE` | No | `true` for MinIO-style services | No | No |
| `METRICS_TOKEN` | No | ≥ 24 random characters; enables the API's `/metrics` for Prometheus | **Yes** | Yes |
| `WORKER_METRICS_TOKEN` | No | ≥ 24 random characters (worker metrics stay inside the container) | **Yes** | Yes |
| `LOG_LEVEL` | No (default `info`) | `debug` … `error` | No | No |

**Render: fixed in `render.yaml`** (do not add them to the group): API `NODE_ENV=production`,
`NODE_VERSION=24.22.3`, `COREPACK_ENABLE_DOWNLOAD_PROMPT=0`, `API_HOST=0.0.0.0`,
`TRUST_PROXY_HOPS=2` (§5.1); worker `APP=worker`, `NODE_ENV=production`, `WORKER_HEALTH_HOST=127.0.0.1`,
`WORKER_CONCURRENCY=4`, `BROWSER_CONCURRENCY=2`. Render sets `PORT` itself; never set `API_PORT`.

**Optional tuning** (defaults are fine), all in the group: session lifetime, sign-in lockout and
rate limits (`SESSION_*`, `LOGIN_*`, `*_RATE_LIMIT_*`), webhook limits (`WEBHOOK_*`),
`SCHEDULE_MIN_INTERVAL_SECONDS`, and the worker's scheduler, lease, retention and browser settings.
Each is listed with its default in [`deploy/env/api.env.example`](../deploy/env/api.env.example) and
[`deploy/env/worker.env.example`](../deploy/env/worker.env.example).

**Not used on Render:** `OPENCODE_*` (agent tasks run on your PC, §4.5), `MONGODB_DNS_SERVERS`
(local DNS workaround), `DB_AUTO_MIGRATE` (ignored for Atlas; the pre-deploy command migrates),
`COOKIE_SECURE` (already on in production) and `BROWSER_HEADLESS=false` (no display).

---

## 11. Staging and production branches

Recommended layout once a staging environment is wanted:

| | Production | Staging |
|---|---|---|
| Git branch | `main` | `staging` |
| Render | this Blueprint, branch `main` | a second Blueprint instance on branch `staging`, with service names such as `aivanta-api-staging`. Copy `render.yaml` and change the names and `fromGroup` |
| Render group | `aivanta-shared` | `aivanta-shared-staging` |
| Atlas | production cluster, database `aivanta` | a separate database (e.g. `aivanta_staging`) and its own readWrite user |
| Master key | its own | its own (never share keys between environments) |
| Bucket | its own bucket or prefix | its own bucket or prefix |
| Vercel | Production environment: `app.<your-domain>`, `VITE_API_URL=https://api.<your-domain>` | Preview environment for branch `staging`: domain `staging.app.<your-domain>`, `VITE_API_URL=https://staging-api.<your-domain>` |

Keep both names under the same domain (§5). Add the staging dashboard origin only to the staging
API's `WEB_ORIGINS`. Promote a change by merging `staging` into `main`, after CI passes and the
staging checks in §8 pass.
