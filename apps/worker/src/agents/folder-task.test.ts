// Folder tasks (ADR-044, design §7.1) through the real engine against a stand-in OpenCode server:
// the agent works in the task's folder, may overwrite there, and the worker enforces the rest on
// the host: a copy first, `file_changed` checked by hash, writes outside fail the run (and are
// flagged), and a failed run gets its changed files back while files it created are kept.
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { RunDoc } from '@aivanta/db';
import { createTestDatabase, type TestDatabase } from '@aivanta/db/testing';
import { runJob } from '@aivanta/queue';
import type { AgentTaskInput, FolderCheck } from '@aivanta/shared';
import { Types } from 'mongoose';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { type Engine, createEngine } from '../engine/engine';
import { ENGINE_DEFAULTS, type Harness, getRun, prepare, silent, waitFor } from '../engine/test-fixtures';
import { createAgentTaskExecutor } from './agent-executor';
import { type FakeOpenCode, type FakeReply, startFakeOpenCode } from './fake-opencode';
import { SNAPSHOT_KEEP_MS, pruneSnapshots } from './folder-guard';
import { createOpenCodeClient } from './opencode-client';

const TERMINAL = ['succeeded', 'failed', 'timed_out', 'cancelled'];
let db: TestDatabase;
let h: Harness;
/** The allowed agent folder (OPENCODE_WORKSPACE_DIR), the task's folder inside it, and elsewhere. */
let root: string;
let folder: string;
let outside: string;
let copies: string;
let fake: FakeOpenCode | null = null;
let flagged: Array<{ message: string; path: string }>;
const engines: Engine[] = [];

beforeAll(async () => {
  db = await createTestDatabase(inject('mongoUri'), 'worker_folder_tasks');
});
afterAll(async () => {
  await db.dropAndClose();
});
beforeEach(async () => {
  h = await prepare(db);
  root = await mkdtemp(path.join(os.tmpdir(), 'aivanta-root-'));
  outside = await mkdtemp(path.join(os.tmpdir(), 'aivanta-outside-'));
  copies = await mkdtemp(path.join(os.tmpdir(), 'aivanta-copies-'));
  folder = path.join(root, 'Reports');
  await mkdir(folder);
  await writeFile(path.join(folder, 'summary.md'), 'old summary');
  await writeFile(path.join(folder, 'sales.csv'), 'region,total\nnorth,10\n');
  flagged = [];
});
afterEach(async () => {
  await Promise.all(engines.splice(0).map((e) => e.stop(2_000)));
  await fake?.close();
  fake = null;
  for (const dir of [root, outside, copies]) await rm(dir, { recursive: true, force: true });
});

const write = (file: string, content: string): FakeReply['tools'] => [
  { name: 'write', input: { filePath: file, content } },
];

function task(checks: FolderCheck[], requested = folder): AgentTaskInput {
  return {
    instruction: 'Read sales.csv and write the totals to summary.md',
    check: null,
    folder: { path: requested, steps: ['Read sales.csv', 'Write summary.md'], constraints: [], checks },
  };
}

async function queue(input: AgentTaskInput): Promise<RunDoc> {
  const { run } = await h.repos.runs.createQueued(h.ctx, {
    idempotencyKey: `folder:${new Types.ObjectId().toString()}`,
    triggerId: null,
    triggerName: null,
    source: 'manual',
    target: { type: 'agent_task', id: new Types.ObjectId(), name: 'Sales summary', version: null },
    maxAttempts: 1,
    chainDepth: 0,
    parentRunId: null,
    input,
    context: {},
    scheduledFor: null,
    retry: { maxAttempts: 1, backoff: 'fixed', initialDelaySeconds: 1, maxDelaySeconds: 1 },
    timeoutSeconds: 30,
    concurrencyPolicy: 'allow',
    outputActions: [{ type: 'store' }],
    createdBy: null,
  });
  await h.queue.enqueue(
    runJob({
      id: run._id.toString(),
      workspaceId: h.ctx.workspaceId,
      maxAttempts: 1,
      targetType: 'agent_task',
    }),
  );
  return run;
}

function start() {
  const executor = createAgentTaskExecutor({
    client: createOpenCodeClient({ baseUrl: fake!.url, password: fake!.password, requestTimeoutMs: 2_000 }),
    workspaceDir: root,
    agentWorkspace: root,
    runtime: 'native',
    snapshotDir: copies,
    flag: async (_run, message, target) => void flagged.push({ message, path: target }),
    writeLog: (run, attempt, lines) =>
      h.repos.execution.log(
        { workspaceId: run.workspaceId.toString() },
        run._id,
        attempt,
        lines,
        new Date(),
        30,
      ),
    pollMs: 20,
  });
  const engine = createEngine({
    config: { ...ENGINE_DEFAULTS, workerId: `folder-${engines.length}` },
    queue: h.queue,
    repos: h.repos,
    executors: { agent_task: executor },
    logger: silent,
    random: () => 0.5,
  });
  engine.start();
  engines.push(engine);
}

const finished = (run: RunDoc) =>
  waitFor(
    () => getRun(h, run._id),
    (current) => TERMINAL.includes(current.status),
    15_000,
  );
const logsOf = async (run: RunDoc) =>
  (await h.repos.execution.logs(h.ctx, run._id)).map((l) => `${l.level}: ${l.message}`);
const read = (file: string) => readFile(path.join(folder, file), 'utf8');

