// Performance check (P12-10), run with `pnpm perf` after `pnpm build`:
//  - API p95 for list, detail and write endpoints at 50 concurrent virtual users, on the
//    production build (`dist/main.js`, NODE_ENV=production) and a local in-memory replica set,
//    so the numbers measure the application, not the network to Atlas;
//  - dashboard Largest Contentful Paint of the production web build (live mode, Chromium);
//  - initial JavaScript size (the same rule as apps/web/scripts/check-bundle.mjs).
// The report goes to docs/reports/performance.md. Nothing outside localhost is contacted.
import { type ChildProcess, fork, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { chromium } from '@playwright/test';
import { generateMasterKey } from '@triggerx/core';
import { createDatabase } from '@triggerx/db';
import { childProcessEnv, startTestReplSet } from '@triggerx/db/testing';

const DURATION_S = Number(process.env.PERF_SECONDS ?? 60);
const VUS = Number(process.env.PERF_VUS ?? 50);
/**
 * Pause between one user's requests: about 1 s by default, the virtual-user model P12-10 uses
 * (decision D6). PERF_THINK_MS=0 fires back-to-back to measure saturation capacity.
 */
const THINK_MS = Number(process.env.PERF_THINK_MS ?? 1_000);
/** API processes sharing the load, as several instances behind a load balancer would. */
const INSTANCES = Math.max(1, Number(process.env.PERF_API_INSTANCES ?? 1));
const API_PORT = 4030;
const WEB_PORT = 5181;
const API = `http://localhost:${API_PORT}`;
const WEB = `http://localhost:${WEB_PORT}`;
const BUDGET = { apiP95Ms: 150, lcpMs: 2_500, initialJsKb: 300 };
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const webDir = path.join(root, 'apps', 'web');
const log = (message: string, data: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), message, ...data }));

