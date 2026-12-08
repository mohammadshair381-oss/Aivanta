# OpenCode agent runtime for Aivanta agent tasks (ADR-039). Built and started on this machine by
# `pnpm opencode:start` (scripts/opencode.mjs), which runs it unprivileged, read-only, with resource
# limits, its port published on 127.0.0.1 only, and a single host folder mounted at /workspace.
# Not part of the hosted deployment.
FROM node:24-bookworm-slim

ARG OPENCODE_VERSION=2.4.2

# git: OpenCode's file snapshots; ripgrep: its search tools (so it downloads nothing at runtime).
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git ripgrep \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g --no-fund --no-audit "@opencode/cli@${OPENCODE_VERSION}" \
  && npm cache clean --force \
  && useradd --uid 10001 --create-home --shell /usr/sbin/nologin agent \
  && mkdir -p /workspace \
  && chown agent:agent /workspace

# OpenCode keeps its data under XDG folders in the home directory (a tmpfs at runtime).
# Project config in the workspace is ignored, so a file the agent writes cannot change its rules.
ENV HOME=/home/agent \
    XDG_DATA_HOME=/home/agent/.local/share \
    XDG_CONFIG_HOME=/home/agent/.config \
    XDG_CACHE_HOME=/home/agent/.cache \
    XDG_STATE_HOME=/home/agent/.local/state \
    TMPDIR=/tmp \
    OPENCODE_DISABLE_AUTOUPDATE=1 \
    OPENCODE_DISABLE_PROJECT_CONFIG=1 \
    OPENCODE_DISABLE_CLAUDE_CODE=1

USER agent
WORKDIR /workspace
EXPOSE 4096
CMD ["opencode", "serve", "--hostname", "0.0.0.0", "--port", "4096"]
