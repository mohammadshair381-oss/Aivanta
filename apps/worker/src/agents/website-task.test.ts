// Website tasks (ADR-046) through the real engine against a stand-in OpenCode server. While the
// "agent" works, the test acts as its browser: it uses the run's real proxy, reads the sign-in
// file and leaves a screenshot. Afterwards the browser, proxy and sign-in file must all be gone.
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { RunDoc } from '@aivanta/db';
import { createTestDatabase, type TestDatabase } from '@aivanta/db/testing';
import { runJob } from '@aivanta/queue';
import type { AgentTaskInput, AgentWebsiteRun } from '@aivanta/shared';
import { Types } from 'mongoose';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { type Engine, createEngine } from '../engine/engine';
import { ENGINE_DEFAULTS, type Harness, getRun, prepare, silent, waitFor } from '../engine/test-fixtures';
import { createAgentTaskExecutor } from './agent-executor';
import { type FakeOpenCode, type FakeReply, startFakeOpenCode } from './fake-opencode';
import { createOpenCodeClient } from './opencode-client';
import { WEBSITE_MCP_NAME, WEBSITE_PERMISSIONS } from './website-session';

const TERMINAL = ['succeeded', 'failed', 'timed_out', 'cancelled'];
const SESSION_ID = new Types.ObjectId().toString();
let db: TestDatabase;
let h: Harness;
let runsDir: string;
let fake: FakeOpenCode | null = null;
let site: Server;
let sitePort = 0;
let siteHits = 0;
let shots: string[];
const engines: Engine[] = [];

const resolveHost = async (host: string) => {
  if (host.endsWith('aivanta.test')) return ['127.0.0.1'];
  throw new Error(`no such host ${host}`);
};
const target = () => `http://shop.aivanta.test:${sitePort}/orders`;

