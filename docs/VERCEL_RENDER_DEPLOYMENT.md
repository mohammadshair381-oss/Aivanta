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
Atlas, a domain registrar and a storage provider. Render and Vercel deploy from a Git repository, so
the code must be pushed to GitHub (or GitLab/Bitbucket) first. None of this has been done; each step
is yours to approve. Nothing here is verified against the real services until you complete §8.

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
- **Proxies.** `TRUST_PROXY_HOPS=1`: Render's proxy appends the visitor's address to
  `X-Forwarded-For` without removing what the client sent, so exactly one hop is trusted. Rate limits,
  sign-in lockouts and the audit log then see real client addresses, and a client cannot spoof one.
  Never set it higher than the number of proxies actually in front of the API.

API environment variables:

| Name | Value | Where |
|---|---|---|
| `NODE_ENV` | `production` | `render.yaml` |
| `NODE_VERSION` | `24.22.3` | `render.yaml` |
| `COREPACK_ENABLE_DOWNLOAD_PROMPT` | `0` | `render.yaml` |
| `API_HOST` | `0.0.0.0` | `render.yaml` |
| `TRUST_PROXY_HOPS` | `1` | `render.yaml` |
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
  `api.<your-domain>` with `Secure`, `HttpOnly` and `SameSite=Lax`.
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
