#!/usr/bin/env node
// `pnpm browsers:install` (P9-01): download Chromium for browser automation into
// .cache/ms-playwright inside the project. Nothing is written to the user profile, and nothing
// system-wide is installed (no `--with-deps`).
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureProjectNode, needsProjectNode } from './node-runtime.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'apps', 'worker', 'package.json'));
const cli = path.join(path.dirname(require.resolve('playwright/package.json')), 'cli.js');
const browsersPath = path.join(root, '.cache', 'ms-playwright');

let nodeExe = process.execPath;
if (needsProjectNode()) nodeExe = path.join(await ensureProjectNode(), 'node.exe');

console.log(`Installing Chromium into ${path.relative(root, browsersPath)} …`);
const child = spawn(nodeExe, [cli, 'install', 'chromium'], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsersPath },
});
child.on('exit', (code) => process.exit(code ?? 1));
