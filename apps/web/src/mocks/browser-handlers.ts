// Mock-mode emulation of the browser automation endpoints (Phase 9).
import {
  type BrowserTaskDetail,
  type RunDetail,
  type SecretSummary,
  type SessionProfile,
  apiRoutes,
  browserNetworkSettingsSchema,
  browserTestRunSchema,
  createSecretSchema,
  importSessionProfileSchema,
  routePattern,
  saveBrowserTaskSchema,
  updateSecretSchema,
} from '@triggerx/shared';
import { http, HttpResponse, type HttpHandler } from 'msw';
import type { MockFixtures } from './fixtures';
import { errorResponse, validationError } from './responses';
import { runSummaryOf } from './trigger-handlers';

interface Context {
  data: MockFixtures;
  at: (path: string) => string;
  wait: () => Promise<unknown>;
  scenario: () => 'error' | 'empty' | 'slow' | null;
}

const summaryOf = ({
  steps: _s,
  variables: _v,
  viewport: _vp,
  timeoutSeconds: _t,
  stepTimeoutMs: _st,
  allowedDomains: _a,
  sessionProfileId: _sp,
  captureHtml: _c,
  sessionProfileName: _sn,
  versions: _vs,
  createdAt: _ca,
  ...summary
}: BrowserTaskDetail) => summary;

