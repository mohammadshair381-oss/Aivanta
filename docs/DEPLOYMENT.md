# Deploying Aivanta

This guide is for the person who installs Aivanta on a server. It covers the MongoDB Atlas
production setup, a single server with Docker Compose, a Windows or Linux server without containers,
TLS, and what to run on every deploy. Day-to-day operation (backups, upgrades, key rotation,
scaling, troubleshooting) is in [OPERATIONS.md](OPERATIONS.md); security settings are explained in
[SECURITY.md](SECURITY.md). For managed platforms instead of your own server (Vercel for the
dashboard, Render for the API and worker, an S3-compatible bucket for artifacts), see
[VERCEL_RENDER_DEPLOYMENT.md](VERCEL_RENDER_DEPLOYMENT.md).

## 1. What you are deploying

| Part | What it is | Listens on | Needs |
|---|---|---|---|
| **API** (`apps/api`) | REST API, inbound webhooks, live run updates | 4000 | MongoDB, the master key, the artifacts folder |
| **Worker** (`apps/worker`) | Scheduler, job execution, browser automation, alerts | 4100 (health only, local) | MongoDB, the master key, the artifacts folder, Chromium |
| **Web app** (`apps/web`) | Static files of the dashboard | 8080 | The public API URL (baked in at build time) |
| **MongoDB Atlas** | The only database | — | A cluster you create in Atlas |

The web app talks to the API over HTTPS; the API and the workers talk only through MongoDB. You can
run several workers (on one or several machines); exactly one of them runs the scheduler at a time,
chosen automatically. The API and the worker must share the **artifacts folder** (browser
screenshots): a Docker volume, or the same folder on one machine.

```
 Browser ──HTTPS──► reverse proxy ──► web (8080)       static dashboard
                         │
 Other systems ─HTTPS────┴─────────► api (4000) ───┐
                                                    ├──► MongoDB Atlas (TLS)
                         worker(s) (4100 local) ───┘
                              └──► AI providers, websites, webhooks, SMTP
```

## 2. Before you start

- Two public names, for example `aivanta.example.com` (web app) and `api.example.com` (API), each
  pointing at your server, so a reverse proxy can get TLS certificates for them.
- A server with at least 2 vCPUs and 4 GB RAM for the API, one worker and the web app (add about
  1 GB per extra browser-capable worker).
- A MongoDB Atlas account (section 3).
- The repository at the release you deploy (`git checkout v1.0.0`).

## 3. MongoDB Atlas for production

Aivanta uses MongoDB Atlas as its only database. Create the production database separately from
development.

1. **Project and cluster.** Create a separate Atlas project for production (for example
   *Aivanta Production*) and a cluster in the region closest to your server. The free M0 tier is
   for development only: it has no backups and shared resources. A dedicated tier (M10 or larger)
   gives cloud backups with point-in-time restore. Check Atlas pricing before you choose a tier.
2. **Database user (least privilege).** Under *Database Access*, add a user with password (or X.509
   / AWS IAM) authentication and the built-in role **readWrite** on the database `aivanta` only.
   Do not use `atlasAdmin` or `readWriteAnyDatabase`. Use a long random password.
3. **Network access.** Under *Network Access*, add only your server's public IP address. Never add
   `0.0.0.0/0`. If your tier supports it, a private endpoint or VPC peering is better.
4. **TLS** is always on in Atlas. Use the `mongodb+srv://` connection string as Atlas gives it;
   never add `tls=false` or `tlsAllowInvalidCertificates`.
5. **Backups.** On a dedicated tier, turn on *Cloud Backup* and *Continuous Cloud Backup*
   (point-in-time restore). Decide how long to keep snapshots. See [OPERATIONS.md](OPERATIONS.md)
   for restoring.
6. **Connection string.** *Connect → Drivers* gives a URI such as
   `mongodb+srv://aivanta:<password>@prod.abcde.mongodb.net/?retryWrites=true&w=majority`. Put it in
   `MONGODB_URI` for both the API and the worker, with `MONGODB_DB_NAME=aivanta`.

Check the connection from your server before going further:

```bash
# source checkout                       # or, with Docker Compose
pnpm db:ping                            docker compose run --rm api node dist/db-tool.main.js ping
```

