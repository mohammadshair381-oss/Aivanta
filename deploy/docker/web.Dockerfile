# syntax=docker/dockerfile:1.7
# Image for the TriggerX web app (P12-02): the static production build served by nginx with the
# security headers and Content-Security-Policy from deploy/docker/nginx.conf.template.
#   docker build -f deploy/docker/web.Dockerfile --build-arg VITE_API_URL=https://api.example.com -t triggerx-web .
# VITE_API_URL is baked into the build; API_ORIGIN (runtime env) must name the same origin for the CSP.

ARG NODE_IMAGE=node:24.22.3-bookworm-slim

FROM ${NODE_IMAGE} AS build
ARG VITE_API_URL
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=1 VITE_API_MODE=live VITE_API_URL=${VITE_API_URL}
RUN corepack enable && corepack prepare pnpm@10.34.9 --activate
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY apps/web/package.json apps/web/
COPY packages/config/package.json packages/config/
COPY packages/core/package.json packages/core/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=cache,id=pnpm,target=/repo/.pnpm-store \
    pnpm install --frozen-lockfile --filter "@triggerx/web..." --config.store-dir=/repo/.pnpm-store
COPY . .
RUN test -n "$VITE_API_URL" || (echo "Set --build-arg VITE_API_URL" && exit 1)
RUN pnpm --filter @triggerx/web run build

FROM nginx:1.28.0-alpine AS web
COPY deploy/docker/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
ENV PORT=8080
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:8080/ >/dev/null || exit 1
