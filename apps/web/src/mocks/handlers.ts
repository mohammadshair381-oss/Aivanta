// MSW request handlers that emulate the TriggerX REST API (paths from @triggerx/shared).
import {
  type ApiError,
  type ErrorCode,
  type MeResponse,
  type Paginated,
  type User,
  apiRoutes,
  changePasswordRequestSchema,
  createProviderConnectionSchema,
  createUserRequestSchema,
  loginRequestSchema,
  registerRequestSchema,
  resetPasswordRequestSchema,
  routePattern,
  updateProfileRequestSchema,
  updateUserRequestSchema,
  updateWorkspaceSettingsSchema,
} from '@triggerx/shared';
import { http, HttpResponse, delay } from 'msw';
import type { z } from 'zod';
import { type MockFixtures, createFixtures } from './fixtures';

/** Session flag that forces list endpoints to fail or return nothing (used by E2E state tests). */
export const MOCK_SCENARIO_KEY = 'triggerx:mock-scenario';
export type MockScenario = 'error' | 'empty' | 'slow' | null;

const SLOW_SCENARIO_DELAY_MS = 1_500;

export interface MockOptions {
  apiUrl: string;
  latencyMs?: number;
  fixtures?: MockFixtures;
  scenario?: () => MockScenario;
}

let requestCounter = 0;
const requestId = () => `mock-${(requestCounter += 1)}`;

function errorResponse(status: number, code: ErrorCode, message: string, details?: unknown) {
  const body: ApiError = {
    error: { code, message, requestId: requestId(), ...(details ? { details } : {}) },
  };
  return HttpResponse.json(body, { status });
}

function validationError(error: z.ZodError) {
  return errorResponse(
    400,
    'validation_failed',
    'Request validation failed',
    error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
  );
}

function paginate<T>(items: T[], url: URL): Paginated<T> {
  const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize') ?? 100) || 100));
  return { items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, page, pageSize };
}

function matchesSearch(url: URL, ...fields: (string | null | undefined)[]) {
  const search = url.searchParams.get('search')?.trim().toLowerCase();
  return !search || fields.some((field) => field?.toLowerCase().includes(search));
}