describe('folder tasks (ADR-044)', () => {
  it('works in the task folder, may overwrite there, and proves the change by hash', async () => {
    let prompt = '';
    fake = await startFakeOpenCode(async ({ text }) => {
      prompt = text;
      await writeFile(path.join(folder, 'summary.md'), 'north: 10');
      return { tools: write(path.join(folder, 'summary.md'), 'north: 10'), text: 'Wrote the totals.' };
    });
    start();
    const run = await queue(task([{ type: 'file_changed', path: 'summary.md', text: '' }]));
    const done = await finished(run);
    expect(done.status, done.error?.message).toBe('succeeded');
    expect(done.output?.text).toContain('Verified by Aivanta: summary.md was updated during this run.');
    expect(await read('summary.md')).toBe('north: 10');
    // The agent was pointed at the task folder, with the overwrite rules and the plan.
    const session = [...fake.sessions.values()][0]!;
    expect(session.body.location).toEqual({ directory: folder });
    expect(prompt).toContain(`Your workspace is the folder ${folder}`);
    expect(prompt).toContain('overwrite files that already exist');
    expect(prompt).toContain('Never delete or');
    expect(prompt).toContain('1. Read sales.csv');
    // The copy made before the run holds the old file.
    const [copy] = await readdir(copies);
    expect(await readFile(path.join(copies, copy!, 'before', 'summary.md'), 'utf8')).toBe('old summary');
    expect(await logsOf(run)).toContain(
      `info: Copied 2 files from ${folder} before starting; changed files are restored if the run fails`,
    );
  });

  it("fails when the file was not changed during the run (yesterday's file cannot pass)", async () => {
    fake = await startFakeOpenCode(() => ({
      tools: [{ name: 'read', input: { filePath: path.join(folder, 'sales.csv') } }],
      text: 'Done.',
    }));
    start();
    const run = await queue(task([{ type: 'file_changed', path: 'summary.md', text: '' }]));
    const done = await finished(run);
    expect(done.status).toBe('failed');
    expect(done.error?.message).toBe('Aivanta checked: summary.md was not changed during this run');
    expect(await logsOf(run)).toContain('warn: The run failed; no existing file had been changed');
  });

  it('restores changed files when the run fails, and keeps (and lists) files it created', async () => {
    fake = await startFakeOpenCode(async () => {
      await writeFile(path.join(folder, 'summary.md'), 'half-written');
      await writeFile(path.join(folder, 'notes.txt'), 'draft');
      return {
        tools: [
          ...write(path.join(folder, 'summary.md'), 'half-written')!,
          ...write(path.join(folder, 'notes.txt'), 'draft')!,
        ],
        error: { type: 'provider.rate-limit', message: 'Too many requests' },
      };
    });
    start();
    const run = await queue(task([{ type: 'file_changed', path: 'summary.md', text: '' }]));
    const done = await finished(run);
    expect(done.status).toBe('failed');
    expect(await read('summary.md')).toBe('old summary');
    expect(await read('notes.txt')).toBe('draft');
    const logs = await logsOf(run);
    expect(logs).toContain(
      'warn: The run failed, so 1 changed file was restored from the copy made before it: summary.md',
    );
    expect(logs).toContain('warn: Files the run created were kept: notes.txt');
  });

  it('fails a run that writes outside its folder, stops the agent, flags it and undoes its changes', async () => {
    const escaped = path.join(outside, 'evil.txt');
    fake = await startFakeOpenCode(async () => {
      await writeFile(path.join(folder, 'summary.md'), 'changed');
      await writeFile(escaped, 'x');
      return {
        tools: [...write(path.join(folder, 'summary.md'), 'changed')!, ...write(escaped, 'x')!],
        text: 'Done.',
        runMs: 2_000,
      };
    });
    start();
    const run = await queue(task([]));
    const done = await finished(run);
    expect(done.status).toBe('failed');
    expect(done.error?.message).toMatch(/^The agent wrote outside the authorized folder: .*evil\.txt$/);
    expect(flagged).toHaveLength(1);
    expect(flagged[0]!.path).toMatch(/evil\.txt$/);
    expect(fake.interrupts).toHaveLength(1);
    expect(await read('summary.md')).toBe('old summary');
  });

  it('catches a write through a link inside the folder that points outside it', async () => {
    // A junction on Windows (no admin rights needed), a directory symlink elsewhere.
    await symlink(outside, path.join(folder, 'shortcut'), process.platform === 'win32' ? 'junction' : 'dir');
    const viaLink = path.join(folder, 'shortcut', 'evil.txt');
    fake = await startFakeOpenCode(async () => {
      await writeFile(viaLink, 'x');
      return { tools: write(viaLink, 'x'), text: 'Done.', runMs: 2_000 };
    });
    start();
    const done = await finished(await queue(task([])));
    expect(done.status).toBe('failed');
    expect(done.error?.message).toContain('The agent wrote outside the authorized folder');
    expect(flagged).toHaveLength(1);
  });

  it('refuses a folder outside the allowed agent folder before starting the agent', async () => {
    fake = await startFakeOpenCode(() => ({ text: 'never' }));
    start();
    const run = await queue(task([], outside));
    const done = await finished(run);
    expect(done.status).toBe('failed');
    expect(done.error?.message).toMatch(/is outside the folder agents may use/);
    expect(fake.sessions.size).toBe(0);
    const missing = await queue(task([], path.join(root, 'Nope')));
    expect((await finished(missing)).error?.message).toMatch(/does not exist on this PC/);
  });

  it('removes copies older than 7 days (retention)', async () => {
    const old = path.join(copies, 'old-run-1');
    const recent = path.join(copies, 'recent-run-1');
    await mkdir(path.join(old, 'before'), { recursive: true });
    await mkdir(path.join(recent, 'before'), { recursive: true });
    const long = new Date(Date.now() - SNAPSHOT_KEEP_MS - 60_000);
    await utimes(old, long, long);
    expect(await pruneSnapshots(copies, new Date())).toBe(1);
    expect(await readdir(copies)).toEqual(['recent-run-1']);
  });
});
