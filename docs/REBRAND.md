# Rebrand: TriggerX → Aivanta

- **Date:** 2026-12-01
- **Version:** 1.0.0. The rename changes no behaviour, API route, database schema or stored data.
- **New identity:** **Aivanta**, an AI automation and orchestration platform. Tagline: *Your AI. Your
  workflows. Your schedule. Automatically.*
- **History:** the product was built and released as TriggerX (Phases 1–12, local tag `v1.0.0`). The
  tag, the commits and the phase records in [PROGRESS.md](PROGRESS.md) and
  [DECISIONS.md](DECISIONS.md) keep the old name as history.

## 1. What changed

| Area | Now |
|---|---|
| Name and identity | "Aivanta" in the dashboard (sidebar, sign-in and sign-up, page titles, empty states, help text, notifications), with a new logo mark (an "A" drawn as three connected nodes) and an SVG favicon that follows the browser's light/dark setting |
| Documentation | README, CLAUDE.md, user guide, deployment, operations, security, reliability and handoff guides, roadmap title, `.env.example` files, OpenAPI title (`docs/api/openapi.json`) |
| Workspace packages | `@triggerx/*` → `@aivanta/*`; root package `aivanta`. They are private and never published, so only imports, `pnpm --filter` commands, tsup `noExternal`, the boundary check, CI and Dockerfiles changed |
| Deployment files | Compose project `aivanta` and images `aivanta-api`, `aivanta-worker`, `aivanta-web` (tag 1.0.0); PM2 processes `aivanta-api`, `aivanta-worker`, `aivanta-web`; the production database in the templates is `aivanta`; example domain `aivanta.example.com` |
| Labels seen by other systems | MongoDB `appName` (`aivanta-api`, `aivanta-worker-<id>`, `aivanta-cli`, `aivanta-db-tool`, `aivanta-bootstrap`); User-Agent of outbound requests (`Aivanta-Webhook/1.0`, `Aivanta-Workflow/1.0`, `Aivanta-Notifier`); email alert subjects (`[Aivanta] …`); the app name sent to OpenRouter (`X-Title: Aivanta`); the issuer in new 2FA enrolments (`Aivanta`) |
| Downloaded files | `aivanta-audit-<date>.csv`, `aivanta-prompts-<date>.json`, `aivanta-recovery-codes.txt` |

## 2. Identifiers that keep the TriggerX name

Each of these is read by something outside the code: existing env files, stored data, people's
browsers, external senders, dashboards or exported files. Renaming one would break an existing
installation or integration without a migration, so they keep the TriggerX name. Code comments at each
definition point to this page.

| Identifier | Where | Why it is kept | What a rename would need |
|---|---|---|---|
| `TRIGGERX_MASTER_KEY`, `TRIGGERX_MASTER_KEY_PREVIOUS` | API, worker and CLI env | Every existing `.env`, deployment env file and secret store sets these names; without the key, stored secrets cannot be decrypted | Read both names for at least one release and warn on the old one |
| `TRIGGERX_PUBLIC_API_URL` | `docker-compose.yml` (build-time) | Kept with the other `TRIGGERX_*` variables so the rule stays simple: no environment variable was renamed | As above |
| `triggerx_dev` (default `MONGODB_DB_NAME`) | API, worker, db CLI | Existing development data lives in that database. A new default would silently point an unchanged setup at an empty database | Set `MONGODB_DB_NAME` explicitly, then change the default |
| `X-TriggerX-Signature`, `X-TriggerX-Timestamp` | Inbound webhook signatures (`packages/core`), shown in the trigger's webhook panel | External systems already sign requests with these headers | Accept both header names, then announce the change to every sender |
| `triggerx_` metric prefix | `/metrics` on the API and worker (Prometheus) | Dashboards, recording rules and alert rules query these series | Expose both names for a while, or relabel in Prometheus |
| `triggerx.prompts`, `triggerx.workflow` | Prompt and workflow export files; the API contracts | Files exported before the rename must keep importing, and the format name is part of the API schema | Accept both on import, then emit the new name |
| `triggerx-backup/1` | Backup manifest (`pnpm db:backup` / `db:restore`) | Existing backups must stay restorable | Accept both on restore |
| `source: 'triggerx'` | Body of generic webhook notifications | Receivers may route or filter on it | Versioned payload change, announced to receivers |
| `tx_session`, `__Host-tx_session` | Session cookie | Renaming signs everyone out | Accept both for one session lifetime |
| `tx_pat_` | API token prefix; redaction and the secret scan | Tokens already issued carry it, and scanners match it | Issue new prefix, accept both |
| `triggerx-theme`, `triggerx:mock-scenario` | Browser storage keys in the web app | Browsers already hold each person's theme under the first; the second is a test flag named alongside it | Read the old key once and copy it |
| `product: 'TriggerX'` in the `systemInfo` document | Written by migration `0001` | Applied migrations are never edited, and the value is not shown anywhere | A new migration, only if it is ever displayed |
| `D:\Projects\TriggerX` | Local repository folder | Renaming the working folder is the owner's choice (see §4) | Move the folder and update the paths in CLAUDE.md |

