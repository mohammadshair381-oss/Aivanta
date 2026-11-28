// Runs the real entry point (src/main.ts) as a child process, exactly like `pnpm dev:api`.
import { type ChildProcess, fork } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { childProcessEnv, testDbName } from '@triggerx/db/testing';
import { apiErrorSchema, apiHealthSchema } from '@triggerx/shared';
import { describe, expect, inject, it } from 'vitest';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mainPath = path.join(appDir, 'src', 'main.ts');

function startApi(env: Record<string, string>) {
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

function waitForReady(child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    child.on('message', (message: { type?: string; port?: number }) => {
      if (message.type === 'ready' && message.port) resolve(message.port);
    });
    child.on('exit', (code) => reject(new Error(`api exited early with code ${code}`)));
  });
}

describe('api process', () => {
  it('boots, serves /health and shuts down gracefully on an IPC shutdown message', async () => {
    const api = startApi({
      MONGODB_URI: inject('mongoUri'),
      MONGODB_DB_NAME: testDbName('api_process'),
      API_PORT: '0',
      LOG_LEVEL: 'info',
    });
    const port = await waitForReady(api.child);

    const res = await fetch(`http://127.0.0.1:${port}/health`);
    expect(res.status).toBe(200);
    expect(apiHealthSchema.parse(await res.json()).db).toBe('up');

    // Default body limit (1 MB) enforced by the real server process.
    const oversized = await fetch(`http://127.0.0.1:${port}/anything`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: 'x'.repeat(1_100_000) }),
    });
    expect(oversized.status).toBe(413);
    expect(apiErrorSchema.parse(await oversized.json()).error.code).toBe('payload_too_large');

    api.child.send({ type: 'shutdown' });
    expect(await api.exited).toBe(0);
    expect(api.output()).toContain('shutdown complete');
    expect(api.output()).not.toContain(inject('mongoUri'));
  });

  it('exits with a readable message listing every invalid env key', async () => {
    const api = startApi({ API_PORT: 'abc', LOG_LEVEL: 'loud' });
    expect(await api.exited).toBe(1);
    const output = api.output();
    expect(output).toContain('Invalid environment configuration for apps/api');
    expect(output).toContain('MONGODB_URI: is required but not set');
    expect(output).toContain('API_PORT');
    expect(output).toContain('LOG_LEVEL');
  });

  it('exits with code 1 and no credentials in output when the database is unreachable', async () => {
    const api = startApi({
      MONGODB_URI: 'mongodb://admin:NeverLogMe@127.0.0.1:1/?directConnection=true',
      MONGODB_SERVER_SELECTION_TIMEOUT_MS: '300',
      MONGODB_CONNECT_RETRIES: '1',
      API_PORT: '0',
    });
    expect(await api.exited).toBe(1);
    expect(api.output()).toContain('database unavailable');
    expect(api.output()).not.toContain('NeverLogMe');
  });
});
