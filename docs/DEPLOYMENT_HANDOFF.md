# Deployment handoff (P12-14)

Aivanta v1.0.0 is **ready to deploy, but has not been deployed**. Nothing has been bought, no
account or cluster has been created, and nothing has been pushed to a remote. Each step below that
costs money or touches an external account happens only after the owner approves it.

## 1. Choose a target

| Option | What runs where | Good for | Effort |
|---|---|---|---|
| **A. One Linux VPS + Docker Compose** (recommended) | API, worker(s) and web app in containers on one server; MongoDB Atlas | A team using Aivanta daily; simplest upgrades and restarts | Low: `docker compose` (docs/DEPLOYMENT.md §5) |
| **B. One Windows server, no containers** | Node.js processes under PM2 or Windows services; Atlas | An existing Windows host | Medium: service wrappers, Chromium already bundled by `pnpm browsers:install` (§6) |
| **C. One Linux server, no containers** | PM2 or systemd units; Atlas | Hosts where Docker is not allowed | Medium (§7) |
| **D. Managed platforms** | Dashboard on Vercel, API and worker on Render, Atlas, private S3-compatible bucket (R2/S3) for screenshots | No server to maintain; separate scaling of API and worker | Low–medium: [VERCEL_RENDER_DEPLOYMENT.md](VERCEL_RENDER_DEPLOYMENT.md). Needs a domain you own for both apps, paid Render plans and a bucket; check current pricing |

Sizing: 2 vCPU / 4 GB RAM is the minimum for API + one worker + web app; 4 vCPU / 8 GB leaves room
for browser tasks (Chromium) and a second worker. Add workers (same or another machine) for more
throughput; the scheduler stays single-leader automatically.

## 2. Expected monthly costs (estimates — confirm on the providers' pricing pages before ordering)

| Item | Choice | Approximate cost |
|---|---|---|
| MongoDB Atlas | **M0 (free)** for a trial — no backups, shared resources | $0 |
| MongoDB Atlas | **M10** (2 vCPU, 2 GB RAM, 10 GB+ storage, cloud backups) — recommended minimum for production | About $0.08 per hour on AWS N. Virginia ≈ $57/month; other clouds and regions cost more ([MongoDB pricing](https://www.mongodb.com/pricing)) |
| Atlas backups | Snapshots and point-in-time restore on M10+ | Small extra charge per GB stored (shown in Atlas) |
| VPS | 4 vCPU / 8 GB, e.g. a budget European host | Roughly €8–25/month; several hosts raised prices in 2026 ([example: Hetzner CX plans](https://www.hetzner.com/cloud)) |
| Domain | One domain with two names (web, api) | About $10–20/year |
| TLS certificates | Let's Encrypt through Caddy or Traefik | $0 |
| AI providers | Usage-based (your own keys) | Depends on use; Aivanta shows estimated cost per run, per model and per day, and the *daily cost* alert caps surprises |
| Email (optional) | Any SMTP relay for alerts and workflow email | Often free at low volume |

## 3. Accounts the owner needs (none were created)

- [ ] MongoDB Atlas organisation and a **production project** (separate from development).
- [ ] A VPS or server provider account (option A or C), or access to the Windows host (option B).
- [ ] A domain and DNS access (two `A` records: web and api).
- [ ] AI provider accounts and API keys (OpenAI, Anthropic, Google, OpenRouter, or a local
      OpenAI-compatible server).
- [ ] Optional: an SMTP relay; a Slack/Discord webhook for alerts; a Git remote for your copy of the
      code (pushing needs the owner's approval).

## 4. Atlas production configuration

- [ ] Cluster M10 or larger in the region closest to the server; Cloud Backup + point-in-time restore on.
- [ ] Database user with **readWrite on `aivanta` only**; long random password (or X.509 / AWS IAM).
- [ ] Network Access: **only the server's public IP** (no `0.0.0.0/0`); private endpoint if available.
- [ ] TLS: keep the `mongodb+srv://` URI as given (TLS is always on).
- [ ] Optional: database auditing; alerts in Atlas for disk and connections.

Full walkthrough: [DEPLOYMENT.md](DEPLOYMENT.md) §3.

## 5. Step-by-step plan (after approval)

1. **Approve** the target (A, B or C), the Atlas tier and the server size.
2. Owner creates the Atlas project, cluster, database user and IP access entry; shares the
   connection string securely (not in chat history or git).
3. Owner orders the server and points DNS at it.
4. On the server: install Docker (option A) or Node.js 24 (B/C); clone the repository at `v1.0.0`.
5. Generate the master key (`pnpm secrets:generate-key`), fill `deploy/env/api.env` and
   `deploy/env/worker.env` from the templates; store the key offline.
6. Build; run migrations and indexes (`docker compose run --rm migrate`); bootstrap the first admin.
7. Start the services; put Caddy (or another TLS proxy) in front; check `/ready`, the Monitoring page
   and a Mock-provider test run.
8. Sign in, turn on two-factor sign-in (consider requiring it), add the real AI providers, set up
   the *Worker offline*, *Repeated failures* and *Daily cost* alerts with a channel, send a test.
9. Schedule backups: Atlas snapshots plus a daily `pnpm db:backup` for the artifacts folder, copied
   off the server.
10. Optional: run `pnpm perf` and a short `pnpm soak:final` against the **production** database
    only if the owner approves load against Atlas (decision D3); otherwise rely on the local results
    in `docs/reports/`.

## 6. Open decisions before go-live

| ID | Decision | Default if not decided |
|---|---|---|
| D2 | Atlas development database for live checks (`pnpm db:ping` against Atlas) | Checks stay "pending Atlas"; the app is fully tested on the local replica set |
| D3 | Load/soak against Atlas | Not run; local soak and performance results apply |
| D5 | Upgrade the development machine's system Node.js to 24.22+ | Project scripts keep using the project-local Node 24.22.3 |
| — | Docker verification of the images | Dockerfiles and compose are written and reviewed but not built here (Docker is not installed on this machine; installing it needs approval) |
