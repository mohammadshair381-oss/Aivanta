// Agent task lifecycle (ADR-039) through the real engine and queue, against a stand-in OpenCode
// server: queued → running → succeeded only when the result is verified on the workspace folder;
// every failure (missing or wrong file, model error, no tools, refused password, unreachable
// server, timeout, cancel) ends the run as failed / timed out / cancelled with the real reason.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { RunDoc } from '@aivanta/db';
import { createTestDatabase, type TestDatabase } from '@aivanta/db/testing';
import { runJob } from '@aivanta/queue';
import type { AgentTaskInput } from '@aivanta/shared';
import { Types } from 'mongoose';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { type Engine, createEngine } from '../engine/engine';
import { createMaintenance } from '../engine/maintenance';
import { ENGINE_DEFAULTS, type Harness, getRun, prepare, silent, waitFor } from '../engine/test-fixtures';
import {
  AGENT_PERMISSIONS,
  agentPrompt,
  createAgentTaskExecutor,
  resolveInWorkspace,
} from './agent-executor';
import { type FakeOpenCode, type FakeReply, startFakeOpenCode } from './fake-opencode';
import { createOpenCodeClient, parseModelRef } from './opencode-client';

const INSTRUCTION =
  'Create a folder named Aivanta-Test inside the mounted workspace. Inside it, create a file named hello.txt containing exactly: Hello from OpenCode! Then read the file back and verify that its contents match.';
const CHECK = { path: 'Aivanta-Test/hello.txt', content: 'Hello from OpenCode!' };
const TERMINAL = ['succeeded', 'failed', 'timed_out', 'cancelled'];

let db: TestDatabase;
let h: Harness;
let workspace: string;
let fake: FakeOpenCode | null = null;
const engines: Engine[] = [];

beforeAll(async () => {
  db = await createTestDatabase(inject('mongoUri'), 'worker_agent_tasks');
});
afterAll(async () => {
  await db.dropAndClose();
});
beforeEach(async () => {
  h = await prepare(db);
  workspace = await mkdtemp(path.join(os.tmpdir(), 'aivanta-agent-'));
});
afterEach(async () => {
  await Promise.all(engines.splice(0).map((e) => e.stop(2_000)));
  await fake?.close();
  fake = null;
  await rm(workspace, { recursive: true, force: true });
});

/** What a real agent does for the acceptance task: create the folder and file, then read it. */
const performsTheTask = async (): Promise<FakeReply> => {
  await mkdir(path.join(workspace, 'Aivanta-Test'), { recursive: true });
  await writeFile(path.join(workspace, 'Aivanta-Test', 'hello.txt'), 'Hello from OpenCode!');
  return {
    tools: [
      {
        name: 'write',
        input: { filePath: '/workspace/Aivanta-Test/hello.txt', content: 'Hello from OpenCode!' },
      },
      { name: 'read', input: { filePath: '/workspace/Aivanta-Test/hello.txt' } },
    ],
    text: 'Created Aivanta-Test/hello.txt and read it back: the contents match.',
  };
};