export function browserHandlers({ data, at, wait, scenario }: Context): HttpHandler[] {
  const now = () => new Date().toISOString();
  const secrets: SecretSummary[] = [
    {
      id: 'sec_1',
      name: 'SHOP_PASSWORD',
      description: 'Shop admin login',
      preview: '16 characters',
      createdAt: now(),
      updatedAt: now(),
    },
  ];
  const sessions: SessionProfile[] = [
    {
      id: 'ses_1',
      name: 'App admin',
      description: '',
      domains: ['app.example.com'],
      cookieCount: 3,
      source: 'capture',
      createdAt: now(),
      updatedAt: now(),
    },
  ];
  let network = { allowedPrivateHosts: [] as string[] };
  const find = (id: unknown) => data.browserTasks.find((t) => t.id === id);

  function apply(task: BrowserTaskDetail | null, body: unknown): BrowserTaskDetail | Response {
    const parsed = saveBrowserTaskSchema.safeParse(body);
    if (!parsed.success) return validationError(parsed.error);
    const input = parsed.data;
    if (task && input.baseVersion !== task.latestVersion) {
      return errorResponse(
        409,
        'conflict',
        `Someone saved version ${task.latestVersion} in the meantime; reload to see it`,
      );
    }
    const version = (task?.latestVersion ?? 0) + 1;
    const { baseVersion: _b, note, ...content } = input;
    return {
      ...content,
      id: task?.id ?? `bt_${Date.now().toString(36)}`,
      stepCount: content.steps.length,
      latestVersion: version,
      lastRunStatus: task?.lastRunStatus ?? null,
      archived: false,
      updatedAt: now(),
      sessionProfileName: sessions.find((s) => s.id === content.sessionProfileId)?.name ?? null,
      versions: [{ version, author: 'You', note, createdAt: now() }, ...(task?.versions ?? [])],
      createdAt: task?.createdAt ?? now(),
    };
  }

  return [
    http.get(at(apiRoutes.browserTasks), async ({ request }) => {
      await wait();
      if (scenario() === 'error')
        return errorResponse(500, 'internal_error', 'Simulated server error (mock scenario)');
      const archived = new URL(request.url).searchParams.get('archived') ?? 'false';
      const items = (scenario() === 'empty' ? [] : data.browserTasks)
        .filter((t) => archived === 'all' || String(t.archived) === archived)
        .map(summaryOf);
      return HttpResponse.json({ items, total: items.length, page: 1, pageSize: Math.max(1, items.length) });
    }),
    http.post(at(apiRoutes.browserTasks), async ({ request }) => {
      await wait();
      const result = apply(null, await request.json().catch(() => null));
      if (result instanceof Response) return result;
      data.browserTasks.unshift(result);
      return HttpResponse.json(result, { status: 201 });
    }),
    http.get(at(routePattern(apiRoutes.browserTask)), async ({ params }) => {
      await wait();
      const task = find(params.id);
      return task ? HttpResponse.json(task) : errorResponse(404, 'not_found', 'Browser task not found');
    }),
    http.put(at(routePattern(apiRoutes.browserTask)), async ({ params, request }) => {
      await wait();
      const task = find(params.id);
      if (!task) return errorResponse(404, 'not_found', 'Browser task not found');
      const result = apply(task, await request.json().catch(() => null));
      if (result instanceof Response) return result;
      Object.assign(task, result);
      return HttpResponse.json(task);
    }),
    ...(
      [
        [apiRoutes.browserTaskArchive, true],
        [apiRoutes.browserTaskUnarchive, false],
      ] as const
    ).map(([route, archived]) =>
      http.post(at(routePattern(route)), async ({ params }) => {
        await wait();
        const task = find(params.id);
        if (!task) return errorResponse(404, 'not_found', 'Browser task not found');
        task.archived = archived;
        return HttpResponse.json(task);
      }),
    ),
    http.post(at(routePattern(apiRoutes.browserTaskTestRun)), async ({ params, request }) => {
      await wait();
      const task = find(params.id);
      if (!task) return errorResponse(404, 'not_found', 'Browser task not found');
      const parsed = browserTestRunSchema.safeParse(await request.json().catch(() => ({})));
      if (!parsed.success) return validationError(parsed.error);
      const at0 = now();
      const run: RunDetail = {
        id: `run_${Date.now().toString(36)}`,
        status: 'queued',
        trigger: null,
        source: 'manual',
        target: { type: 'browser_task', id: task.id, name: task.name, version: task.latestVersion },
        chainDepth: 0,
        attempt: 0,
        maxAttempts: 1,
        createdAt: at0,
        startedAt: null,
        finishedAt: null,
        durationMs: null,
        inputTokens: null,
        outputTokens: null,
        costMicroUsd: null,
        error: null,
        deadLettered: false,
        cancelRequested: false,
        nextAttemptAt: null,
        input: parsed.data.input,
        renderedPrompt: null,
        output: null,
        provider: null,
        model: null,
        attempts: [],
        logs: [],
        timeline: [{ status: 'queued', at: at0, attempt: 0, note: null }],
        deliveries: [],
        parentRunId: null,
        payloadsPurged: false,
        steps: [],
        artifacts: [],
        workflowSteps: [],
      };
      data.runs.unshift(run);
      return HttpResponse.json({ run: runSummaryOf(run), duplicate: false }, { status: 201 });
    }),
    http.get(at(apiRoutes.secrets), async () => {
      await wait();
      return HttpResponse.json({ items: secrets });
    }),
    http.post(at(apiRoutes.secrets), async ({ request }) => {
      await wait();
      const parsed = createSecretSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      if (secrets.some((s) => s.name === parsed.data.name)) {
        return errorResponse(400, 'validation_failed', 'Request validation failed', [
          { path: 'body.name', message: 'A secret with this name already exists' },
        ]);
      }
      const secret: SecretSummary = {
        id: `sec_${Date.now().toString(36)}`,
        name: parsed.data.name,
        description: parsed.data.description,
        preview: `${parsed.data.value.length} characters`,
        createdAt: now(),
        updatedAt: now(),
      };
      secrets.push(secret);
      return HttpResponse.json(secret, { status: 201 });
    }),
    http.patch(at(routePattern(apiRoutes.secret)), async ({ params, request }) => {
      await wait();
      const secret = secrets.find((s) => s.id === params.id);
      if (!secret) return errorResponse(404, 'not_found', 'Secret not found');
      const parsed = updateSecretSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      if (parsed.data.value) secret.preview = `${parsed.data.value.length} characters`;
      if (parsed.data.description !== undefined) secret.description = parsed.data.description;
      secret.updatedAt = now();
      return HttpResponse.json(secret);
    }),
    http.delete(at(routePattern(apiRoutes.secret)), async ({ params }) => {
      await wait();
      const index = secrets.findIndex((s) => s.id === params.id);
      if (index < 0) return errorResponse(404, 'not_found', 'Secret not found');
      secrets.splice(index, 1);
      return new HttpResponse(null, { status: 204 });
    }),
    http.get(at(apiRoutes.browserSessions), async () => {
      await wait();
      return HttpResponse.json({ items: sessions });
    }),
    http.post(at(apiRoutes.browserSessions), async ({ request }) => {
      await wait();
      const parsed = importSessionProfileSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      const profile: SessionProfile = {
        id: `ses_${Date.now().toString(36)}`,
        name: parsed.data.name,
        description: parsed.data.description,
        domains: [...new Set(parsed.data.storageState.cookies.map((c) => c.domain.replace(/^\./, '')))],
        cookieCount: parsed.data.storageState.cookies.length,
        source: 'import',
        createdAt: now(),
        updatedAt: now(),
      };
      sessions.push(profile);
      return HttpResponse.json(profile, { status: 201 });
    }),
    http.delete(at(routePattern(apiRoutes.browserSession)), async ({ params }) => {
      await wait();
      const users = data.browserTasks.filter((t) => t.sessionProfileId === params.id);
      if (users.length)
        return errorResponse(
          409,
          'conflict',
          `Used by ${users.map((t) => `"${t.name}"`).join(', ')}. Change those tasks first.`,
        );
      const index = sessions.findIndex((s) => s.id === params.id);
      if (index < 0) return errorResponse(404, 'not_found', 'Session not found');
      sessions.splice(index, 1);
      return new HttpResponse(null, { status: 204 });
    }),
    // Mock screenshots: a drawing of a product page, so the run page has something to show.
    http.get(at(routePattern(apiRoutes.artifact)), async ({ params }) => {
      await wait();
      const failed =
        String(params.id).length > 0 &&
        data.runs.some((r) => r.artifacts.some((a) => a.id === params.id && a.name.includes('failed')));
      return new HttpResponse(mockScreenshot(failed), { headers: { 'content-type': 'image/svg+xml' } });
    }),
    http.get(at(apiRoutes.networkSettings), async () => {
      await wait();
      return HttpResponse.json(network);
    }),
    http.put(at(apiRoutes.networkSettings), async ({ request }) => {
      await wait();
      const parsed = browserNetworkSettingsSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      network = parsed.data;
      return HttpResponse.json(network);
    }),
  ];
}

function mockScreenshot(failed: boolean): string {
  const rows = Array.from(
    { length: 6 },
    (_, i) =>
      `<rect x="40" y="${150 + i * 44}" width="560" height="32" rx="4" fill="#e2e8f0"/><rect x="620" y="${150 + i * 44}" width="140" height="32" rx="4" fill="#cbd5e1"/>`,
  ).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500" viewBox="0 0 800 500"><rect width="800" height="500" fill="#f8fafc"/><rect width="800" height="56" fill="#0f172a"/><text x="40" y="36" font-family="sans-serif" font-size="20" fill="#f8fafc">Shop · Products</text><text x="40" y="118" font-family="sans-serif" font-size="22" fill="#0f172a">Price list</text>${rows}${failed ? '<rect x="600" y="430" width="160" height="40" rx="6" fill="none" stroke="#dc2626" stroke-width="3"/><text x="618" y="456" font-family="sans-serif" font-size="16" fill="#dc2626">Next page ?</text>' : ''}</svg>`;
}
