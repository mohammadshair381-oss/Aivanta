// MSW request handlers that emulate the Aivanta REST API (paths from @aivanta/shared).
import {
  type MeResponse,
  type Paginated,
  type User,
  apiRoutes,
  changePasswordRequestSchema,
  createUserRequestSchema,
  loginRequestSchema,
  registerRequestSchema,
  resetPasswordRequestSchema,
  routePattern,
  updateProfileRequestSchema,
  updateUserRequestSchema,
  updateWorkspaceSettingsSchema,
} from '@aivanta/shared';
import { http, HttpResponse, delay } from 'msw';
import { type MockFixtures, createFixtures } from './fixtures';
import { promptHandlers } from './prompt-handlers';
import { providerHandlers } from './provider-handlers';
import { agentHandlers } from './agent-handlers';
import { browserHandlers } from './browser-handlers';
import { workflowHandlers } from './workflow-handlers';
import { runSummaryOf, triggerHandlers } from './trigger-handlers';
import { errorResponse, validationError } from './responses';
import { monitoringHandlers } from './monitoring-handlers';
import { securityHandlers } from './security-handlers';
import { automationHandlers } from './automation-handlers';

/**
 * Session flag that forces list endpoints to fail or return nothing (used by E2E state tests).
 * Named like the theme key, which keeps the TriggerX name (docs/REBRAND.md).
 */
export const MOCK_SCENARIO_KEY = 'triggerx:mock-scenario';
export type MockScenario = 'error' | 'empty' | 'slow' | null;

const SLOW_SCENARIO_DELAY_MS = 1_500;

export interface MockOptions {
  apiUrl: string;
  latencyMs?: number;
  fixtures?: MockFixtures;
  scenario?: () => MockScenario;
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
  /** Signed in with the password, second factor still missing. */
  let mfaPending = false;
  const twoFactorOn = () => Boolean(currentUser && data.security.twoFactorUsers.has(currentUser.id));
  const me = (): MeResponse => ({
    user: currentUser as User,
    workspace: { id: 'ws_default', name: 'Acme Automation' },
    csrfToken: 'mock-csrf-token-0000000000',
    security: {
      mfaPending,
      twoFactorEnabled: twoFactorOn(),
      twoFactorSetupRequired: !mfaPending && data.security.require2fa && !twoFactorOn(),
    },
  });
  const session = {
    me,
    user: () => currentUser,
    mfaPending: () => mfaPending,
    completeMfa: () => {
      mfaPending = false;
    },
  };
  const settings = { registrationOpen: false, allowPrivateNetworkProviders: false };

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
    http.get(at('/ready'), () =>
      HttpResponse.json({
        service: 'api',
        ready: true,
        checks: { database: 'up', migrations: 'current', indexes: 'in_sync' },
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
      mfaPending = data.security.twoFactorUsers.has(user.id);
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
      mfaPending = false;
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

    // --- resources --------------------------------------------------------------------------
    http.get(at(apiRoutes.runs), async ({ request }) => {
      await wait();
      const mode = scenario();
      if (mode === 'error')
        return errorResponse(500, 'internal_error', 'Simulated server error (mock scenario)');
      const url = new URL(request.url);
      const status = url.searchParams.get('status');
      const triggerId = url.searchParams.get('triggerId');
      const targetType = url.searchParams.get('targetType');
      const items =
        mode === 'empty'
          ? []
          : data.runs
              .filter((r) => !status || r.status === status)
              .filter((r) => !triggerId || r.trigger?.id === triggerId)
              .filter((r) => !targetType || r.target.type === targetType)
              .filter((r) => matchesSearch(url, r.id, r.trigger?.name, r.target.name))
              .filter((r) => {
                const dead = url.searchParams.get('deadLettered');
                return dead === null || String(r.deadLettered) === dead;
              })
              .map(runSummaryOf);
      return HttpResponse.json(paginate(items, url));
    }),
    detail(apiRoutes.run, data.runs, 'Run'),
    http.post(at(routePattern(apiRoutes.runCancel)), async ({ params }) => {
      await wait();
      const run = data.runs.find((r) => r.id === params.id);
      if (!run) return errorResponse(404, 'not_found', 'Run not found');
      if (!['queued', 'running', 'retry_scheduled'].includes(run.status))
        return errorResponse(409, 'conflict', 'This run has already finished');
      const at = new Date().toISOString();
      if (run.status === 'running') run.cancelRequested = true;
      else {
        run.status = 'cancelled';
        run.finishedAt = at;
        run.timeline.push({ status: 'cancelled', at, attempt: run.attempt, note: 'Cancelled by a user' });
      }
      return HttpResponse.json(run);
    }),
    http.post(at(routePattern(apiRoutes.runRerun)), async ({ params }) => {
      await wait();
      const source = data.runs.find((r) => r.id === params.id);
      if (!source) return errorResponse(404, 'not_found', 'Run not found');
      const at = new Date().toISOString();
      const copy = {
        ...structuredClone(source),
        id: `run_${Date.now().toString(36)}`,
        status: 'queued' as const,
        source: 'manual' as const,
        attempt: 0,
        createdAt: at,
        startedAt: null,
        finishedAt: null,
        durationMs: null,
        inputTokens: null,
        outputTokens: null,
        costMicroUsd: null,
        error: null,
        deadLettered: false,
        output: null,
        attempts: [],
        logs: [],
        deliveries: [],
        timeline: [{ status: 'queued' as const, at, attempt: 0, note: null }],
        parentRunId: source.id,
      };
      data.runs.unshift(copy);
      return HttpResponse.json(copy, { status: 201 });
    }),
    ...securityHandlers({ data, at, wait, session }),
    ...monitoringHandlers({ data, at, wait, scenario, session }),
    ...triggerHandlers({ data, at, wait, scenario }),
    ...automationHandlers({ data, at, wait, scenario }),
    ...promptHandlers({ data, at, wait, scenario, currentUserName: () => currentUser?.name ?? 'You' }),
    ...workflowHandlers({ data, at, wait, scenario }),
    ...browserHandlers({ data, at, wait, scenario }),
    ...agentHandlers({ data, at, wait }),
    ...providerHandlers({ data, settings, at, wait, list }),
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