## 3. Upgrading an installation that ran as TriggerX

Nothing was deployed under the old name, so this is for any copy that was started locally or set up
from the earlier files.

- **Database and env:** nothing to migrate. Keep your `MONGODB_DB_NAME` and `TRIGGERX_*` values as
  they are. The templates now suggest `aivanta` as the production database name only for new
  installations.
- **Developers:** run `pnpm install` after pulling so `node_modules/@aivanta/*` links exist; use
  `--filter @aivanta/<app>` in Turborepo and pnpm commands.
- **2FA:** authenticator apps keep showing "TriggerX" for existing enrolments. Codes keep working
  (the secret did not change). Rename the entry in the app, or turn 2FA off and on again.
- **Email alerts:** subjects now start with `[Aivanta]`; update mail filters that match `[TriggerX]`.
- **Outbound requests:** receivers that allow-list the User-Agent must accept `Aivanta-Webhook/1.0`,
  `Aivanta-Workflow/1.0` and `Aivanta-Notifier`. Notification bodies still carry
  `source: 'triggerx'`.
- **MongoDB Atlas:** connections now show `appName` `aivanta-*` in logs and the profiler.
- **PM2:** if the old process file was started, run `pm2 delete triggerx-api triggerx-worker
  triggerx-web`, start `deploy/pm2/ecosystem.config.cjs` again, then `pm2 save`.
- **Docker Compose:** the project is now `aivanta`. Stop an old project with
  `docker compose -p triggerx down` first. The artifacts volume is named per project
  (`triggerx_artifacts` → `aivanta_artifacts`); copy its contents across if you need old screenshots.
- **Prometheus:** metric names are unchanged. The example scrape jobs are now `aivanta-api` and
  `aivanta-worker`; keep your existing `job_name`s if your dashboards filter on them.
- **Exports and backups** made before the rename import and restore unchanged.

## 4. Manual steps outside this repository

These need the owner and, where they touch accounts or money, explicit approval. None were done.

- **Name clearance:** check that "Aivanta" is free to use (trademarks, company names) in your markets.
  This rename did not check it.
- **Domain and DNS:** register a domain and point the web app and API at the server. The docs use
  `aivanta.example.com` and `api.example.com` as placeholders.
- **GitHub:** the repository keeps its current name. Renaming it is optional; GitHub redirects the old
  URL, but update local remotes with `git remote set-url`.
- **Local folder:** `D:\Projects\TriggerX` can stay. If you move it, update the paths in CLAUDE.md.
- **MongoDB Atlas:** for a new production setup, name the project, database (`aivanta`) and database
  user after Aivanta. Existing ones can keep their names.
- **Release tag:** `v1.0.0` stays on the TriggerX release commit. If you want a tag on the renamed
  build, choose a name (for example `v1.0.1`) and create it locally.
- **Container registry:** none is configured. Push images under the `aivanta-*` names when you pick
  one.

## 5. Verification

The rename was verified with the full gate (`pnpm verify`: boundaries, secret scan, formatting, lint,
typecheck, unit and integration tests, production build with bundle and start checks, E2E), `pnpm
coverage`, the regenerated OpenAPI reference, a repository search for leftover branding, and new UI
screenshots in light and dark at 1280 px and 375 px (`docs/screenshots/aivanta-rebrand/`). The
results are in [PROGRESS.md](PROGRESS.md) under "Rebrand".
