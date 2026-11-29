#!/usr/bin/env node
// `pnpm soak` (P8-16): runs apps/worker/soak/run.ts (TypeScript, through tsx) on the project's
// Node runtime. SOAK_MINUTES sets the length (default 60); the report goes to docs/reports/.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureProjectNode, needsProjectNode, withPathPrefix } from './node-runtime.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workerDir = path.join(root, 'apps', 'worker');
const require = createRequire(path.join(workerDir, 'package.json'));
const tsxCli = path.join(path.dirname(require.resolve('tsx/package.json')), 'dist', 'cli.mjs');

let env = { ...process.env, MONGOMS_DOWNLOAD_DIR: path.join(root, '.cache', 'mongodb-binaries') };
let nodeExe = process.execPath;
if (needsProjectNode()) {
  const dir = await ensureProjectNode();
  env = withPathPrefix(env, dir);
  nodeExe = path.join(dir, 'node.exe');
}
const child = spawn(nodeExe, [tsxCli, path.join(workerDir, 'soak', 'run.ts')], {
  cwd: workerDir,
  env,
  stdio: 'inherit',
});
child.on('exit', (code) => process.exit(code ?? 1));
