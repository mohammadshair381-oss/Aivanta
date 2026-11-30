#!/usr/bin/env node
// Phase gate: boundary check → secret scan → formatting → lint → typecheck → tests → build → E2E.
// Stops at the first failing step and exits non-zero.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Fixed, trusted script names only — run through the shell so `pnpm` resolves on every platform.
const steps = [
  ['Boundary check', 'pnpm run check:boundaries'],
  ['Secret scan', 'pnpm run secrets:scan'],
  ['Formatting', 'pnpm run format:check'],
  ['Lint', 'pnpm run lint'],
  ['Typecheck', 'pnpm run typecheck'],
  ['Tests', 'pnpm run test'],
  ['Build', 'pnpm run build'],
  ['E2E', 'pnpm run test:e2e'],
];

const started = Date.now();
for (const [label, command] of steps) {
  console.log(`\n━━ verify: ${label} ━━`);
  const result = spawnSync(command, { cwd: root, stdio: 'inherit', shell: true });
  if (result.status !== 0) {
    console.error(`\n✖ verify failed at step: ${label}`);
    process.exit(result.status ?? 1);
  }
}
console.log(`\n✔ verify passed (${((Date.now() - started) / 1000).toFixed(1)}s)`);
