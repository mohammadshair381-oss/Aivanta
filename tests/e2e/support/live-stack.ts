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

function waitForApiReady(child: ChildProcess, output: () => string): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`API did not start:\n${output()}`)), 90_000);
    child.on('message', (message: { type?: string }) => {
      if (message.type === 'ready') {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`API exited with code ${code}:\n${output()}`));
    });
  });
}

export async function startLiveStack(): Promise<() => Promise<void>> {
  const replSet = await startTestReplSet();

  let apiOutput = '';
  const api = fork(path.join(apiDir, 'src', 'main.ts'), [], {
    cwd: apiDir,
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: childProcessEnv({
      NODE_ENV: 'test',
      DB_AUTO_MIGRATE: 'true',
      MONGODB_URI: replSet.uri,
      MONGODB_DB_NAME: `e2e_live_${randomBytes(4).toString('hex')}`,
      API_PORT: String(LIVE_API_PORT),
      WEB_ORIGINS: LIVE_WEB_URL,
      // Webhook URLs shown in the UI point at this API, so the journey can call them.
      PUBLIC_API_URL: LIVE_API_URL,
      LOG_LEVEL: 'warn',
      AUTH_RATE_LIMIT_PER_15_MIN: '1000',
      // A throwaway key for this run, so provider keys can be stored encrypted.
      TRIGGERX_MASTER_KEY: generateMasterKey('e2e'),
    }),
  });
  api.stdout?.on('data', (chunk) => (apiOutput += chunk));
  api.stderr?.on('data', (chunk) => (apiOutput += chunk));
  await waitForApiReady(api, () => apiOutput);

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
    const exited = new Promise((resolve) => api.once('exit', resolve));
    api.send({ type: 'shutdown' });
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 10_000))]);
    if (api.exitCode === null) api.kill();
    await replSet.stop();
  };
}