## 4. Configuration and secrets

Production settings are documented setting by setting in the templates:

| Template | Copy to | Used by |
|---|---|---|
| `deploy/env/api.env.example` | `deploy/env/api.env` (Docker) | API |
| `deploy/env/worker.env.example` | `deploy/env/worker.env` (Docker) | Worker |

Without containers (PM2, Windows services, systemd), the API and the worker read **one** file, the
repository root `.env`: put the settings of both templates into it (each app ignores the other's
keys). Never commit it; Git, Docker builds and the Vercel CLI ignore it.

Fill in at least:

- `MONGODB_URI`, `MONGODB_DB_NAME` (same values in both files).
- `TRIGGERX_MASTER_KEY`: generate it once with `pnpm secrets:generate-key` (any machine with the
  repository) and put **the same value** in both files. Store a copy offline: without it, stored
  provider keys, secrets and browser sessions cannot be decrypted.
- `WEB_ORIGINS` (the web app's exact origin), `PUBLIC_API_URL` (the API's public URL, used in
  webhook links), `TRUST_PROXY_HOPS=1` behind one reverse proxy.
- `METRICS_TOKEN` and `WORKER_METRICS_TOKEN` (24+ random characters) if Prometheus will scrape
  them.

Both apps check their settings at start and stop with a message naming each wrong or missing
value. Never commit these files (they are ignored by git and refused by `pnpm secrets:scan`).

## 5. Option A: one server with Docker Compose

Requires Docker Engine with the Compose plugin on the server.

```bash
git clone <your repository> aivanta && cd aivanta && git checkout v1.0.0
cp deploy/env/api.env.example deploy/env/api.env        # edit: section 4
cp deploy/env/worker.env.example deploy/env/worker.env  # edit: section 4
export TRIGGERX_PUBLIC_API_URL=https://api.example.com  # baked into the web build

docker compose build
docker compose run --rm migrate                          # migrations + indexes
printf '%s' 'a long admin password' > /tmp/admin-pw && \
  docker compose run --rm -T -e BOOTSTRAP_ADMIN_EMAIL=you@example.com -e BOOTSTRAP_ADMIN_NAME="Your Name" \
  api node dist/bootstrap.main.js < /tmp/admin-pw && shred -u /tmp/admin-pw
docker compose up -d
docker compose ps                                        # all services "healthy"
```

- The images run as a non-root user. The worker image contains Chromium (Playwright) and its
  libraries; `shm_size: 1gb` gives Chromium enough shared memory.
- Ports are bound to `127.0.0.1` only: put the reverse proxy (section 8) in front.
- Screenshots live in the `artifacts` volume, shared by the API and the workers.
- More workers: `docker compose up -d --scale worker=3`.
- Logs: `docker compose logs -f api worker` (JSON lines; rotated at 10 MB × 5).

## 6. Option B: Windows server without containers

Nothing below installs software for you; each tool is your choice.

1. Install **Node.js 24** (24.22 or newer) and enable pnpm with `corepack enable`.
2. Get the code and install dependencies (they stay inside the project folder):
   ```powershell
   git clone <your repository> C:\Aivanta; cd C:\Aivanta; git checkout v1.0.0
   pnpm install --frozen-lockfile
   pnpm browsers:install          # Chromium into .cache\ms-playwright
   ```
3. Configure: copy the templates to `apps\api\.env` and `apps\worker\.env` (section 4). Outside a
   container keep `API_HOST=127.0.0.1` and `WORKER_HEALTH_HOST=127.0.0.1`, and set `ARTIFACTS_DIR`
   to the same folder in both (for example `C:\Aivanta\.data\artifacts`).
4. Build the web app with your API URL, then the API and worker:
   ```powershell
   $env:VITE_API_URL="https://api.example.com"; $env:VITE_API_MODE="live"; pnpm build
   ```
   The build also checks that each server bundle starts.
5. Prepare the database and the first admin:
   ```powershell
   pnpm db:migrate              # dry run: review what would change
   pnpm db:migrate -- --apply; pnpm db:indexes
   $env:BOOTSTRAP_ADMIN_EMAIL="you@example.com"; $env:BOOTSTRAP_ADMIN_NAME="Your Name"
   Get-Content .\admin-password.txt | pnpm admin:bootstrap; Remove-Item .\admin-password.txt
   ```
