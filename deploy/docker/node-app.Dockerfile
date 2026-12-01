# syntax=docker/dockerfile:1.7
# Image for the Aivanta API and worker (P12-02). Build from the repository root:
#   docker build -f deploy/docker/node-app.Dockerfile --build-arg APP=api    -t aivanta-api .
#   docker build -f deploy/docker/node-app.Dockerfile --build-arg APP=worker -t aivanta-worker .
# The worker target adds Chromium for browser tasks (Playwright, same version as the worker).
# No database runs in a container: MONGODB_URI points at MongoDB Atlas (see docs/DEPLOYMENT.md).
# The worker is the last stage, so a build without --target (as on Render, which builds the final
# stage and passes the service's APP variable as a build argument) produces the worker image.

ARG NODE_IMAGE=node:24.22.3-bookworm-slim
ARG APP=worker

FROM ${NODE_IMAGE} AS build
ARG APP
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=1 TURBO_TELEMETRY_DISABLED=1
RUN corepack enable && corepack prepare pnpm@10.34.9 --activate
WORKDIR /repo
# Manifests first, so dependency installation is cached between source changes.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/config/package.json packages/config/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/providers/package.json packages/providers/
COPY packages/queue/package.json packages/queue/
COPY packages/shared/package.json packages/shared/
COPY tests/e2e/package.json tests/e2e/
RUN --mount=type=cache,id=pnpm,target=/repo/.pnpm-store \
    pnpm install --frozen-lockfile --filter "@aivanta/${APP}..." --config.store-dir=/repo/.pnpm-store
COPY . .
# Builds the bundle and runs its smoke check (scripts/check-dist.mjs).
RUN pnpm --filter "@aivanta/${APP}" run build
RUN --mount=type=cache,id=pnpm,target=/repo/.pnpm-store \
    pnpm --filter "@aivanta/${APP}" deploy --prod --legacy /out --config.store-dir=/repo/.pnpm-store

FROM ${NODE_IMAGE} AS runtime-base
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out/package.json ./package.json
COPY --from=build --chown=node:node /out/node_modules ./node_modules
COPY --from=build --chown=node:node /out/dist ./dist
RUN mkdir -p /data/artifacts && chown -R node:node /data

FROM runtime-base AS api
ARG APP
RUN [ "$APP" = "api" ] || { echo "The api target needs --build-arg APP=api (got APP=$APP)" >&2; exit 1; }
ENV API_HOST=0.0.0.0 API_PORT=4000 ARTIFACTS_DIR=/data/artifacts
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.API_PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/main.js"]

FROM runtime-base AS worker
ARG APP
RUN [ "$APP" = "worker" ] || { echo "The worker target needs APP=worker (got APP=$APP)" >&2; exit 1; }
ENV WORKER_HEALTH_HOST=0.0.0.0 WORKER_HEALTH_PORT=4100 ARTIFACTS_DIR=/data/artifacts \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
# Chromium and the system libraries it needs, at the Playwright version the worker uses.
RUN node node_modules/playwright/cli.js install --with-deps chromium && chmod -R a+rX /ms-playwright
USER node
EXPOSE 4100
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.WORKER_HEALTH_PORT||4100)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/main.js"]
