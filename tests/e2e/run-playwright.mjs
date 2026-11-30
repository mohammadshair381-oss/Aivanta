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

// `--cross-browser` (ours, not Playwright's) adds the Firefox and WebKit projects (P12-08).
const args = process.argv.slice(2);
const crossBrowser = args.includes('--cross-browser');
const child = spawn(process.execPath, [cli, ...args.filter((a) => a !== '--cross-browser')], {
  cwd: here,
  stdio: 'inherit',
  env: {
    ...process.env,
    PLAYWRIGHT_BROWSERS_PATH: path.join(root, '.cache', 'ms-playwright'),
    ...(crossBrowser ? { E2E_CROSS_BROWSER: '1' } : {}),
  },
});
child.on('exit', (code) => process.exit(code ?? 1));
