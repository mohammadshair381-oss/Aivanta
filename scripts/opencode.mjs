#!/usr/bin/env node
// `pnpm opencode:<start|stop|status|logs|build>` (ADR-039, ADR-040): the OpenCode agent runtime for
// Aivanta agent tasks. OPENCODE_RUNTIME picks where it runs:
//   native (default) — the installed OpenCode on this Windows machine (scripts/opencode/native.mjs)
//   docker           — its own container, only the workspace mounted (scripts/opencode/docker.mjs)
import { fail, runtimeOf, settings } from './opencode/common.mjs';

const runtime = runtimeOf(settings());
const backend =
  runtime === 'docker' ? await import('./opencode/docker.mjs') : await import('./opencode/native.mjs');
const commands = {
  start: backend.start,
  stop: backend.stop,
  status: backend.status,
  logs: backend.logs,
  build: backend.build,
};
const command = commands[process.argv[2] ?? ''];
if (!command) fail(`Usage: node scripts/opencode.mjs <${Object.keys(commands).join('|')}>`);
await command();
