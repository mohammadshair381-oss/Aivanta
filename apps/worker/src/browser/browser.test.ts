// Browser automation against the local fixture site only (P9-12): steps, extraction, failures with
// screenshots, secrets masking, session profiles, network safety, downloads, timeouts, pooling.
import { type ChildProcess, fork } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keyring, createLocalArtifactStore, generateMasterKey } from '@triggerx/core';
import { type BrowserTaskSnapshotDoc, type RunDoc, secretAad } from '@triggerx/db';
import { type TestDatabase, createTestDatabase } from '@triggerx/db/testing';
import { JOB_TYPES, runJob } from '@triggerx/queue';
import type { BrowserStepInput } from '@triggerx/shared';
import { browserStepSchema } from '@triggerx/shared';
import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createEngine, type Engine } from '../engine/engine';
import { createPromptExecutor } from '../engine/prompt-executor';
import {
  type Harness,
  ENGINE_DEFAULTS,
  createPrompt,
  getRun,
  prepare,
  silent,
  waitFor,
} from '../engine/test-fixtures';
import { createBrowserExecutor } from './browser-executor';
import { captureState, saveSessionProfile } from './capture-session';
import { createBrowserPool } from './pool';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const artifactsDir = path.join(root, '.data', 'test-artifacts', `browser-${Date.now()}`);
const keyring = Keyring.fromStrings(generateMasterKey('browser-test'));
const store = createLocalArtifactStore(artifactsDir);

let db: TestDatabase;
let site: ChildProcess;
let siteUrl = '';
const pool = createBrowserPool({ recycleAfterRuns: 3, maxHeapMb: 512, logger: silent });

