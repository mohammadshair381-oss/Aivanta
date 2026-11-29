// `pnpm worker:supervise` (P8-09), driven with a fake worker so crashes and memory are scripted.
import { type ChildProcess, fork } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const supervisor = path.resolve(here, '..', '..', '..', 'scripts', 'supervise.mjs');
const fakeWorker = path.join(here, '__fixtures__', 'fake-worker.mjs');
const started: ChildProcess[] = [];
const tempDirs: string[] = [];

function supervise(env: Record<string, string>) {
  const child = fork(supervisor, [], {
    env: {
      ...process.env,
      SUPERVISOR_ENTRY: fakeWorker,
      SUPERVISOR_MIN_BACKOFF_MS: '100',
      SUPERVISOR_STOP_GRACE_MS: '2000',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  started.push(child);
  const events: Array<Record<string, unknown>> = [];
  let buffer = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    buffer += chunk.toString();
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines)
      if (line.startsWith('{')) events.push(JSON.parse(line) as Record<string, unknown>);
  });
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  return { child, events, exited };
}

const until = async (check: () => boolean, timeoutMs = 10_000) => {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

afterEach(() => {
  for (const child of started.splice(0)) if (child.exitCode === null) child.kill('SIGKILL');
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('worker supervisor (P8-09)', () => {
  it('restarts a crashed worker with backoff and logs why', async () => {
    // Temporary files stay inside the project (CLAUDE.md §2.9).
    const base = path.resolve(here, '..', '..', '..', '.cache', 'tmp');
    mkdirSync(base, { recursive: true });
    const dir = mkdtempSync(path.join(base, 'supervisor-'));
    tempDirs.push(dir);
    const { child, events, exited } = supervise({ FAKE_CRASH_MARKER: path.join(dir, 'crashed') });
    await until(() => events.filter((e) => e.event === 'worker_started').length >= 2);
    expect(events.find((e) => e.event === 'worker_exited')).toMatchObject({ code: 3, reason: 'crashed' });
    expect(events.find((e) => e.event === 'worker_restarting')).toMatchObject({
      reason: 'crashed',
      delayMs: 100,
    });
    // Ctrl+C equivalent: the worker gets a graceful shutdown and the supervisor exits.
    child.send({ type: 'shutdown' });
    expect(await exited).toBe(0);
    expect(events.map((e) => e.event)).toContain('supervisor_stopped');
  });

  it('recycles the worker when its memory passes the limit', async () => {
    const { child, events, exited } = supervise({ FAKE_RSS_MB: '900', SUPERVISOR_MAX_RSS_MB: '512' });
    await until(() => events.some((e) => e.event === 'worker_restarting'));
    expect(events.find((e) => e.event === 'worker_recycling')).toMatchObject({
      reason: 'memory',
      rssMb: 900,
      limitMb: 512,
    });
    expect(events.find((e) => e.event === 'worker_exited')).toMatchObject({ code: 0, reason: 'memory' });
    child.send({ type: 'shutdown' });
    await exited;
  });
});