async function queueAgentTask(input: AgentTaskInput, timeoutSeconds = 30): Promise<RunDoc> {
  const { run } = await h.repos.runs.createQueued(h.ctx, {
    idempotencyKey: `agent:${new Types.ObjectId().toString()}`,
    triggerId: null,
    triggerName: null,
    source: 'manual',
    target: { type: 'agent_task', id: new Types.ObjectId(), name: 'Create hello.txt', version: null },
    maxAttempts: 1,
    chainDepth: 0,
    parentRunId: null,
    input,
    context: {},
    scheduledFor: null,
    retry: { maxAttempts: 1, backoff: 'fixed', initialDelaySeconds: 1, maxDelaySeconds: 1 },
    timeoutSeconds,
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

function startAgentEngine(
  options: {
    url?: string;
    password?: string;
    withExecutor?: boolean;
    runtime?: 'native' | 'docker';
    model?: string;
    agentWaitLimitMs?: number;
  } = {},
) {
  const runtime = options.runtime ?? 'docker';
  const executor = createAgentTaskExecutor({
    client: createOpenCodeClient({
      baseUrl: options.url ?? fake?.url ?? 'http://127.0.0.1:1',
      password: options.password ?? fake?.password ?? 'x'.repeat(20),
      requestTimeoutMs: 2_000,
    }),
    workspaceDir: workspace,
    agentWorkspace: runtime === 'docker' ? '/workspace' : workspace,
    runtime,
    model: options.model ? parseModelRef(options.model) : null,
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
    config: {
      ...ENGINE_DEFAULTS,
      workerId: `agent-${engines.length}`,
      ...(options.agentWaitLimitMs !== undefined ? { agentWaitLimitMs: options.agentWaitLimitMs } : {}),
    },
    queue: h.queue,
    repos: h.repos,
    executors: options.withExecutor === false ? {} : { agent_task: executor },
    logger: silent,
    random: () => 0.5,
  });
  engine.start();
  engines.push(engine);
  return engine;
}

const finished = (run: RunDoc) =>
  waitFor(
    () => getRun(h, run._id),
    (current) => TERMINAL.includes(current.status),
    15_000,
  );
const logsOf = async (run: RunDoc) =>
  (await h.repos.execution.logs(h.ctx, run._id)).map((l) => `${l.level}: ${l.message}`);

describe('agent tasks on OpenCode (ADR-039)', () => {
  it('runs the filesystem task: completed only after Aivanta verifies the file itself', async () => {
    fake = await startFakeOpenCode(performsTheTask);
    startAgentEngine();
    const run = await queueAgentTask({ instruction: INSTRUCTION, check: CHECK });

    const done = await finished(run);
    expect(done.status).toBe('succeeded');
    expect(done.history.map((e) => e.status)).toEqual(['queued', 'running', 'succeeded']);
    expect(done.output?.text).toContain('the contents match');
    expect(done.output?.text).toContain(
      'Verified by Aivanta: Aivanta-Test/hello.txt exists in the workspace and contains exactly "Hello from OpenCode!".',
    );
    expect(done.model).toBe('google/gemini-3.5-flash-lite');
    expect([done.inputTokens, done.outputTokens, done.costMicroUsd]).toEqual([1200, 80, 123]);
    expect(await readFile(path.join(workspace, 'Aivanta-Test', 'hello.txt'), 'utf8')).toBe(
      'Hello from OpenCode!',
    );

    // The engine writes its own lines ("Attempt … started", "Run succeeded") just after saving the
    // status; the executor's progress lines are already there.
    const logs = await waitFor(
      () => logsOf(run),
      (lines) => lines.includes('info: Run succeeded'),
      10_000,
    );
    expect(logs).toEqual(
      expect.arrayContaining([
        'info: Task accepted; OpenCode 2.4.2 is ready',
        expect.stringMatching(/^info: OpenCode execution started \(session ses_/),
        'info: Tool used: write /workspace/Aivanta-Test/hello.txt',
        'info: Tool used: read /workspace/Aivanta-Test/hello.txt',
        expect.stringMatching(/^info: Verified by Aivanta: Aivanta-Test\/hello.txt exists/),
        'info: Run succeeded',
      ]),
    );

    // The session is confined to the container's workspace with deny-by-default rules.
    const [session] = [...fake.sessions.values()];
    expect(session?.body).toMatchObject({
      location: { directory: '/workspace' },
      permissions: AGENT_PERMISSIONS,
      metadata: { aivantaRunId: run._id.toString() },
    });
    expect(String(session?.messages[0]?.text)).toContain(INSTRUCTION);
  });

  it('native runtime: OpenCode works in the real workspace folder (ADR-040)', async () => {
    fake = await startFakeOpenCode(performsTheTask);
    startAgentEngine({ runtime: 'native' });
    const run = await queueAgentTask({ instruction: INSTRUCTION, check: CHECK });
    expect((await finished(run)).status).toBe('succeeded');
    const [session] = [...fake.sessions.values()];
    expect(session?.body).toMatchObject({
      location: { directory: workspace },
      permissions: AGENT_PERMISSIONS,
    });
    const prompt = String(session?.messages[0]?.text);
    expect(prompt).toContain(`Your workspace is the folder ${workspace}.`);
    expect(prompt).not.toContain('container');
  });

  it('pins every session to OPENCODE_MODEL and logs the model that answered (ADR-041)', async () => {
    fake = await startFakeOpenCode(performsTheTask);
    startAgentEngine({ runtime: 'native', model: 'google/gemini-3.6-flash' });
    const run = await queueAgentTask({ instruction: INSTRUCTION, check: CHECK });
    const done = await finished(run);
    expect(done.status).toBe('succeeded');
    expect(done.model).toBe('google/gemini-3.6-flash');
    const [session] = [...fake.sessions.values()];
    expect(session?.body.model).toEqual({ providerID: 'google', id: 'gemini-3.6-flash' });
    const logs = await waitFor(
      () => logsOf(run),
      (lines) => lines.includes('info: Run succeeded'),
      10_000,
    );
    expect(logs).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^info: OpenCode execution started \(session ses_\w+, model google\/gemini-3\.6-flash\)$/,
        ),
        'info: Model used: google/gemini-3.6-flash',
      ]),
    );
  });

  it('leaves the model to OpenCode when none is configured', async () => {
    fake = await startFakeOpenCode(performsTheTask);
    startAgentEngine({ runtime: 'native' });
    expect((await finished(await queueAgentTask({ instruction: INSTRUCTION, check: CHECK }))).status).toBe(
      'succeeded',
    );
    const [session] = [...fake.sessions.values()];
    expect(session?.body).not.toHaveProperty('model');
  });

  it('fails when the agent says it is done but the file is missing', async () => {
    fake = await startFakeOpenCode(() => ({
      tools: [{ name: 'write', input: { filePath: '/workspace/elsewhere.txt' } }],
      text: 'Done! The file has been created.',
    }));
    startAgentEngine();
    const done = await finished(await queueAgentTask({ instruction: INSTRUCTION, check: CHECK }));
    expect(done.status).toBe('failed');
    expect(done.error?.message).toBe(
      'OpenCode reported it was done, but Aivanta-Test/hello.txt does not exist in the workspace',
    );
  });

  it('fails when the file holds different text', async () => {
    fake = await startFakeOpenCode(async () => {
      await mkdir(path.join(workspace, 'Aivanta-Test'));
      await writeFile(path.join(workspace, 'Aivanta-Test', 'hello.txt'), 'Hello from somewhere else');
      return {
        tools: [{ name: 'write', input: { filePath: '/workspace/Aivanta-Test/hello.txt' } }],
        text: 'Done',
      };
    });
    startAgentEngine();
    const done = await finished(await queueAgentTask({ instruction: INSTRUCTION, check: CHECK }));
    expect(done.status).toBe('failed');
    expect(done.error?.message).toContain(
      'contains "Hello from somewhere else", not the expected "Hello from OpenCode!"',
    );
  });

  it('accepts one trailing line break after the expected text', async () => {
    fake = await startFakeOpenCode(async () => {
      await mkdir(path.join(workspace, 'Aivanta-Test'));
      await writeFile(path.join(workspace, 'Aivanta-Test', 'hello.txt'), 'Hello from OpenCode!\n');
      return {
        tools: [{ name: 'write', input: { filePath: '/workspace/Aivanta-Test/hello.txt' } }],
        text: 'Done',
      };
    });
    startAgentEngine();
    const done = await finished(await queueAgentTask({ instruction: INSTRUCTION, check: CHECK }));
    expect(done.status).toBe('succeeded');
  });

  it('never overwrites: an existing file fails the task before OpenCode is asked', async () => {
    await mkdir(path.join(workspace, 'Aivanta-Test'));
    await writeFile(path.join(workspace, 'Aivanta-Test', 'hello.txt'), 'my own notes');
    fake = await startFakeOpenCode(performsTheTask);
    startAgentEngine();
    const done = await finished(await queueAgentTask({ instruction: INSTRUCTION, check: CHECK }));
    expect(done.status).toBe('failed');
    expect(done.error?.message).toContain('Aivanta-Test/hello.txt already exists in the workspace');
    expect(fake.requests).toEqual([]);
    expect(await readFile(path.join(workspace, 'Aivanta-Test', 'hello.txt'), 'utf8')).toBe('my own notes');
  });

  it('shows the model error when OpenCode cannot finish', async () => {
    fake = await startFakeOpenCode(() => ({
      error: { type: 'ProviderAuthError', message: 'API key not valid. Please pass a valid API key.' },
    }));
    startAgentEngine();
    const done = await finished(await queueAgentTask({ instruction: INSTRUCTION, check: CHECK }));
    expect(done.status).toBe('failed');
    expect(done.error?.message).toBe(
      'OpenCode could not finish the task: ProviderAuthError: API key not valid. Please pass a valid API key.',
    );
  });

  it('reports why when OpenCode has no usable model (as 2.4.2 does without a model key)', async () => {
    fake = await startFakeOpenCode(() => ({
      idleError: { type: 'provider.no-route', message: 'No model is available for session ses_x' },
    }));
    startAgentEngine({ runtime: 'native' });
    const done = await finished(await queueAgentTask({ instruction: INSTRUCTION, check: CHECK }));
    expect(done.status).toBe('failed');
    expect(done.error?.message).toContain(
      'OpenCode could not finish the task: provider.no-route: No model is available for session ses_x',
    );
    expect(done.error?.message).toContain('check OPENCODE_MODEL in .env and the model key');
  });

  it('fails when the agent only answers in text, without using tools', async () => {
    fake = await startFakeOpenCode(() => ({
      text: 'Here is how you would create the folder: mkdir Aivanta-Test …',
    }));
    startAgentEngine();
    const done = await finished(await queueAgentTask({ instruction: 'Create a folder', check: null }));
    expect(done.status).toBe('failed');
    expect(done.error?.message).toBe(
      'OpenCode answered without using any tools, so nothing was done in the workspace',
    );
  });

  it('records a failed tool and still reports the outcome of the check', async () => {
    fake = await startFakeOpenCode(async () => {
      const reply = await performsTheTask();
      return {
        ...reply,
        tools: [
          { name: 'shell', input: {}, status: 'error', error: 'permission denied' },
          ...(reply.tools ?? []),
        ],
      };
    });
    startAgentEngine();
    const run = await queueAgentTask({ instruction: INSTRUCTION, check: CHECK });
    expect((await finished(run)).status).toBe('succeeded');
    expect(await logsOf(run)).toContain('warn: Tool failed: shell (permission denied)');
  });

  it('refuses every permission request the agent raises', async () => {
    fake = await startFakeOpenCode(async () => ({
      ...(await performsTheTask()),
      runMs: 400,
      permissions: [{ action: 'external_directory', resources: ['/etc/passwd'] }],
    }));
    startAgentEngine();
    const run = await queueAgentTask({ instruction: INSTRUCTION, check: CHECK });
    expect((await finished(run)).status).toBe('succeeded');
    expect(fake.permissionReplies.map((r) => r.decision)).toEqual(['reject']);
    expect(await logsOf(run)).toContain('warn: OpenCode asked to external_directory /etc/passwd: refused');
  });

  it('cancelling a running task interrupts the OpenCode session', async () => {
    fake = await startFakeOpenCode(() => ({ runMs: 20_000 }));
    startAgentEngine();
    const run = await queueAgentTask({ instruction: INSTRUCTION, check: CHECK });
    await waitFor(
      async () => fake?.sessions.size ?? 0,
      (n) => n > 0,
      10_000,
    );
    const running = await waitFor(
      () => getRun(h, run._id),
      (current) => current.status === 'running',
      10_000,
    );
    await h.repos.execution.cancel(h.ctx, running, new Date());
    await h.queue.cancel(run._id.toString());
    const done = await finished(run);
    expect(done.status).toBe('cancelled');
    await waitFor(
      async () => fake?.interrupts.length ?? 0,
      (n) => n > 0,
      10_000,
    );
    expect(fake.interrupts).toEqual([[...fake.sessions.keys()][0]]);
  });

  it('times out, and interrupts the agent', async () => {
    fake = await startFakeOpenCode(() => ({ runMs: 30_000 }));
    startAgentEngine();
    const done = await finished(await queueAgentTask({ instruction: INSTRUCTION, check: CHECK }, 1));
    expect(done.status).toBe('timed_out');
    await waitFor(
      async () => fake?.interrupts.length ?? 0,
      (n) => n > 0,
      10_000,
    );
  });

  it('reports a refused server password', async () => {
    fake = await startFakeOpenCode(performsTheTask);
    startAgentEngine({ password: 'not-the-right-password' });
    const done = await finished(await queueAgentTask({ instruction: INSTRUCTION, check: CHECK }));
    expect(done.status).toBe('failed');
    expect(done.error).toEqual({
      category: 'auth',
      message: 'OpenCode refused the server password (check OPENCODE_SERVER_PASSWORD)',
    });
  });

  it('reports an OpenCode server that is not running', async () => {
    startAgentEngine({ url: 'http://127.0.0.1:1', password: 'x'.repeat(20) });
    const done = await finished(await queueAgentTask({ instruction: INSTRUCTION, check: CHECK }));
    expect(done.status).toBe('failed');
    expect(done.error?.category).toBe('provider_unavailable');
    expect(done.error?.message).toContain('OpenCode is not reachable at http://127.0.0.1:1');
  });

  it('a worker without OpenCode never takes an agent run; it waits for the PC, then fails clearly (ADR-042)', async () => {
    startAgentEngine({ withExecutor: false });
    const run = await queueAgentTask({ instruction: INSTRUCTION, check: CHECK });
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect((await getRun(h, run._id)).status).toBe('queued');
    expect((await h.queue.get(run._id.toString()))?.type).toBe('agent_run');
    const maintenanceAt = (minutes: number) =>
      createMaintenance({
        config: {
          recoveryIntervalMs: 60_000,
          reconcileIntervalMs: 60_000,
          retentionIntervalMs: 60_000,
          retentionDays: 30,
          leaseMs: 3_000,
          agentWaitLimitMs: 10 * 60_000,
        },
        queue: h.queue,
        repos: h.repos,
        logger: silent,
        now: () => new Date(run.createdAt.getTime() + minutes * 60_000),
      });
    // Two minutes in, no worker that can run agents is online: the run says so and keeps waiting.
    expect((await maintenanceAt(2).reconcile()).agentRunsNoticed).toBe(1);
    expect((await getRun(h, run._id)).status).toBe('queued');
    expect(await logsOf(run)).toContain(
      'warn: Waiting for your PC: no Aivanta worker with OpenCode is running. Start it (pnpm dev or pnpm worker:supervise); this task fails if it cannot start within the hour.',
    );
    // Past the limit it fails instead of running late.
    expect((await maintenanceAt(11).reconcile()).agentRunsFailed).toBe(1);
    const done = await getRun(h, run._id);
    expect(done.status).toBe('failed');
    expect(done.error).toMatchObject({ category: 'worker_lost' });
    expect(done.error?.message).toMatch(/^Your PC's Aivanta worker was not available/);
  });

  it('a worker with OpenCode does not start an agent run that waited past the limit (ADR-042)', async () => {
    startAgentEngine({ url: 'http://127.0.0.1:1', agentWaitLimitMs: 0 });
    const done = await finished(await queueAgentTask({ instruction: INSTRUCTION, check: CHECK }));
    expect(done.status).toBe('failed');
    expect(done.error?.message).toMatch(/^Your PC's Aivanta worker was not available/);
    // It never reached OpenCode: no attempt was started.
    expect(done.attempt).toBe(0);
  });

  it('every agent session ends with the absolute-path edit denials, after all allows (design R-11)', () => {
    const last = AGENT_PERMISSIONS.slice(-3);
    expect(last).toEqual([
      { action: 'edit', resource: '*:*', effect: 'deny' },
      { action: 'edit', resource: '/*', effect: 'deny' },
      { action: 'edit', resource: '\\*', effect: 'deny' },
    ]);
    const lastAllow = AGENT_PERMISSIONS.map((r) => r.effect).lastIndexOf('allow');
    expect(lastAllow).toBeLessThan(AGENT_PERMISSIONS.length - 3);
  });
});

describe('agent task helpers', () => {
  it('keeps checked paths inside the workspace', () => {
    const root = path.resolve('/srv/agent-workspace');
    expect(resolveInWorkspace(root, 'Aivanta-Test/hello.txt')).toBe(
      path.join(root, 'Aivanta-Test', 'hello.txt'),
    );
    expect(() => resolveInWorkspace(root, '../secrets.txt')).toThrow('outside the workspace');
    expect(() => resolveInWorkspace(root, 'a/../../b')).toThrow('outside the workspace');
  });

  it('tells the agent to act with its tools inside the workspace only', () => {
    const prompt = agentPrompt('Do the thing', '/workspace', 'docker');
    expect(prompt).toContain('You are running in an isolated container. Your workspace is /workspace;');
    const native = agentPrompt('Do the thing', 'D:\\Aivanta-OpenCode-Test');
    expect(native).toContain('Your workspace is the folder D:\\Aivanta-OpenCode-Test. Work only inside it');
    expect(native).not.toContain('container');
    expect(prompt).toContain('do not only describe the steps');
    expect(prompt.endsWith('Task:\nDo the thing')).toBe(true);
  });

  it('denies everything by default and allows only the file tools', () => {
    expect(AGENT_PERMISSIONS[0]).toEqual({ action: '*', resource: '*', effect: 'deny' });
    const allowed = AGENT_PERMISSIONS.filter((r) => r.effect === 'allow').map((r) => r.action);
    expect(allowed).toEqual(['read', 'edit', 'write', 'list', 'glob', 'grep']);
    for (const action of ['shell', 'bash', 'webfetch', 'external_directory']) {
      expect(AGENT_PERMISSIONS.findLast((r) => r.action === action || r.action === '*')?.effect).toBe('deny');
    }
  });
});