export function createHandlers(options: MockOptions) {
  const data = options.fixtures ?? createFixtures();
  const base = options.apiUrl.replace(/\/$/, '');
  const scenario = options.scenario ?? (() => null);
  const wait = () => {
    const ms = (options.latencyMs ?? 0) + (scenario() === 'slow' ? SLOW_SCENARIO_DELAY_MS : 0);
    return ms ? delay(ms) : Promise.resolve();
  };
  const at = (path: string) => `${base}${path}`;
  let currentUser: User | null = data.users[0] ?? null;
  const me = (): MeResponse => ({
    user: currentUser as User,
    workspace: { id: 'ws_default', name: 'Acme Automation' },
    csrfToken: 'mock-csrf-token-0000000000',
  });
  const settings = { registrationOpen: false };

  /** List endpoint honouring the error/empty scenarios. */
  const list = <T>(path: string, items: () => T[]) =>
    http.get(at(path), async ({ request }) => {
      await wait();
      const mode = scenario();
      if (mode === 'error')
        return errorResponse(500, 'internal_error', 'Simulated server error (mock scenario)');
      return HttpResponse.json(paginate(mode === 'empty' ? [] : items(), new URL(request.url)));
    });

  // Route helpers URL-encode their argument, so build the ":id" pattern from a placeholder.
  const detail = <T extends { id: string }>(pathFor: (id: string) => string, items: T[], label: string) =>
    http.get(at(routePattern(pathFor)), async ({ params }) => {
      await wait();
      const item = items.find((candidate) => candidate.id === params.id);
      return item ? HttpResponse.json(item) : errorResponse(404, 'not_found', `${label} not found`);
    });

  return [
    http.get(at('/health'), () =>
      HttpResponse.json({
        service: 'api',
        status: 'ok',
        version: 'mock',
        db: 'up',
        uptimeSeconds: 1,
        timestamp: new Date().toISOString(),
      }),
    ),

    // --- auth -------------------------------------------------------------------------------
    http.get(at(apiRoutes.auth.me), async () => {
      await wait();
      return currentUser ? HttpResponse.json(me()) : errorResponse(401, 'unauthorized', 'Not signed in');
    }),
    http.post(at(apiRoutes.auth.login), async ({ request }) => {
      await wait();
      const parsed = loginRequestSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      const user = data.users.find((u) => u.email === parsed.data.email && u.status === 'active');
      if (!user) return errorResponse(401, 'unauthorized', 'Invalid email or password');
      currentUser = user;
      return HttpResponse.json(me());
    }),
    http.post(at(apiRoutes.auth.register), async ({ request }) => {
      await wait();
      const parsed = registerRequestSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      if (data.users.some((u) => u.email === parsed.data.email)) {
        return errorResponse(409, 'conflict', 'An account with this email already exists');
      }
      const user: User = {
        id: `usr_${data.users.length + 1}`,
        name: parsed.data.name,
        email: parsed.data.email,
        role: 'admin',
        status: 'active',
        timezone: 'UTC',
        createdAt: new Date().toISOString(),
        lastLoginAt: new Date().toISOString(),
      };
      data.users.push(user);
      currentUser = user;
      return HttpResponse.json(me(), { status: 201 });
    }),
    http.post(at(apiRoutes.auth.logout), async () => {
      await wait();
      currentUser = null;
      return new HttpResponse(null, { status: 204 });
    }),
    http.patch(at(apiRoutes.profile), async ({ request }) => {
      await wait();
      if (!currentUser) return errorResponse(401, 'unauthorized', 'Not signed in');
      const parsed = updateProfileRequestSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      Object.assign(currentUser, parsed.data);
      return HttpResponse.json(me());
    }),

    // --- overview ---------------------------------------------------------------------------
    http.get(at(apiRoutes.dashboard), async () => {
      await wait();
      if (scenario() === 'error')
        return errorResponse(500, 'internal_error', 'Simulated server error (mock scenario)');
      return HttpResponse.json(data.dashboard);
    }),
    http.get(at(apiRoutes.monitoring), async () => {
      await wait();
      if (scenario() === 'error')
        return errorResponse(500, 'internal_error', 'Simulated server error (mock scenario)');
      return HttpResponse.json(data.monitoring);
    }),

    // --- resources --------------------------------------------------------------------------
    http.get(at(apiRoutes.runs), async ({ request }) => {
      await wait();
      const mode = scenario();
      if (mode === 'error')
        return errorResponse(500, 'internal_error', 'Simulated server error (mock scenario)');
      const url = new URL(request.url);
      const status = url.searchParams.get('status');
      const items =
        mode === 'empty'
          ? []
          : data.runs
              .filter((r) => !status || r.status === status)
              .filter((r) => matchesSearch(url, r.id, r.trigger?.name, r.target.name))
              .map(
                ({
                  input: _i,
                  renderedPrompt: _r,
                  output: _o,
                  provider: _p,
                  model: _m,
                  attempts: _a,
                  logs: _l,
                  ...summary
                }) => summary,
              );
      return HttpResponse.json(paginate(items, url));
    }),
    detail(apiRoutes.run, data.runs, 'Run'),
    list(apiRoutes.triggers, () =>
      data.triggers.map(
        ({
          schedule: _s,
          webhookUrl: _w,
          inputMapping: _i,
          retry: _r,
          timeoutSeconds: _t,
          concurrencyPolicy: _c,
          recentRuns: _rr,
          ...s
        }) => s,
      ),
    ),
    detail(apiRoutes.trigger, data.triggers, 'Trigger'),
    list(apiRoutes.prompts, () =>
      data.prompts.map(
        ({
          systemPrompt: _s,
          template: _t,
          variables: _v,
          temperature: _te,
          maxTokens: _m,
          versions: _ve,
          ...s
        }) => s,
      ),
    ),
    detail(apiRoutes.prompt, data.prompts, 'Prompt'),
    list(apiRoutes.workflows, () => data.workflows.map(({ nodes: _n, edges: _e, ...s }) => s)),
    detail(apiRoutes.workflow, data.workflows, 'Workflow'),
    list(apiRoutes.browserTasks, () =>
      data.browserTasks.map(({ steps: _s, viewport: _v, timeoutSeconds: _t, allowedDomains: _a, ...s }) => s),
    ),
    detail(apiRoutes.browserTask, data.browserTasks, 'Browser task'),
    list(apiRoutes.providers, () => data.providers),
    http.post(at(apiRoutes.providers), async ({ request }) => {
      await wait();
      const parsed = createProviderConnectionSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      const key = parsed.data.apiKey;
      const connection = {
        id: `prov_${data.providers.length + 1}`,
        name: parsed.data.name,
        type: parsed.data.type,
        baseUrl: parsed.data.baseUrl || null,
        keyPreview: key ? `${key.slice(0, 3)}…${key.slice(-4)}` : null,
        defaultModel: parsed.data.defaultModel || null,
        enabled: true,
        status: 'untested' as const,
        lastTestedAt: null,
        lastError: null,
        createdAt: new Date().toISOString(),
      };
      data.providers.push(connection);
      return HttpResponse.json(connection, { status: 201 });
    }),
    list(apiRoutes.users, () => data.users),
    http.post(at(apiRoutes.users), async ({ request }) => {
      await wait();
      const parsed = createUserRequestSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      if (data.users.some((u) => u.email === parsed.data.email)) {
        return errorResponse(409, 'conflict', 'An account with this email already exists');
      }
      const user: User = {
        id: `usr_${data.users.length + 1}`,
        name: parsed.data.name,
        email: parsed.data.email,
        role: parsed.data.role,
        status: 'active',
        timezone: 'UTC',
        createdAt: new Date().toISOString(),
        lastLoginAt: null,
      };
      data.users.push(user);
      return HttpResponse.json(user, { status: 201 });
    }),
    http.patch(at(routePattern(apiRoutes.user)), async ({ params, request }) => {
      await wait();
      const user = data.users.find((u) => u.id === params.id);
      if (!user) return errorResponse(404, 'not_found', 'User not found');
      const parsed = updateUserRequestSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      Object.assign(user, Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined)));
      return HttpResponse.json(user);
    }),
    http.post(at(routePattern(apiRoutes.userPassword)), async ({ params, request }) => {
      await wait();
      if (!data.users.some((u) => u.id === params.id))
        return errorResponse(404, 'not_found', 'User not found');
      const parsed = resetPasswordRequestSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      return new HttpResponse(null, { status: 204 });
    }),
    http.get(at(apiRoutes.workspaceSettings), async () => {
      await wait();
      return HttpResponse.json(settings);
    }),
    http.patch(at(apiRoutes.workspaceSettings), async ({ request }) => {
      await wait();
      const parsed = updateWorkspaceSettingsSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      Object.assign(settings, parsed.data);
      return HttpResponse.json(settings);
    }),
    http.get(at(apiRoutes.auth.registration), async () => {
      await wait();
      return HttpResponse.json({ bootstrap: false, open: settings.registrationOpen });
    }),
    http.post(at(apiRoutes.password), async ({ request }) => {
      await wait();
      const parsed = changePasswordRequestSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      if (parsed.data.currentPassword === parsed.data.newPassword) {
        return errorResponse(400, 'bad_request', 'Choose a password different from your current one');
      }
      return new HttpResponse(null, { status: 204 });
    }),
  ];
}
