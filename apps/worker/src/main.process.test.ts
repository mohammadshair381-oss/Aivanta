// Runs the real worker entry point (src/main.ts) as a child process, like `pnpm dev:worker`.
import { type ChildProcess, fork } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { childProcessEnv, testDbName } from '@triggerx/db/testing';
import { workerHealthSchema } from '@triggerx/shared';
import { describe, expect, inject, it, vi } from 'vitest';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mainPath = path.join(appDir, 'src', 'main.ts');

function startWorker(env: Record<string, string>) {
  const child = fork(mainPath, [], {
    cwd: appDir,
    execArgv: ['--import', 'tsx'],
    env: childProcessEnv(env),
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let output = '';
  child.stdout?.on('data', (chunk) => (output += chunk));
  child.stderr?.on('data', (chunk) => (output += chunk));
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  return { child, exited, output: () => output };
}

function waitForReady(child: ChildProcess, output: () => string = () => ''): Promise<number> {
  return new Promise((resolve, reject) => {
    child.on('message', (message: { type?: string; healthPort?: number }) => {
      if (message.type === 'ready' && message.healthPort) resolve(message.healthPort);
    });
    child.on('exit', (code) =>
      reject(
        new Error(`worker exited early with code ${code}:
${output()}`),
      ),
    );
  });
}

describe('worker process', () => {
  it('boots, heartbeats, serves /health and shuts down gracefully on IPC shutdown', async () => {
    const worker = startWorker({
      MONGODB_URI: inject('mongoUri'),
      MONGODB_DB_NAME: testDbName('worker_process'),
      WORKER_ID: 'proc-test',
      WORKER_HEALTH_PORT: '0',
      HEARTBEAT_INTERVAL_MS: '1000',
    });
    const port = await waitForReady(worker.child, worker.output);

    const res = await fetch(`http://127.0.0.1:${port}/health`);
    expect(res.status).toBe(200);
    expect(workerHealthSchema.parse(await res.json())).toMatchObject({ workerId: 'proc-test', db: 'up' });

    await vi.waitFor(
      () => expect(worker.output().match(/"msg":"worker heartbeat"/g)?.length ?? 0).toBeGreaterThanOrEqual(2),
      { timeout: 15_000, interval: 100 },
    );
    // The only worker becomes the scheduler leader and reports its ticks (P7-11).
    const health = workerHealthSchema.parse(await (await fetch(`http://127.0.0.1:${port}/health`)).json());
    expect(health.scheduler).toMatchObject({ enabled: true, role: 'leader', lagMs: 0 });
    expect(health.scheduler.lastTickAt).not.toBeNull();

    worker.child.send({ type: 'shutdown' });
    expect(await worker.exited).toBe(0);
    const output = worker.output();
    expect(output).toContain('scheduler lease released');
    expect(output).toContain('"reason":"ipc"');
    expect(output).toContain('worker stopped');
    expect(output).toContain('shutdown complete');
    expect(output).not.toContain(inject('mongoUri'));
  });

  it('exits with a readable message listing every invalid env key', async () => {
    const worker = startWorker({ WORKER_HEALTH_PORT: 'x', HEARTBEAT_INTERVAL_MS: '5', WORKER_ID: 'bad id!' });
    expect(await worker.exited).toBe(1);
    const output = worker.output();
    expect(output).toContain('Invalid environment configuration for apps/worker');
    for (const key of ['MONGODB_URI', 'WORKER_HEALTH_PORT', 'HEARTBEAT_INTERVAL_MS', 'WORKER_ID']) {
      expect(output).toContain(key);
    }
  });
});
