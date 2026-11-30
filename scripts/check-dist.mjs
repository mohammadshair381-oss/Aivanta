#!/usr/bin/env node
// Post-build smoke check (P12-01): start an app's production bundle with a database address that
// cannot answer. A healthy bundle loads every module, validates its config and stops with its own
// "database unavailable" error; a broken bundle (e.g. a CommonJS dependency inlined into the ESM
// output) crashes earlier with a module error. Usage: node scripts/check-dist.mjs <api|worker>
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = process.argv[2];
if (app !== 'api' && app !== 'worker') {
  console.error('Usage: node scripts/check-dist.mjs <api|worker>');
  process.exit(2);
}
const entry = path.join(root, 'apps', app, 'dist', 'main.js');
if (!existsSync(entry)) {
  console.error(`✖ check-dist: ${entry} does not exist; build first`);
  process.exit(1);
}

const result = spawnSync(process.execPath, [entry], {
  cwd: path.join(root, 'apps', app),
  encoding: 'utf8',
  timeout: 60_000,
  env: {
    PATH: process.env.PATH,
    SYSTEMROOT: process.env.SYSTEMROOT,
    NODE_ENV: 'test',
    // Nothing listens on port 1: the app must get as far as connecting, then give up quickly.
    MONGODB_URI: 'mongodb://127.0.0.1:1/check',
    MONGODB_DB_NAME: 'check_dist',
    MONGODB_CONNECT_RETRIES: '1',
    MONGODB_SERVER_SELECTION_TIMEOUT_MS: '500',
    API_PORT: '0',
    WORKER_HEALTH_PORT: '0',
    LOG_LEVEL: 'error',
  },
});
const output = `${result.stdout}\n${result.stderr}`;
const broken =
  /Dynamic require|Cannot find (module|package)|ERR_MODULE_NOT_FOUND|SyntaxError|ReferenceError/.test(output);
const reachedDatabase = /database unavailable/i.test(output);
if (broken || !reachedDatabase) {
  console.error(`✖ check-dist: apps/${app}/dist/main.js did not start cleanly:\n${output.slice(-3_000)}`);
  process.exit(1);
}
console.log(`✔ check-dist: apps/${app} bundle loads and validates its config`);
