#!/usr/bin/env node
// `pnpm perf` (P12-10): runs tests/e2e/perf/run.ts (through tsx) on the project's Node runtime.
// Build first (`pnpm build`); PERF_SECONDS and PERF_VUS change the load (defaults 60 s, 50 users).
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureProjectNode, needsProjectNode, withPathPrefix } from './node-runtime.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const e2eDir = path.join(root, 'tests', 'e2e');
const require = createRequire(path.join(e2eDir, 'package.json'));
const tsxCli = path.join(path.dirname(require.resolve('tsx/package.json')), 'dist', 'cli.mjs');

let env = {
  ...process.env,
  MONGOMS_DOWNLOAD_DIR: path.join(root, '.cache', 'mongodb-binaries'),
  PLAYWRIGHT_BROWSERS_PATH: path.join(root, '.cache', 'ms-playwright'),
};
let nodeExe = process.execPath;
if (needsProjectNode()) {
  const dir = await ensureProjectNode();
  env = withPathPrefix(env, dir);
  nodeExe = path.join(dir, 'node.exe');
}
const child = spawn(nodeExe, [tsxCli, path.join(e2eDir, 'perf', 'run.ts')], {
  cwd: e2eDir,
  env,
  stdio: 'inherit',
});
child.on('exit', (code) => process.exit(code ?? 1));
