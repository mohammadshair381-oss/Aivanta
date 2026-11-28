#!/usr/bin/env node
// Runs the Playwright CLI with browsers stored inside the project (.cache/ms-playwright),
// so neither `install` nor `test` ever touches the user profile (CLAUDE.md §2.9).
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const require = createRequire(import.meta.url);
const cli = path.join(path.dirname(require.resolve('@playwright/test/package.json')), 'cli.js');

const child = spawn(process.execPath, [cli, ...process.argv.slice(2)], {
  cwd: here,
  stdio: 'inherit',
  env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: path.join(root, '.cache', 'ms-playwright') },
});
child.on('exit', (code) => process.exit(code ?? 1));
