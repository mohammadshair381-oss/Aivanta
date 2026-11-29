#!/usr/bin/env node
// `pnpm test`: every package's unit and integration tests, in three groups so the heavy suites do
// not starve each other's timeouts:
//   1. libraries and the API (database-backed, run four packages at a time),
//   2. the web UI (jsdom + user-event, CPU-bound),
//   3. the worker (multi-process engine tests and headless Chromium).
// Extra arguments are passed to every Turborepo run (e.g. --force).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const turbo = path.join(root, 'scripts', 'turbo.mjs');
const extra = process.argv.slice(2);
const groups = [
  ['--concurrency=4', '--filter=!@triggerx/web', '--filter=!@triggerx/worker'],
  ['--filter=@triggerx/web'],
  ['--filter=@triggerx/worker'],
];
for (const filters of groups) {
  const result = spawnSync(process.execPath, [turbo, 'run', 'test', ...filters, ...extra], {
    cwd: root,
    stdio: 'inherit',
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