beforeAll(async () => {
  db = await createTestDatabase(inject('mongoUri'), 'worker_website_tasks');
  site = createServer((_req, res) => {
    siteHits += 1;
    res.end('<title>Orders</title><p>Order 42: Paid</p>');
  });
  await new Promise<void>((done) => site.listen(0, '127.0.0.1', () => done()));
  sitePort = (site.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise((done) => site.close(done));
  await db.dropAndClose();
});
beforeEach(async () => {
  h = await prepare(db);
  runsDir = await mkdtemp(path.join(os.tmpdir(), 'aivanta-web-'));
  siteHits = 0;
  shots = [];
});
afterEach(async () => {
  await Promise.all(engines.splice(0).map((e) => e.stop(2_000)));
  await fake?.close();
  fake = null;
  await rm(runsDir, { recursive: true, force: true });
});

const arg = (command: string[], flag: string) => command[command.indexOf(flag) + 1]!;

/** A request through the run's proxy, as its browser would send it. */
function viaProxy(proxyUrl: string, url: string): Promise<number> {
  const proxy = new URL(proxyUrl);
  return new Promise((done) => {
    const req = httpRequest({ host: proxy.hostname, port: Number(proxy.port), path: url }, (res) => {
      res.resume();
      done(res.statusCode ?? 0);
    });
    req.on('error', () => done(-1));
    req.end();
  });
}

function website(overrides: Partial<AgentWebsiteRun> = {}): AgentTaskInput {
  return {
    instruction: 'Open my orders and tell me whether order 42 is paid',
    check: null,
    website: {
      url: target(),
      sessionId: null,
      steps: ['Open the orders page', 'Find order 42'],
      constraints: ['Do not change anything'],
      checks: [{ type: 'page_contains', text: 'Order 42: Paid' }],
      ...overrides,
    },
  };
}

async function queue(input: AgentTaskInput): Promise<RunDoc> {
  const { run } = await h.repos.runs.createQueued(h.ctx, {
    idempotencyKey: `web:${new Types.ObjectId().toString()}`,
    triggerId: null,
    triggerName: null,
    source: 'manual',
    target: { type: 'agent_task', id: new Types.ObjectId(), name: 'Order check', version: null },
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

function start(runtime: 'native' | 'docker' = 'native') {
  const executor = createAgentTaskExecutor({
    client: createOpenCodeClient({ baseUrl: fake!.url, password: fake!.password, requestTimeoutMs: 2_000 }),
    workspaceDir: runsDir,
    agentWorkspace: runtime === 'docker' ? '/workspace' : runsDir,
    runtime,
    website: {
      nodePath: process.execPath,
      launcherPath: path.join(runsDir, 'mcp-launcher.mjs'),
      chromiumPath: path.join(runsDir, 'chrome.exe'),
      runsDir,
      headless: true,
      resolveHost,
      // The fixture hosts live on this PC, so an admin allowance is what lets them through.
      allowedPrivateHosts: async () => ['shop.aivanta.test', 'sso.aivanta.test'],
      signIn: async (_ws, id) =>
        id === SESSION_ID
          ? { state: '{"cookies":[{"name":"sid"}],"origins":[]}', domains: ['sso.aivanta.test'] }
          : null,
      saveScreenshot: async (_run, _attempt, shot) =>
        void shots.push(`${shot.name} ${shot.type} ${shot.data.length}`),
    },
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
      workerId: `web-${engines.length}`,
      agentConcurrency: 2,
      hostname: 'test-pc',
    },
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
    20_000,
  );
const logsOf = async (run: RunDoc) =>
  (await h.repos.execution.logs(h.ctx, run._id)).map((l) => `${l.level}: ${l.message}`);

/** What the "agent" does: browse through the run's proxy, take a screenshot, report the page. */
const browses =
  (seen: Record<string, unknown>, snapshot = '- paragraph: Order 42: Paid') =>
  async ({ text }: { text: string }): Promise<FakeReply> => {
    const server = fake!.mcp.get(WEBSITE_MCP_NAME)!;
    const proxyUrl = arg(server.command, '--proxy-server');
    seen.prompt = text;
    seen.command = server.command;
    seen.connected = server.connected;
    seen.codemode = server.codemode;
    seen.target = await viaProxy(proxyUrl, target());
    seen.elsewhere = await viaProxy(proxyUrl, `http://evil.aivanta.test:${sitePort}/`);
    seen.sso = await viaProxy(proxyUrl, `http://sso.aivanta.test:${sitePort}/`);
    if (server.command.includes('--storage-state')) {
      seen.signIn = await readFile(arg(server.command, '--storage-state'), 'utf8');
    }
    await writeFile(
      path.join(arg(server.command, '--output-dir'), 'final.png'),
      Buffer.from([137, 80, 78, 71]),
    );
    return {
      tools: [
        { name: `${WEBSITE_MCP_NAME}_browser_navigate`, input: { url: target() }, output: 'navigated' },
        { name: `${WEBSITE_MCP_NAME}_browser_snapshot`, input: {}, output: snapshot },
      ],
      text: 'Order 42 is paid.',
    };
  };

describe('website tasks (ADR-046)', () => {
  it('runs the browser behind its own proxy, checks the page, and cleans everything up', async () => {
    const seen: Record<string, unknown> = {};
    fake = await startFakeOpenCode(browses(seen));
    start();
    const run = await queue(website({ sessionId: SESSION_ID }));
    const done = await finished(run);
    expect(done.status, done.error?.message).toBe('succeeded');
    expect(done.output?.text).toContain('Page evidence: the final page shows "Order 42: Paid"');

    // The browser: the launcher with a clean environment, the project's Chromium, sandboxed,
    // in-memory profile, no page tools, this run's proxy and output folder, offered tool by tool.
    const command = seen.command as string[];
    expect(command.slice(0, 2)).toEqual([process.execPath, path.join(runsDir, 'mcp-launcher.mjs')]);
    for (const flag of ['--headless', '--isolated', '--sandbox', '--no-webmcp', '--block-service-workers']) {
      expect(command).toContain(flag);
    }
    expect(arg(command, '--executable-path')).toBe(path.join(runsDir, 'chrome.exe'));
    expect(seen).toMatchObject({ connected: true, codemode: false });
    // Through the proxy: the target and the sign-in's SSO host pass; anything else is refused.
    expect(seen).toMatchObject({ target: 200, sso: 200, elsewhere: 403 });
    expect(seen.signIn).toBe('{"cookies":[{"name":"sid"}],"origins":[]}');
    expect(String(seen.prompt)).toContain(`Work only on shop.aivanta.test:${sitePort}`);
    expect(String(seen.prompt)).toContain('Never make purchases or payments');

    // The session: an empty folder, deny-by-default except the browser tools.
    const session = [...fake.sessions.values()][0]!;
    expect(session.body.permissions).toEqual(WEBSITE_PERMISSIONS);
    expect((session.body.location as { directory: string }).directory).toBe(
      path.join(runsDir, `${run._id.toString()}-1`, 'website', 'session'),
    );

    // Afterwards: browser removed, proxy stopped, sign-in file deleted, screenshot kept.
    expect(fake.mcpCalls).toEqual([
      `add ${WEBSITE_MCP_NAME}`,
      `connect ${WEBSITE_MCP_NAME}`,
      `remove ${WEBSITE_MCP_NAME}`,
    ]);
    expect(await viaProxy(arg(command, '--proxy-server'), target())).toBe(-1);
    expect(existsSync(arg(command, '--storage-state'))).toBe(false);
    expect(shots).toEqual(['final.png image/png 4']);
    const logs = await logsOf(run);
    expect(
      logs.some((l) => l.startsWith('warn: Browser closed. Network:') && l.includes('evil.aivanta.test')),
    ).toBe(true);
  });

  it('fails when the final page does not show the expected text, and still cleans up', async () => {
    const seen: Record<string, unknown> = {};
    fake = await startFakeOpenCode(browses(seen, '- paragraph: Order 42: Unpaid'));
    start();
    const done = await finished(await queue(website()));
    expect(done.status).toBe('failed');
    expect(done.error?.message).toContain('The final page does not show "Order 42: Paid"');
    expect(fake.mcp.size).toBe(0);
    expect(fake.interrupts).toHaveLength(0);
  });

  it('runs one website task at a time on a PC; the next one waits for the browser', async () => {
    const spans: Array<[number, number]> = [];
    fake = await startFakeOpenCode(async () => {
      const began = Date.now();
      await new Promise((r) => setTimeout(r, 400));
      spans.push([began, Date.now()]);
      return {
        tools: [{ name: `${WEBSITE_MCP_NAME}_browser_snapshot`, input: {}, output: 'Order 42: Paid' }],
        text: 'done',
        runMs: 600,
      };
    });
    start();
    const first = await queue(website());
    const second = await queue(website());
    const [a, b] = await Promise.all([finished(first), finished(second)]);
    expect([a.status, b.status]).toEqual(['succeeded', 'succeeded']);
    // Never two browsers at once: each run registered and removed the browser in turn.
    expect(fake.mcpCalls).toEqual([
      `add ${WEBSITE_MCP_NAME}`,
      `connect ${WEBSITE_MCP_NAME}`,
      `remove ${WEBSITE_MCP_NAME}`,
      `add ${WEBSITE_MCP_NAME}`,
      `connect ${WEBSITE_MCP_NAME}`,
      `remove ${WEBSITE_MCP_NAME}`,
    ]);
    const waited = [...(await logsOf(first)), ...(await logsOf(second))];
    expect(waited).toContain('info: Waiting for the browser: another website task is running on this PC');
  });

  it('refuses a missing sign-in and the container runtime, before any browser starts', async () => {
    fake = await startFakeOpenCode(() => ({ text: 'never' }));
    start();
    const gone = await finished(await queue(website({ sessionId: new Types.ObjectId().toString() })));
    expect(gone.error?.message).toBe('The saved sign-in for this task no longer exists');
    await Promise.all(engines.splice(0).map((e) => e.stop(2_000)));
    start('docker');
    const docker = await finished(await queue(website()));
    expect(docker.error?.message).toMatch(/need the native OpenCode runtime/);
    expect(fake.mcpCalls).toEqual([]);
    expect(siteHits).toBe(0);
    expect(await readdir(runsDir)).not.toContain('never');
  });
});