function startApi(env: Record<string, string>): Promise<ChildProcess> {
  const child = fork(path.join(root, 'apps', 'api', 'dist', 'main.js'), [], {
    cwd: path.join(root, 'apps', 'api'),
    // Plain node, as in production (fork would otherwise inherit this harness's tsx loader).
    // PERF_PROFILE=1 writes a CPU profile of the API to .cache/perf-profile/.
    execArgv: process.env.PERF_PROFILE
      ? ['--cpu-prof', `--cpu-prof-dir=${path.join(root, '.cache', 'perf-profile')}`]
      : [],
    env: childProcessEnv(env),
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let tail = '';
  child.stdout?.on('data', (c: Buffer) => (tail = (tail + c.toString()).slice(-3_000)));
  child.stderr?.on('data', (c: Buffer) => (tail = (tail + c.toString()).slice(-3_000)));
  return new Promise((resolve, reject) => {
    child.on('message', (m: { type?: string }) => m.type === 'ready' && resolve(child));
    child.once('exit', (code) => reject(new Error(`api exited (${code}):\n${tail}`)));
  });
}

const percentile = (sorted: number[], p: number) =>
  sorted.length ? (sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] as number) : 0;

async function main() {
  const replSet = await startTestReplSet();
  const dbName = `perf_${randomBytes(4).toString('hex')}`;
  const apiEnv = (port: number) => ({
    NODE_ENV: 'production',
    MONGODB_URI: replSet.uri,
    MONGODB_DB_NAME: dbName,
    DB_AUTO_MIGRATE: 'true',
    API_PORT: String(port),
    WEB_ORIGINS: WEB,
    PUBLIC_API_URL: API,
    // Plain HTTP on localhost: the browser must be able to keep the session cookie.
    COOKIE_SECURE: 'false',
    LOG_LEVEL: 'warn',
    API_RATE_LIMIT_PER_MINUTE: '10000000',
    AUTH_RATE_LIMIT_PER_15_MIN: '100000',
    TRIGGERX_MASTER_KEY: generateMasterKey('perf'),
    ARTIFACTS_DIR: path.join(root, '.data', 'perf-artifacts'),
    ...(process.env.PERF_MONGODB_MAX_POOL_SIZE
      ? { MONGODB_MAX_POOL_SIZE: process.env.PERF_MONGODB_MAX_POOL_SIZE }
      : {}),
  });
  const apis = [await startApi(apiEnv(API_PORT))];
  for (let n = 1; n < INSTANCES; n += 1)
    apis.push(await startApi({ ...apiEnv(API_PORT + n), DB_AUTO_MIGRATE: 'false' }));

  // ── Seed through the API (and runs directly, as the worker would write them) ──
  let cookie = '';
  let csrf = '';
  const call = async (method: string, route: string, body?: unknown) => {
    const res = await fetch(`${API}${route}`, {
      method,
      headers: {
        origin: WEB,
        cookie,
        'x-csrf-token': csrf,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.getSetCookie();
    if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
    const text = await res.text();
    return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
  };
  const admin = { name: 'Perf Admin', email: 'perf@example.com', password: 'performance test 2026' };
  csrf = String((await call('POST', '/api/auth/register', admin)).body.csrfToken);
  const provider = String(
    (await call('POST', '/api/providers', { name: 'Mock', type: 'mock', defaultModel: 'mock-echo' })).body.id,
  );
  const promptBody = (name: string) => ({
    name,
    description: 'Performance seed',
    tags: ['perf'],
    systemPrompt: '',
    template: 'Summarise {{ topic }}',
    variables: [
      { name: 'topic', type: 'string', required: true, defaultValue: null, description: '', options: [] },
    ],
    settings: {
      connectionId: provider,
      model: 'mock-echo',
      temperature: null,
      maxTokens: null,
      topP: null,
      outputFormat: 'text',
      jsonSchema: null,
    },
    note: '',
  });
  const promptIds: string[] = [];
  const triggerIds: string[] = [];
  for (let i = 0; i < 40; i += 1) {
    const id = String((await call('POST', '/api/prompts', promptBody(`Seed prompt ${i}`))).body.id);
    promptIds.push(id);
    const trigger = await call('POST', '/api/triggers', {
      name: `Seed trigger ${i}`,
      type: 'manual',
      target: { type: 'prompt', id, versionPolicy: 'latest', version: null },
      inputMapping: { topic: { source: 'static', value: 'performance' } },
    });
    triggerIds.push(String(trigger.body.id));
  }
  const db = createDatabase({ uri: replSet.uri, dbName });
  await db.connect();
  const ws = (await db.connection.collection('workspaces').findOne({}))?._id;
  const now = Date.now();
  const statuses = ['succeeded', 'succeeded', 'succeeded', 'failed', 'timed_out', 'cancelled'];
  const runs = Array.from({ length: 5_000 }, (_, i) => {
    const created = new Date(now - i * 60_000);
    const t = i % triggerIds.length;
    return {
      workspaceId: ws,
      idempotencyKey: `perf:${i}`,
      triggerId: new db.mongoose.Types.ObjectId(triggerIds[t]),
      triggerName: `Seed trigger ${t}`,
      source: 'manual',
      target: {
        type: 'prompt',
        id: new db.mongoose.Types.ObjectId(promptIds[t]),
        name: `Seed prompt ${t}`,
        version: 1,
      },
      status: statuses[i % statuses.length],
      attempt: 1,
      maxAttempts: 3,
      chainDepth: 0,
      parentRunId: null,
      input: { topic: 'performance' },
      context: {},
      scheduledFor: null,
      retry: { maxAttempts: 3, backoff: 'exponential', initialDelaySeconds: 30, maxDelaySeconds: 600 },
      timeoutSeconds: 300,
      concurrencyPolicy: 'allow',
      outputActions: [{ type: 'store' }],
      createdBy: null,
      startedAt: created,
      finishedAt: new Date(created.getTime() + 1_200),
      durationMs: 1_200,
      inputTokens: 120,
      outputTokens: 80,
      costMicroUsd: 150,
      error: null,
      deadLettered: false,
      output: { format: 'text', text: 'Mock response: performance' },
      provider: { connectionId: new db.mongoose.Types.ObjectId(provider), name: 'Mock', type: 'mock' },
      model: 'mock-echo',
      history: [{ status: 'queued', at: created, attempt: 0, note: null }],
      createdAt: created,
      updatedAt: created,
    };
  });
  await db.connection.collection('runs').insertMany(runs);
  const runIds = (
    await db.connection
      .collection('runs')
      .find({}, { projection: { _id: 1 } })
      .limit(500)
      .toArray()
  ).map((r) => r._id.toString());
  log('seeded', { prompts: promptIds.length, triggers: triggerIds.length, runs: runs.length });

  // ── Load: VUS virtual users, one shared admin session, a realistic mix ──
  const pick = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)] as T;
  type Op = { key: string; kind: 'list' | 'detail' | 'write'; weight: number; run: () => Promise<number> };
  let turn = 0;
  const timed = async (method: string, route: string, body?: unknown) => {
    // Round-robin over the API instances, like a load balancer.
    const base = `http://localhost:${API_PORT + (turn++ % INSTANCES)}`;
    const start = performance.now();
    const res = await fetch(`${base}${route}`, {
      method,
      headers: {
        origin: WEB,
        cookie,
        'x-csrf-token': csrf,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    await res.arrayBuffer();
    if (res.status >= 400) throw new Error(`${method} ${route} → ${res.status}`);
    return performance.now() - start;
  };
  let created = 0;
  const ops: Op[] = [
    {
      key: 'GET /api/runs (page of 50)',
      kind: 'list',
      weight: 20,
      run: () => timed('GET', '/api/runs?pageSize=50'),
    },
    {
      key: 'GET /api/runs?status=failed',
      kind: 'list',
      weight: 6,
      run: () => timed('GET', '/api/runs?status=failed&pageSize=50'),
    },
    {
      key: 'GET /api/runs/:id',
      kind: 'detail',
      weight: 14,
      run: () => timed('GET', `/api/runs/${pick(runIds)}`),
    },
    {
      key: 'GET /api/prompts',
      kind: 'list',
      weight: 10,
      run: () => timed('GET', '/api/prompts?pageSize=100'),
    },
    {
      key: 'GET /api/prompts/:id',
      kind: 'detail',
      weight: 8,
      run: () => timed('GET', `/api/prompts/${pick(promptIds)}`),
    },
    {
      key: 'GET /api/triggers',
      kind: 'list',
      weight: 10,
      run: () => timed('GET', '/api/triggers?pageSize=100'),
    },
    {
      key: 'GET /api/triggers/:id',
      kind: 'detail',
      weight: 8,
      run: () => timed('GET', `/api/triggers/${pick(triggerIds)}`),
    },
    {
      key: 'GET /api/dashboard/summary',
      kind: 'list',
      weight: 4,
      run: () => timed('GET', '/api/dashboard/summary'),
    },
    {
      key: 'POST /api/prompts (create)',
      kind: 'write',
      weight: 4,
      run: () =>
        timed(
          'POST',
          '/api/prompts',
          promptBody(`Load prompt ${(created += 1)}-${randomBytes(3).toString('hex')}`),
        ),
    },
    {
      key: 'PUT /api/triggers/:id/enabled',
      kind: 'write',
      weight: 4,
      run: () => timed('PUT', `/api/triggers/${pick(triggerIds)}/enabled`, { enabled: Math.random() < 0.5 }),
    },
    {
      key: 'POST /api/triggers/:id/run (Run now)',
      kind: 'write',
      weight: 2,
      run: () => timed('POST', `/api/triggers/${pick(triggerIds)}/run`, { input: {} }),
    },
  ];
  const weighted = ops.flatMap((op) => Array.from({ length: op.weight }, () => op));
  const samples = new Map<string, number[]>(ops.map((op) => [op.key, []]));
  const errors = new Map<string, number>();
  // Warm-up (JIT, connection pool), not measured.
  for (const op of ops) await op.run();
  const endAt = Date.now() + DURATION_S * 1_000;
  await Promise.all(
    Array.from({ length: VUS }, async () => {
      while (Date.now() < endAt) {
        const op = pick(weighted);
        try {
          samples.get(op.key)?.push(await op.run());
        } catch {
          errors.set(op.key, (errors.get(op.key) ?? 0) + 1);
        }
        if (THINK_MS) await new Promise((resolve) => setTimeout(resolve, THINK_MS * (0.5 + Math.random())));
      }
    }),
  );
  const rows = ops.map((op) => {
    const sorted = [...(samples.get(op.key) ?? [])].sort((a, b) => a - b);
    return {
      key: op.key,
      kind: op.kind,
      count: sorted.length,
      p50: percentile(sorted, 0.5),
      p95: percentile(sorted, 0.95),
      p99: percentile(sorted, 0.99),
      errors: errors.get(op.key) ?? 0,
    };
  });
  const totalRequests = rows.reduce((n, r) => n + r.count, 0);
  log('load done', { requests: totalRequests, rps: Math.round(totalRequests / DURATION_S) });

  // ── Web: production build in live mode against this API, served by serve.mjs ──
  const require = createRequire(path.join(webDir, 'package.json'));
  const viteBin = path.join(path.dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
  const outDir = 'dist-perf';
  const build = spawnSync(process.execPath, [viteBin, 'build', '--outDir', outDir, '--emptyOutDir'], {
    cwd: webDir,
    env: childProcessEnv({ VITE_API_MODE: 'live', VITE_API_URL: API }),
    encoding: 'utf8',
  });
  if (build.status !== 0) throw new Error(`web build failed:\n${build.stdout}\n${build.stderr}`);
  const { startWebServer } = (await import(pathToFileURL(path.join(webDir, 'serve.mjs')).href)) as {
    startWebServer: (o: { dist: string; port: number }) => Promise<{ close: () => Promise<void> }>;
  };
  const web = await startWebServer({ dist: path.join(webDir, outDir), port: WEB_PORT });

  const html = readFileSync(path.join(webDir, outDir, 'index.html'), 'utf8');
  const initial = new Set<string>();
  for (const m of html.matchAll(/<script[^>]+type="module"[^>]+src="([^"]+)"/g)) initial.add(m[1] as string);
  for (const m of html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="([^"]+)"/g))
    initial.add(m[1] as string);
  const initialJsKb =
    [...initial].reduce(
      (n, f) => n + gzipSync(readFileSync(path.join(webDir, outDir, f.replace(/^\//, '')))).length,
      0,
    ) / 1024;

  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.goto(`${WEB}/login`);
  await page.getByLabel('Email').fill(admin.email);
  await page.getByLabel('Password').fill(admin.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { level: 1, name: 'Dashboard' }).waitFor();
  const lcps: number[] = [];
  for (let i = 0; i < 5; i += 1) {
    const fresh = await context.newPage();
    await fresh.goto(`${WEB}/`, { waitUntil: 'load' });
    await fresh.getByRole('heading', { level: 1, name: 'Dashboard' }).waitFor();
    await fresh.waitForTimeout(500);
    const lcp = await fresh.evaluate(
      () =>
        new Promise<number>((resolve) => {
          new PerformanceObserver((list) => {
            const entries = list.getEntries();
            resolve(entries[entries.length - 1]?.startTime ?? 0);
          }).observe({ type: 'largest-contentful-paint', buffered: true });
        }),
    );
    lcps.push(lcp);
    await fresh.close();
  }
  await browser.close();
  await web.close();
  lcps.sort((a, b) => a - b);

  // ── Report ──
  const ms = (v: number) => `${v.toFixed(1)} ms`;
  // "Run now" also enqueues a job; it is reported but not part of the CRUD/list budget.
  const crudRows = rows.filter((r) => !r.key.includes('Run now'));
  const worstP95 = Math.max(...crudRows.map((r) => r.p95));
  const checks = [
    [
      `API p95 < ${BUDGET.apiP95Ms} ms for CRUD/list endpoints at ${VUS} virtual users`,
      worstP95 < BUDGET.apiP95Ms,
      `worst p95 ${ms(worstP95)}`,
    ],
    [
      'No request errors under load',
      rows.every((r) => r.errors === 0),
      `${rows.reduce((n, r) => n + r.errors, 0)} errors`,
    ],
    [
      `Dashboard LCP < ${BUDGET.lcpMs} ms`,
      (lcps.at(-1) ?? Infinity) < BUDGET.lcpMs,
      `median ${ms(lcps[2] ?? 0)}, worst ${ms(lcps.at(-1) ?? 0)}`,
    ],
    [
      `Initial JS ≤ ${BUDGET.initialJsKb} KB gzipped`,
      initialJsKb <= BUDGET.initialJsKb,
      `${initialJsKb.toFixed(1)} KB`,
    ],
  ] as const;
  const passed = checks.every(([, ok]) => ok);
  const report = `# Performance (P12-10)

- **Date:** ${new Date().toISOString().slice(0, 10)}
- **Result:** ${passed ? '✅ within budget' : '❌ over budget'}
- **Setup:** production builds (API \`dist/main.js\`, NODE_ENV=production; web production build in live mode served by \`serve.mjs\`), local in-memory MongoDB replica set on the same machine (Windows laptop, 8 GB RAM), so the numbers measure the application rather than the network
- **Data:** 40 prompts, 40 triggers, 5,000 runs
- **Load:** ${VUS} concurrent virtual users for ${DURATION_S} s on one admin session, ${THINK_MS ? `about ${THINK_MS} ms pause between a user's requests` : 'no pause between requests'}, ${INSTANCES} API process${INSTANCES === 1 ? '' : 'es'}, ${totalRequests} requests (${Math.round(totalRequests / DURATION_S)} per second); mix: 50 % list, 30 % detail, 10 % writes, plus dashboard summaries and Run now
- **Atlas reference:** not measured. No Atlas development database is configured yet (decision D2), and load tests against Atlas run only with the owner's approval (decision D3).

## Checks

| Check | Result | Detail |
|---|---|---|
${checks.map(([name, ok, detail]) => `| ${name} | ${ok ? '✅' : '❌'} | ${detail} |`).join('\n')}

## API latency by endpoint

| Endpoint | Kind | Requests | p50 | p95 | p99 | Errors |
|---|---|---|---|---|---|---|
${rows.map((r) => `| ${r.key} | ${r.kind} | ${r.count} | ${ms(r.p50)} | ${ms(r.p95)} | ${ms(r.p99)} | ${r.errors} |`).join('\n')}

"Run now" creates a run and enqueues its job in one request; it is listed for reference and is not
part of the CRUD/list budget.

## Dashboard Largest Contentful Paint (5 fresh loads, signed in)

${lcps.map((v) => ms(v)).join(' · ')}
`;
  mkdirSync(path.join(root, 'docs', 'reports'), { recursive: true });
  writeFileSync(
    path.join(root, process.env.PERF_REPORT ?? path.join('docs', 'reports', 'performance.md')),
    report,
  );
  log('report written', { passed, worstP95, lcp: lcps });

  for (const api of apis) api.send({ type: 'shutdown' });
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  for (const api of apis) if (api.exitCode === null) api.kill();
  await db.disconnect();
  await replSet.stop();
  process.exit(passed ? 0 : 1);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
