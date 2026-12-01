#!/usr/bin/env node
// `pnpm worker:supervise` (P8-09): keeps the worker running.
//  - restarts it after a crash, with exponential backoff (1 s → 30 s; reset after 60 s of uptime);
//  - recycles it gracefully when its memory passes SUPERVISOR_MAX_RSS_MB (the worker reports its
//    RSS over IPC with every heartbeat);
//  - logs every start, exit and restart reason as one JSON line;
//  - forwards Ctrl+C / SIGTERM as a graceful IPC shutdown (SIGTERM is unreliable on Windows).
// It installs no OS service: run it under your platform's service manager if you need one (Phase 12).
//
// The worker reads the repository root .env. It runs from apps/worker/dist (after `pnpm build`) when present,
// otherwise from source through tsx. SUPERVISOR_ENTRY overrides the script (used by tests).
import { fork } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureProjectNode, needsProjectNode } from './node-runtime.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workerDir = path.join(root, 'apps', 'worker');
const built = path.join(workerDir, 'dist', 'main.js');
const entry =
  process.env.SUPERVISOR_ENTRY ?? (existsSync(built) ? built : path.join(workerDir, 'src', 'main.ts'));
const viaTsx = entry.endsWith('.ts');
const envFile = path.join(root, '.env');

const MAX_RSS_MB = Number(process.env.SUPERVISOR_MAX_RSS_MB ?? 512);
const MIN_BACKOFF_MS = Number(process.env.SUPERVISOR_MIN_BACKOFF_MS ?? 1_000);
const MAX_BACKOFF_MS = Number(process.env.SUPERVISOR_MAX_BACKOFF_MS ?? 30_000);
const STABLE_MS = Number(process.env.SUPERVISOR_STABLE_MS ?? 60_000);
const STOP_GRACE_MS = Number(process.env.SUPERVISOR_STOP_GRACE_MS ?? 45_000);

let execPath = process.execPath;
if (needsProjectNode()) execPath = path.join(await ensureProjectNode(), 'node.exe');

const log = (event, fields = {}) =>
  console.log(JSON.stringify({ time: new Date().toISOString(), service: 'supervisor', event, ...fields }));

let child = null;
let backoff = MIN_BACKOFF_MS;
let startedAt = 0;
let restarts = 0;
let stopping = false;
let recycleReason = null;

function start() {
  const execArgv = [
    ...(viaTsx ? ['--import', 'tsx'] : []),
    ...(existsSync(envFile) ? [`--env-file=${envFile}`] : []),
  ];
  child = fork(entry, [], {
    cwd: workerDir,
    execPath,
    execArgv,
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  startedAt = Date.now();
  log('worker_started', { pid: child.pid, entry: path.relative(root, entry), restarts });

  child.on('message', (message) => {
    if (
      message?.type === 'stats' &&
      typeof message.rssMb === 'number' &&
      message.rssMb > MAX_RSS_MB &&
      !recycleReason
    ) {
      recycleReason = 'memory';
      log('worker_recycling', { reason: 'memory', rssMb: message.rssMb, limitMb: MAX_RSS_MB });
      stopChild();
    }
  });

  child.on('exit', (code, signal) => {
    const uptimeMs = Date.now() - startedAt;
    const reason = recycleReason ?? (code === 0 ? 'exited' : 'crashed');
    log('worker_exited', { code, signal, uptimeMs, reason });
    child = null;
    if (stopping) {
      log('supervisor_stopped');
      process.exit(0);
    }
    if (uptimeMs > STABLE_MS || recycleReason) backoff = MIN_BACKOFF_MS;
    const delay = recycleReason ? 0 : backoff;
    if (!recycleReason) backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
    recycleReason = null;
    restarts += 1;
    log('worker_restarting', { reason, delayMs: delay, restarts });
    setTimeout(start, delay);
  });
}

function stopChild() {
  if (!child) return;
  child.send({ type: 'shutdown' });
  const target = child;
  setTimeout(() => {
    if (target.exitCode === null && target.signalCode === null) {
      log('worker_kill', { reason: 'did not stop within the grace period' });
      target.kill('SIGKILL');
    }
  }, STOP_GRACE_MS).unref();
}

function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  log('supervisor_stopping', { signal });
  if (child) stopChild();
  else process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('message', (message) => {
  if (message?.type === 'shutdown') shutdown('ipc');
});

log('supervisor_started', { maxRssMb: MAX_RSS_MB });
start();
