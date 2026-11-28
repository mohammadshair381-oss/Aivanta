#!/usr/bin/env node
// Runs Turborepo with telemetry disabled and all caches kept inside the project (CLAUDE.md §2.9).
// On Windows hosts with Node < 24.22, tasks run on the pinned project runtime (ADR-013).
// Usage: node scripts/turbo.mjs run <task> [...args]
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PINNED_NODE_VERSION, ensureProjectNode, needsProjectNode, withPathPrefix } from './node-runtime.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

// The `turbo` npm package exposes its launcher as bin/turbo.
const turboBin = path.join(path.dirname(require.resolve('turbo/package.json')), 'bin', 'turbo');

let env = {
  ...process.env,
  TURBO_TELEMETRY_DISABLED: '1',
  DO_NOT_TRACK: '1',
  TURBO_NO_UPDATE_NOTIFIER: '1',
  MONGOMS_DOWNLOAD_DIR: path.join(root, '.cache', 'mongodb-binaries'),
  PLAYWRIGHT_BROWSERS_PATH: path.join(root, '.cache', 'ms-playwright'),
};
let nodeExe = process.execPath;

if (needsProjectNode()) {
  const dir = await ensureProjectNode();
  env = withPathPrefix(env, dir);
  nodeExe = path.join(dir, 'node.exe');
  console.log(
    `ℹ System Node ${process.versions.node} is affected by a known native crash; ` +
      `running tasks on project-local Node ${PINNED_NODE_VERSION} (see docs/DECISIONS.md ADR-013).`,
  );
}

const child = spawn(nodeExe, [turboBin, ...process.argv.slice(2)], { cwd: root, env, stdio: 'inherit' });

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 1);
});