6. Keep the three processes running, with **one** of:
   - **PM2:** `pm2 start deploy/pm2/ecosystem.config.cjs`, then `pm2 save`. PM2 on Windows needs a
     separate helper to start at boot (for example *pm2-installer*). The file restarts crashed
     processes with back-off, recycles a worker above 768 MB, and stops processes gracefully over
     IPC (Windows does not deliver SIGTERM reliably).
   - **Windows services** with a service wrapper such as WinSW or NSSM, one service per process,
     each with the project folder as working directory and automatic restart on failure:
     - API: `node --env-file-if-exists=.env dist\main.js` in `apps\api`
     - Worker: `pnpm worker:supervise` in the project root (restarts after crashes, recycles on
       memory growth, stops gracefully over IPC)
     - Web: `node serve.mjs` in `apps\web` (`WEB_HOST=127.0.0.1`, `WEB_PORT=8080`)
     Run the services under a dedicated low-privilege account that can read the project folder and
     write `.data\`.
7. Put a reverse proxy with TLS in front (section 8).

## 7. Option C: Linux server without containers

The same as Windows, with `pnpm start:api`, `pnpm worker:supervise` and `pnpm start:web` as the three
long-running commands, kept alive by PM2 (`pm2 startup` + `pm2 save`) or one systemd unit each
(`Restart=on-failure`, `User=aivanta`, `WorkingDirectory=/opt/aivanta`, `KillSignal=SIGINT`,
`TimeoutStopSec=45`). On Linux, `pnpm browsers:install` downloads Chromium but not its system
libraries; install them once with your distribution's packages (or `npx playwright install-deps
chromium` as root).

## 8. Reverse proxy and TLS

Any TLS-terminating proxy works. A complete Caddy example (automatic certificates):

```
aivanta.example.com {
  reverse_proxy 127.0.0.1:8080
}

api.example.com {
  reverse_proxy 127.0.0.1:4000 {
    flush_interval -1          # live run updates (server-sent events)
  }
  @metrics path /metrics
  respond @metrics 404         # scrape /metrics from inside the network instead
}
```

- Set `TRUST_PROXY_HOPS=1` so rate limits see the real client address.
- The web app's server (nginx in Docker, `serve.mjs` otherwise) already sends the
  Content-Security-Policy, `X-Frame-Options`, `X-Content-Type-Options` and `Referrer-Policy`
  headers; add HSTS at the proxy (Caddy does by default).
- Keep request bodies limited at the proxy too (the API accepts 1 MB JSON, webhooks 256 KB).

## 9. Every deploy

1. `git fetch && git checkout <new version>` and read the release notes for new settings (compare
   your env files with the templates).
2. Build: `docker compose build` (or `pnpm install --frozen-lockfile && pnpm build`).
3. Migrate and index: `docker compose run --rm migrate` (or review `pnpm db:migrate`, then `pnpm db:migrate -- --apply && pnpm db:indexes`).
   Both are idempotent: run them on every deploy.
4. Restart the API, then the workers one at a time (`docker compose up -d`, or `pm2 reload`). A
   worker that stops finishes its current jobs within `SHUTDOWN_GRACE_MS` and hands the rest back;
   jobs of a worker that is killed are recovered by the others after their lease (30 s).
5. Check: `curl https://api.example.com/ready` answers 200 (database up, migrations current,
   indexes in sync), the dashboard's **Monitoring** page shows every worker online and the
   scheduler ticking.

## 10. After the first deploy

1. Sign in with the bootstrapped admin and turn on two-factor sign-in (**Settings → Security**);
   consider requiring it for everyone.
2. Add an AI provider and press **Test connection**.
3. Create a prompt, a manual trigger, and press **Run now**; the run should succeed.
4. Under **Alerts**, add at least *Worker offline* and *Repeated failures* with a channel that
   reaches you, and press **Send test**.
5. Schedule backups (Atlas, plus `pnpm db:backup` for the artifacts folder; see
   [OPERATIONS.md](OPERATIONS.md)).
