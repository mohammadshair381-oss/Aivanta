// `pnpm coverage`: line coverage per package against the CLAUDE.md §3.4 targets
// (≥ 80 % for packages/* and the worker's engine and scheduler, ≥ 70 % for apps/api). Fails
// when any target is missed.
// Runs on the same project-local Node runtime as the other scripts (scripts/turbo.mjs).
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureProjectNode, needsProjectNode, withPathPrefix } from './node-runtime.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TARGETS = [
  ['packages/core', 80],
  ['packages/shared', 80],
  ['packages/providers', 80],
  ['packages/db', 80],
  ['packages/queue', 80],
  ['apps/api', 70],
  // The worker's process entry is exercised by a process test (separate Node process); the
  // target covers its scheduling and execution engine, including workflows.
  ['apps/worker', 80, 'src/{scheduler,engine,workflows}/**'],
];

let env = { ...process.env, MONGOMS_DOWNLOAD_DIR: path.join(root, '.cache', 'mongodb-binaries') };
let nodeExe = process.execPath;
if (needsProjectNode()) {
  const dir = await ensureProjectNode();
  env = withPathPrefix(env, dir);
  nodeExe = path.join(dir, 'node.exe');
}
/** Each workspace's own vitest CLI (no shell, so arguments are passed exactly). */
const vitestCli = (dir) =>
  path.join(
    path.dirname(createRequire(path.join(root, dir, 'package.json')).resolve('vitest/package.json')),
    'vitest.mjs',
  );
const failures = [];
for (const [dir, target, include = 'src/**'] of TARGETS) {
  const result = spawnSync(
    nodeExe,
    [
      vitestCli(dir),
      'run',
      '--coverage',
      '--coverage.provider=v8',
      `--coverage.include=${include}`,
      '--coverage.exclude=src/**/*.test.ts',
      '--coverage.exclude=src/**/testing/**',
      '--coverage.exclude=src/**/test-fixtures.ts',
      '--coverage.exclude=src/cli/**',
      '--coverage.reporter=text-summary',
      `--coverage.reportsDirectory=${path.join(root, '.cache', 'coverage', dir.replace('/', '-'))}`,
    ],
    { cwd: path.join(root, dir), env, encoding: 'utf8' },
  );
  const output = `${result.stdout}\n${result.stderr}`.replace(/\u001b\[[0-9;]*m/g, '');
  const lines = /Lines\s*:\s*([\d.]+)%/.exec(output)?.[1];
  if (result.status !== 0 || lines === undefined) {
    console.error(`✖ ${dir}: tests failed or no coverage summary\n${output.slice(-2000)}`);
    failures.push(dir);
    continue;
  }
  const ok = Number(lines) >= target;
  console.log(`${ok ? '✔' : '✖'} ${dir}: ${lines}% lines (target ${target}%)`);
  if (!ok) failures.push(dir);
}
if (failures.length) {
  console.error(`Coverage below target or failed: ${failures.join(', ')}`);
  process.exitCode = 1;
}