function startSite(): Promise<string> {
  site = fork(path.join(root, 'tests', 'e2e', 'fixtures', 'site-server.mjs'), [], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  return new Promise((resolve) =>
    site.on(
      'message',
      (m: { type?: string; url?: string }) => m.type === 'ready' && resolve(m.url as string),
    ),
  );
}

beforeAll(async () => {
  db = await createTestDatabase(inject('mongoUri'), 'worker_browser');
  siteUrl = await startSite();
}, 60_000);

afterAll(async () => {
  await pool.close();
  site.kill();
  await db.dropAndClose();
});

function engineFor(h: Harness): Engine {
  const promptExecutor = createPromptExecutor({ repos: h.repos, keyring });
  const engine = createEngine({
    config: { ...ENGINE_DEFAULTS, workerId: 'browser-test', browserConcurrency: 2 },
    queue: h.queue,
    repos: h.repos,
    executors: {
      prompt: promptExecutor,
      browser_task: createBrowserExecutor({
        repos: h.repos,
        pool,
        store,
        keyring,
        retentionDays: 30,
        promptExecutor,
      }),
    },
    logger: silent,
    random: () => 0.5,
  });
  engine.start();
  return engine;
}

async function harness(options: { allowLocal?: boolean } = {}) {
  const h = await prepare(db);
  if (options.allowLocal !== false) {
    await h.repos.settings.set(h.ctx, 'browserNetwork', { allowedPrivateHosts: ['127.0.0.1'] }, null);
  }
  return h;
}

/** Steps as written in the tests; IDs are added when the task is created. */
type StepDraft = BrowserStepInput extends infer S ? (S extends unknown ? Omit<S, 'id'> : never) : never;

async function createTask(h: Harness, steps: StepDraft[], content: Partial<BrowserTaskSnapshotDoc> = {}) {
  const id = new Types.ObjectId();
  await h.repos.browserTasks.create(
    h.ctx,
    id,
    {
      name: `Task ${id.toString().slice(-6)}`,
      description: '',
      tags: [],
      startUrl: `${siteUrl}/`,
      steps: steps.map((s, i) => browserStepSchema.parse({ ...s, id: `s${i}` })) as Array<
        Record<string, unknown>
      >,
      variables: [],
      viewport: { width: 1024, height: 700 },
      timeoutSeconds: 60,
      stepTimeoutMs: 5_000,
      allowedDomains: [],
      sessionProfileId: null,
      captureHtml: false,
      ...content,
    },
    '',
    { id: null, name: 'Test' },
  );
  return id;
}

async function runTask(
  h: Harness,
  taskId: Types.ObjectId,
  context: Record<string, unknown> = {},
): Promise<RunDoc> {
  const { run } = await h.repos.runs.createQueued(h.ctx, {
    idempotencyKey: `t:${new Types.ObjectId().toString()}`,
    triggerId: null,
    triggerName: null,
    source: 'manual',
    target: { type: 'browser_task', id: taskId, name: 'Task', version: 1 },
    maxAttempts: 1,
    chainDepth: 0,
    parentRunId: null,
    input: {},
    context,
    scheduledFor: null,
    retry: { maxAttempts: 1, backoff: 'fixed', initialDelaySeconds: 1, maxDelaySeconds: 1 },
    timeoutSeconds: 120,
    concurrencyPolicy: 'allow',
    outputActions: [{ type: 'store' }],
    createdBy: null,
  });
  await h.queue.enqueue(
    runJob({
      id: run._id.toString(),
      workspaceId: h.ctx.workspaceId,
      maxAttempts: 1,
      targetType: 'browser_task',
    }),
  );
  const engine = engineFor(h);
  try {
    return await waitFor(
      () => getRun(h, run._id),
      (r) => ['succeeded', 'failed', 'timed_out', 'cancelled'].includes(r.status),
      60_000,
    );
  } finally {
    await engine.stop(5_000);
  }
}

const css = (value: string) => ({ by: 'css' as const, value, name: null });
const stepsOf = (h: Harness, run: RunDoc) => h.repos.artifacts.steps(h.ctx, run._id);

describe('steps on the fixture site (P9-03, P9-04)', () => {
  it('logs in with a secret, reads data, takes a screenshot; the secret never appears', async () => {
    const h = await harness();
    await h.repos.secrets.create(h.ctx, {
      id: new Types.ObjectId(),
      name: 'SHOP_PASSWORD',
      description: '',
      encryptedValue: keyring.encrypt('correct-horse', secretAad(h.ctx.workspaceId, 'SHOP_PASSWORD')),
      preview: '13 characters',
      by: null,
    });
    const taskId = await createTask(h, [
      { type: 'click', selector: { by: 'text', value: 'Log in', name: null } },
      { type: 'fill', selector: css('#username'), value: 'demo' },
      { type: 'fill', selector: css('#password'), value: '{{ secrets.SHOP_PASSWORD }}' },
      { type: 'click', selector: { by: 'role', value: 'button', name: 'Sign in' } },
      { type: 'assert', condition: 'text_contains', selector: css('#welcome'), value: 'Welcome back' },
      { type: 'extract', selector: css('[data-testid="balance"]'), what: 'text', saveAs: 'balance' },
      { type: 'set_variable', name: 'echo', value: 'pw={{ secrets.SHOP_PASSWORD }}' },
      { type: 'screenshot', target: 'page', fullPage: true },
    ]);
    const run = await runTask(h, taskId);
    expect(run.status, JSON.stringify(run.error)).toBe('succeeded');
    expect(run.output?.json).toMatchObject({ balance: 'Balance: 42.50 EUR', echo: 'pw=correct-horse' });
    const steps = await stepsOf(h, run);
    expect(steps.map((s) => s.status)).toEqual(Array(8).fill('succeeded'));
    const everything = JSON.stringify([steps, await h.repos.execution.logs(h.ctx, run._id)]);
    expect(everything).not.toContain('correct-horse');
    expect(steps[6]!.detail).toBe('echo = pw=••••');
    const shot = await h.repos.artifacts.get(h.ctx, steps[7]!.screenshotId!.toString());
    expect(shot).toMatchObject({ kind: 'screenshot', contentType: 'image/png' });
    expect((await store.get(shot!.storageKey))?.subarray(1, 4).toString()).toBe('PNG');
  }, 90_000);

  it('reads a table, each row, and follows pagination', async () => {
    const h = await harness();
    const taskId = await createTask(
      h,
      [
        { type: 'extract', selector: css('#products'), what: 'table', saveAs: 'page1' },
        { type: 'click', selector: css('#next') },
        { type: 'wait_for', mode: 'url', url: 'page=2' },
        {
          type: 'for_each_element',
          selector: css('tr.product'),
          max: 3,
          fields: [
            { name: 'sku', selector: '.sku', what: 'text' },
            { name: 'price', selector: '.price', what: 'text' },
          ],
          saveAs: 'rows',
        },
        { type: 'extract', selector: css('td.name'), what: 'list', saveAs: 'names' },
      ],
      { startUrl: `${siteUrl}/products?page=1` },
    );
    const run = await runTask(h, taskId);
    expect(run.status, JSON.stringify(run.error)).toBe('succeeded');
    const out = run.output?.json as {
      page1: Array<Record<string, string>>;
      rows: unknown[];
      names: string[];
    };
    expect(out.page1).toHaveLength(10);
    expect(out.page1[0]).toEqual({ SKU: 'SKU-001', Name: 'Kettle 1', Price: '19.99' });
    expect(out.rows).toEqual([
      { sku: 'SKU-011', price: '54.99' },
      { sku: 'SKU-012', price: '58.49' },
      { sku: 'SKU-013', price: '61.99' },
    ]);
    expect(out.names).toHaveLength(10);
  }, 90_000);

  it('waits for dynamic content, fills a form, and runs only up to step N', async () => {
    const h = await harness();
    const taskId = await createTask(h, [
      { type: 'goto', url: `${siteUrl}/dynamic` },
      {
        type: 'wait_for',
        mode: 'selector',
        selector: { by: 'text', value: 'Loaded: 3 new messages', name: null },
      },
      { type: 'goto', url: `${siteUrl}/form` },
      { type: 'fill', selector: css('#name'), value: 'Ada' },
      { type: 'select', selector: css('#size'), value: 'l' },
      { type: 'check', selector: css('#gift'), checked: true },
      { type: 'click', selector: { by: 'text', value: 'Place order', name: null } },
      { type: 'extract', selector: css('#r-size'), what: 'text', saveAs: 'size' },
    ]);
    const full = await runTask(h, taskId);
    expect(full.status, JSON.stringify(full.error)).toBe('succeeded');
    expect(full.output?.json).toMatchObject({ size: 'l' });
    const partial = await runTask(h, taskId, { upToStep: 2 });
    expect(partial.status).toBe('succeeded');
    expect((await stepsOf(h, partial)).map((s) => s.index)).toEqual([1, 2]);
  }, 90_000);
});

describe('remaining step types (P9-03)', () => {
  it('presses keys, hovers, scrolls, reads attributes and HTML, screenshots an element and extracts with AI', async () => {
    const h = await harness();
    const promptId = await createPrompt(h, 'mock-json', 'json');
    const taskId = await createTask(h, [
      { type: 'wait_for', mode: 'network_idle' },
      { type: 'hover', selector: css('nav a[href="/form"]') },
      {
        type: 'extract',
        selector: css('nav a[href="/form"]'),
        what: 'attribute',
        attribute: 'href',
        saveAs: 'formLink',
      },
      { type: 'extract', selector: css('nav ul'), what: 'html', saveAs: 'navHtml' },
      { type: 'scroll', to: 'bottom' },
      { type: 'scroll', to: 'element', selector: css('h1') },
      { type: 'screenshot', target: 'element', selector: css('nav') },
      { type: 'goto', url: `${siteUrl}/form` },
      { type: 'fill', selector: css('#name'), value: 'Grace' },
      { type: 'press', selector: css('#name'), key: 'Enter' },
      { type: 'wait_for', mode: 'url', url: '/form/result' },
      {
        type: 'ai_extract',
        promptId: promptId.toString(),
        inputVariable: 'topic',
        source: 'selector',
        selector: css('#summary'),
        saveAs: 'ai',
      },
    ]);
    const run = await runTask(h, taskId);
    expect(run.status, JSON.stringify(run.error)).toBe('succeeded');
    const output = run.output?.json as Record<string, unknown>;
    expect(output.formLink).toBe('/form');
    expect(String(output.navHtml)).toContain('<a href="/login">Log in</a>');
    // The Mock provider answers with JSON shaped by the prompt's schema; it was validated.
    expect(output.ai).toEqual({ echo: expect.any(String) });
    const steps = await stepsOf(h, run);
    expect(steps.map((st) => st.status)).toEqual(Array(12).fill('succeeded'));
    expect(steps[6]?.screenshotId).not.toBeNull();
  }, 90_000);
});

describe('failures (P9-04)', () => {
  it('reports the step, selector and error with a screenshot, and skips the rest', async () => {
    const h = await harness();
    const taskId = await createTask(h, [
      { type: 'goto', url: `${siteUrl}/broken` },
      { type: 'click', selector: css('#does-not-exist'), timeoutMs: 800, retries: 1 },
      { type: 'screenshot', target: 'page' },
    ]);
    const run = await runTask(h, taskId);
    expect(run.status).toBe('failed');
    expect(run.error?.message).toMatch(/^Step 2 \(css=#does-not-exist\) failed: .*Timeout 800ms/);
    const steps = await stepsOf(h, run);
    expect(steps.map((s) => s.status)).toEqual(['succeeded', 'failed', 'skipped']);
    expect(steps[1]).toMatchObject({
      selector: 'css=#does-not-exist',
      screenshotId: expect.any(Types.ObjectId),
    });
  }, 90_000);

  it('stops a task that exceeds its time limit', async () => {
    const h = await harness();
    const taskId = await createTask(
      h,
      [{ type: 'goto', url: `${siteUrl}/slow?ms=20000`, timeoutMs: 30_000 }],
      { timeoutSeconds: 10 },
    );
    const started = Date.now();
    const run = await runTask(h, taskId);
    expect(run.status).toBe('failed');
    expect(run.error).toMatchObject({ category: 'timeout' });
    expect(Date.now() - started).toBeLessThan(25_000);
  }, 90_000);
});

describe('network safety (P9-09)', () => {
  it('refuses private hosts unless an admin allows them', async () => {
    const h = await harness({ allowLocal: false });
    const run = await runTask(h, await createTask(h, [{ type: 'screenshot', target: 'page' }]));
    expect(run.status).toBe('failed');
    expect(run.error?.message).toMatch(/127\.0\.0\.1 is a private or loopback address/);
  }, 90_000);

  it('blocks cloud-metadata redirects, other domains and downloads', async () => {
    const h = await harness();
    const metadata = await runTask(
      h,
      await createTask(h, [{ type: 'goto', url: `${siteUrl}/to-metadata`, timeoutMs: 5_000 }]),
    );
    expect(metadata.status).toBe('failed');
    expect(metadata.error?.message).toMatch(/169\.254\.169\.254/);

    const mixed = await runTask(
      h,
      await createTask(h, [
        { type: 'goto', url: `${siteUrl}/external-image` },
        { type: 'goto', url: `${siteUrl}/download-page` },
        { type: 'click', selector: css('#get') },
        { type: 'wait_for', mode: 'time', ms: 500 },
      ]),
    );
    expect(mixed.status, JSON.stringify(mixed.error)).toBe('succeeded');
    const logs = (await h.repos.execution.logs(h.ctx, mixed._id)).map((l) => l.message).join('\n');
    expect(logs).toMatch(/Blocked request: other\.example is not in the task's allowed domains/);
    expect((await h.repos.artifacts.forRun(h.ctx, mixed._id)).length).toBe(0);
  }, 90_000);
});

describe('session profiles (P9-07)', () => {
  it('captures a signed-in session and reuses it', async () => {
    const h = await harness();
    // Sign in once (headless, scripted here; people do it by hand in the capture window).
    const state = await captureState(`${siteUrl}/login`, { headless: true, autoCloseMs: 10 });
    expect(state.cookies).toEqual([]);
    const login = await fetch(`${siteUrl}/login`, {
      method: 'POST',
      body: 'username=demo&password=correct-horse',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      redirect: 'manual',
    });
    const cookie = /session=([^;]+)/.exec(login.headers.get('set-cookie') ?? '')?.[1] ?? '';
    const profile = await saveSessionProfile(h.repos, keyring, h.ctx, {
      name: 'Fixture login',
      description: '',
      state: {
        cookies: [
          {
            name: 'session',
            value: cookie,
            domain: '127.0.0.1',
            path: '/',
            expires: -1,
            httpOnly: true,
            secure: false,
            sameSite: 'Lax',
          },
        ],
        origins: [],
      },
      source: 'capture',
      by: null,
    });
    expect(profile).toMatchObject({ cookieCount: 1, domains: ['127.0.0.1'] });
    const taskId = await createTask(
      h,
      [{ type: 'extract', selector: css('#welcome'), what: 'text', saveAs: 'who' }],
      {
        startUrl: `${siteUrl}/account`,
        sessionProfileId: profile._id,
      },
    );
    const run = await runTask(h, taskId);
    expect(run.status, JSON.stringify(run.error)).toBe('succeeded');
    expect(run.output?.json).toEqual({ who: 'Welcome back, demo' });
  }, 90_000);
});

describe('pooling and lanes (P9-05)', () => {
  it('recycles the browser after N runs and uses the browser lane', async () => {
    const h = await harness();
    const before = pool.stats().launches;
    const taskId = await createTask(h, [
      { type: 'extract', selector: css('h1'), what: 'text', saveAs: 'title' },
    ]);
    let last: RunDoc | null = null;
    for (let i = 0; i < 4; i += 1) {
      last = await runTask(h, taskId);
      expect(last.status).toBe('succeeded');
    }
    expect(pool.stats().launches - before).toBeGreaterThanOrEqual(1);
    // The run went through the browser lane.
    expect((await h.queue.get((last as RunDoc)._id.toString()))?.type).toBe(JOB_TYPES.browserRun);
  }, 120_000);
});
