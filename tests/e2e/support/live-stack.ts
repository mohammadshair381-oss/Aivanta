// Starts the real TriggerX stack for the "live" E2E project: an in-memory MongoDB replica set,
// the real API process (src/main.ts) and a live-mode production build of the web app.
import { type ChildProcess, fork, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateMasterKey } from '@triggerx/core';
import { childProcessEnv, startTestReplSet } from '@triggerx/db/testing';

export const LIVE_API_PORT = 4010;
export const LIVE_WEB_PORT = 5175;
export const LIVE_WEB_URL = `http://localhost:${LIVE_WEB_PORT}`;
export const LIVE_API_URL = `http://localhost:${LIVE_API_PORT}`;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const apiDir = path.join(root, 'apps', 'api');
const workerDir = path.join(root, 'apps', 'worker');
const webDir = path.join(root, 'apps', 'web');

async function waitForUrl(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function waitForReady(child: ChildProcess, output: () => string, name = 'API'): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${name} did not start:\n${output()}`)), 90_000);
    child.on('message', (message: { type?: string }) => {
      if (message.type === 'ready') {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`${name} exited with code ${code}:\n${output()}`));
    });
  });
}

export async function startLiveStack(): Promise<() => Promise<void>> {
  const replSet = await startTestReplSet();
  const dbName = `e2e_live_${randomBytes(4).toString('hex')}`;
  // A throwaway key for this run, shared by the API (stores provider keys) and the worker.
  const masterKey = generateMasterKey('e2e');
  // API and worker share the artifacts folder (screenshots), inside the project.
  const artifactsDir = path.join(root, '.data', 'e2e-artifacts', dbName);

  // The local fixture website browser tasks run against (P9-12); no external site is ever used.
  const site = fork(path.join(root, 'tests', 'e2e', 'fixtures', 'site-server.mjs'), [], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const siteUrl = await new Promise<string>((resolve, reject) => {
    site.on('message', (m: { type?: string; url?: string }) => {
      if (m.type === 'ready' && m.url) resolve(m.url);
    });
    site.once('exit', (code) => reject(new Error(`fixture site exited with code ${code}`)));
  });
  // Read by the journey specs (Playwright passes the global setup's env to its workers).
  process.env.E2E_FIXTURE_SITE_URL = siteUrl;

  let apiOutput = '';
  const api = fork(path.join(apiDir, 'src', 'main.ts'), [], {
    cwd: apiDir,
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: childProcessEnv({
      NODE_ENV: 'test',
      DB_AUTO_MIGRATE: 'true',
      MONGODB_URI: replSet.uri,
      MONGODB_DB_NAME: dbName,
      API_PORT: String(LIVE_API_PORT),
      WEB_ORIGINS: LIVE_WEB_URL,
      // Webhook URLs shown in the UI point at this API, so the journey can call them.
      PUBLIC_API_URL: LIVE_API_URL,
      LOG_LEVEL: 'warn',
      AUTH_RATE_LIMIT_PER_15_MIN: '1000',
      // Lets the journey use a schedule that fires every few seconds.
      SCHEDULE_MIN_INTERVAL_SECONDS: '5',
      TRIGGERX_MASTER_KEY: masterKey,
      ARTIFACTS_DIR: artifactsDir,
    }),
  });
  api.stdout?.on('data', (chunk) => (apiOutput += chunk));
  api.stderr?.on('data', (chunk) => (apiOutput += chunk));
  await waitForReady(api, () => apiOutput);

  // The worker runs the scheduler (Phase 7) against the same database.
  let workerOutput = '';
  const worker = fork(path.join(workerDir, 'src', 'main.ts'), [], {
    cwd: workerDir,
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: childProcessEnv({
      NODE_ENV: 'test',
      MONGODB_URI: replSet.uri,
      MONGODB_DB_NAME: dbName,
      WORKER_ID: 'e2e-worker',
      WORKER_HEALTH_PORT: '0',
      LOG_LEVEL: 'warn',
      SCHEDULER_TICK_MS: '500',
      JOB_POLL_MS: '250',
      // Alert rules are checked every 5 s so the journey sees an alert fire (P11-03).
      ALERT_EVALUATION_INTERVAL_MS: '5000',
      TRIGGERX_MASTER_KEY: masterKey,
      ARTIFACTS_DIR: artifactsDir,
      PLAYWRIGHT_BROWSERS_PATH: path.join(root, '.cache', 'ms-playwright'),
    }),
  });
  worker.stdout?.on('data', (chunk) => (workerOutput += chunk));
  worker.stderr?.on('data', (chunk) => (workerOutput += chunk));
  await waitForReady(worker, () => workerOutput, 'Worker');

  const require = createRequire(path.join(webDir, 'package.json'));
  // vite's exports map hides bin/, so locate it next to its package.json.
  const viteBin = path.join(path.dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
  const webEnv = childProcessEnv({ VITE_API_MODE: 'live', VITE_API_URL: LIVE_API_URL });
  const build = spawnSync(
    process.execPath,
    [viteBin, 'build', '--outDir', 'dist-e2e-live', '--emptyOutDir'],
    {
      cwd: webDir,
      env: webEnv,
      encoding: 'utf8',
    },
  );
  if (build.status !== 0) throw new Error(`Live web build failed:\n${build.stdout}\n${build.stderr}`);
  const preview = spawn(
    process.execPath,
    // --bypass-lock: the mock-mode preview of the same project runs alongside on another port.
    [
      viteBin,
      'preview',
      '--outDir',
      'dist-e2e-live',
      '--port',
      String(LIVE_WEB_PORT),
      '--strictPort',
      '--bypass-lock',
    ],
    { cwd: webDir, env: webEnv, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let previewOutput = '';
  preview.stdout?.on('data', (chunk) => (previewOutput += chunk));
  preview.stderr?.on('data', (chunk) => (previewOutput += chunk));
  try {
    await waitForUrl(LIVE_WEB_URL, 60_000);
  } catch (err) {
    preview.kill();
    throw new Error(`${(err as Error).message}; preview exit code ${preview.exitCode}:\n${previewOutput}`, {
      cause: err,
    });
  }

  return async () => {
    preview.kill();
    site.kill();
    const workerExited = new Promise((resolve) => worker.once('exit', resolve));
    worker.send({ type: 'shutdown' });
    await Promise.race([workerExited, new Promise((resolve) => setTimeout(resolve, 10_000))]);
    if (worker.exitCode === null) worker.kill();
    const exited = new Promise((resolve) => api.once('exit', resolve));
    api.send({ type: 'shutdown' });
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 10_000))]);
    if (api.exitCode === null) api.kill();
    await replSet.stop();
  };
}
