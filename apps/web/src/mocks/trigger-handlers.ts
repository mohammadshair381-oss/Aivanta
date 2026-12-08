// Mock-mode emulation of the trigger endpoints (Phase 6). Validation of type-specific settings and
// schedule previews use the same contracts and schedule math as the API.
import { describeSchedule, nextFireTimes, validateSchedule, type Schedule } from '@aivanta/core/schedule';
import {
  type RunDetail,
  type ScheduleConfig,
  type TriggerDetail,
  apiRoutes,
  rotateWebhookSchema,
  upcomingQuerySchema,
  routePattern,
  runNowRequestSchema,
  schedulePreviewRequestSchema,
  setTriggerEnabledSchema,
  triggerInputSchema,
  triggerListQuerySchema,
} from '@aivanta/shared';
import { http, HttpResponse, type HttpHandler } from 'msw';
import type { MockFixtures } from './fixtures';
import { errorResponse, validationError } from './responses';

export interface TriggerHandlerContext {
  data: MockFixtures;
  at: (path: string) => string;
  wait: () => Promise<unknown>;
  scenario: () => 'error' | 'empty' | 'slow' | null;
}

const toSchedule = (c: ScheduleConfig): Schedule =>
  c.kind === 'once'
    ? { kind: 'once', runAt: new Date(c.runAt), timezone: c.timezone }
    : ({
        ...(c.kind === 'cron'
          ? { kind: 'cron' as const, cron: c.cron }
          : c.kind === 'weekly'
            ? { kind: 'weekly' as const, slots: c.slots }
            : { kind: 'interval' as const, intervalSeconds: c.intervalSeconds }),
        timezone: c.timezone,
        startAt: c.startAt ? new Date(c.startAt) : null,
        endAt: c.endAt ? new Date(c.endAt) : null,
        maxRuns: c.maxRuns,
      } as Schedule);

const summaryOf = ({
  schedule: _s,
  scheduleState: _ss,
  event: _e,
  webhook: _w,
  inputMapping: _i,
  retry: _r,
  timeoutSeconds: _t,
  concurrencyPolicy: _c,
  outputActions: _o,
  recentRuns: _rr,
  createdAt: _ca,
  ...summary
}: TriggerDetail) => summary;

export const runSummaryOf = ({
  input: _i,
  renderedPrompt: _r,
  output: _o,
  provider: _p,
  model: _m,
  attempts: _a,
  logs: _l,
  timeline: _t,
  deliveries: _d,
  parentRunId: _pr,
  payloadsPurged: _pp,
  steps: _s,
  artifacts: _ar,
  workflowSteps: _ws,
  ...summary
}: RunDetail) => summary;

export function triggerHandlers({ data, at, wait, scenario }: TriggerHandlerContext): HttpHandler[] {
  const find = (id: unknown) => data.triggers.find((t) => t.id === id);
  const notFound = () => errorResponse(404, 'not_found', 'Trigger not found');
  const secrets = new Map<string, string>();

  function build(id: string, body: unknown, base?: TriggerDetail): TriggerDetail | Response {
    const parsed = triggerInputSchema.safeParse(body);
    if (!parsed.success) return validationError(parsed.error);
    const input = parsed.data;
    if (base && base.type !== input.type) {
      return errorResponse(400, 'validation_failed', 'Request validation failed', [
        { path: 'body.type', message: 'The trigger type cannot be changed; create a new trigger instead' },
      ]);
    }
    if (input.schedule) {
      const issues = validateSchedule(toSchedule(input.schedule), { now: new Date() });
      if (issues.length) {
        return errorResponse(
          400,
          'validation_failed',
          'The trigger has problems that must be fixed before saving',
          issues.map((i) => ({ path: `body.schedule.${i.field}`, message: i.message })),
        );
      }
    }
    const prompt = data.prompts.find((p) => p.id === input.target.id);
    const now = new Date().toISOString();
    const schedule = input.schedule ? toSchedule(input.schedule) : null;
    return {
      id,
      name: input.name,
      description: input.description,
      enabled: input.enabled,
      type: input.type,
      target: { ...input.target, name: prompt?.name ?? '(unknown)' },
      scheduleDescription: schedule ? describeSchedule(schedule) : null,
      scheduleKind: schedule?.kind ?? null,
      nextFireAt:
        schedule && input.enabled
          ? (nextFireTimes(schedule, { from: new Date(), count: 1, anchor: new Date() })[0]?.toISOString() ??
            null)
          : null,
      lastFiredAt: base?.lastFiredAt ?? null,
      lastRunStatus: base?.lastRunStatus ?? null,
      tags: input.tags,
      updatedAt: now,
      schedule: input.schedule,
      scheduleState: input.schedule
        ? (base?.scheduleState ?? {
            misfireCount: 0,
            lastMisfireAt: null,
            completedAt: null,
            firedCount: 0,
            lastError: null,
          })
        : null,
      event: input.event
        ? { ...input.event, sourceTriggerName: find(input.event.sourceTriggerId)?.name ?? null }
        : null,
      webhook: input.webhook
        ? {
            url: base?.webhook?.url ?? `http://localhost:4000/hooks/demo-${id}-${Date.now().toString(36)}`,
            requireSignature: input.webhook.requireSignature,
          }
        : null,
      inputMapping: input.inputMapping,
      retry: input.retry,
      timeoutSeconds: input.timeoutSeconds,
      concurrencyPolicy: input.concurrencyPolicy,
      outputActions: input.outputActions,
      recentRuns: base?.recentRuns ?? [],
      createdAt: base?.createdAt ?? now,
    };
  }

  return [
    http.get(at(apiRoutes.triggers), async ({ request }) => {
      await wait();
      const mode = scenario();
      if (mode === 'error')
        return errorResponse(500, 'internal_error', 'Simulated server error (mock scenario)');
      const query = triggerListQuerySchema.parse(Object.fromEntries(new URL(request.url).searchParams));
      const search = query.search?.toLowerCase();
      const items = (mode === 'empty' ? [] : data.triggers)
        .filter((t) => !query.type || t.type === query.type)
        .filter((t) => query.enabled === undefined || String(t.enabled) === query.enabled)
        .filter(
          (t) => !search || `${t.name} ${t.description} ${t.tags.join(' ')}`.toLowerCase().includes(search),
        );
      const start = (query.page - 1) * query.pageSize;
      return HttpResponse.json({
        items: items.slice(start, start + query.pageSize).map(summaryOf),
        total: items.length,
        page: query.page,
        pageSize: query.pageSize,
      });
    }),
    http.get(at(apiRoutes.triggerUpcoming), async ({ request }) => {
      await wait();
      if (scenario() === 'error')
        return errorResponse(500, 'internal_error', 'Simulated server error (mock scenario)');
      const { days } = upcomingQuerySchema.parse(Object.fromEntries(new URL(request.url).searchParams));
      const from = new Date();
      const to = new Date(from.getTime() + days * 86_400_000);
      const items = (scenario() === 'empty' ? [] : data.triggers)
        .filter((t) => t.enabled && t.schedule)
        .flatMap((t) =>
          nextFireTimes(toSchedule(t.schedule as ScheduleConfig), {
            from,
            count: 500,
            anchor: new Date(t.createdAt),
          })
            .filter((d) => d <= to)
            .map((d) => ({
              at: d.toISOString(),
              triggerId: t.id,
              triggerName: t.name,
              targetName: t.target.name,
              scheduleDescription: t.scheduleDescription ?? '',
            })),
        )
        .sort((a, b) => a.at.localeCompare(b.at));
      return HttpResponse.json({
        from: from.toISOString(),
        to: to.toISOString(),
        items: items.slice(0, 500),
        truncated: items.length > 500,
      });
    }),
    http.get(at(apiRoutes.schedulerStatus), async () => {
      await wait();
      return HttpResponse.json({
        healthy: true,
        leaderId: 'worker-demo-1',
        lastTickAt: new Date(Date.now() - 800).toISOString(),
        lagMs: 35,
        runsCreated: 1284,
        misfires: 2,
      });
    }),
    http.post(at(apiRoutes.triggerSchedulePreview), async ({ request }) => {
      await wait();
      const parsed = schedulePreviewRequestSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      const schedule = toSchedule(parsed.data.schedule);
      const issues = validateSchedule(schedule, { now: new Date() });
      const times = issues.length
        ? []
        : nextFireTimes(schedule, { from: new Date(), count: 10, anchor: new Date() });
      return HttpResponse.json({
        description: describeSchedule(schedule),
        nextFireTimes: times.map((t) => t.toISOString()),
        issues,
      });
    }),
    http.post(at(apiRoutes.triggers), async ({ request }) => {
      await wait();
      const result = build(`trg_${Date.now().toString(36)}`, await request.json().catch(() => null));
      if (result instanceof Response) return result;
      data.triggers.unshift(result);
      return HttpResponse.json(result, { status: 201 });
    }),
    http.get(at(routePattern(apiRoutes.trigger)), async ({ params }) => {
      await wait();
      const trigger = find(params.id);
      return trigger ? HttpResponse.json(trigger) : notFound();
    }),
    http.put(at(routePattern(apiRoutes.trigger)), async ({ params, request }) => {
      await wait();
      const current = find(params.id);
      if (!current) return notFound();
      const result = build(current.id, await request.json().catch(() => null), current);
      if (result instanceof Response) return result;
      Object.assign(current, result);
      return HttpResponse.json(current);
    }),
    http.delete(at(routePattern(apiRoutes.trigger)), async ({ params }) => {
      await wait();
      const index = data.triggers.findIndex((t) => t.id === params.id);
      if (index < 0) return notFound();
      const dependents = data.triggers.filter((t) => t.event?.sourceTriggerId === params.id);
      if (dependents.length) {
        return errorResponse(
          409,
          'conflict',
          `Other triggers depend on this one: ${dependents.map((d) => d.name).join(', ')}. Change or delete them first.`,
        );
      }
      data.triggers.splice(index, 1);
      return new HttpResponse(null, { status: 204 });
    }),
    http.put(at(routePattern(apiRoutes.triggerEnabled)), async ({ params, request }) => {
      await wait();
      const trigger = find(params.id);
      if (!trigger) return notFound();
      const parsed = setTriggerEnabledSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      trigger.enabled = parsed.data.enabled;
      if (!trigger.enabled) trigger.nextFireAt = null;
      return HttpResponse.json(trigger);
    }),
    http.post(at(routePattern(apiRoutes.triggerDuplicate)), async ({ params }) => {
      await wait();
      const source = find(params.id);
      if (!source) return notFound();
      const id = `trg_${Date.now().toString(36)}`;
      const copy: TriggerDetail = {
        ...structuredClone(source),
        id,
        name: `Copy of ${source.name}`,
        enabled: false,
        nextFireAt: null,
        lastFiredAt: null,
        lastRunStatus: null,
        recentRuns: [],
        webhook: source.webhook ? { ...source.webhook, url: `http://localhost:4000/hooks/demo-${id}` } : null,
        outputActions: source.outputActions.filter((a) => a.type !== 'chain'),
      };
      data.triggers.unshift(copy);
      return HttpResponse.json(copy, { status: 201 });
    }),
    http.post(at(routePattern(apiRoutes.triggerRun)), async ({ params, request }) => {
      await wait();
      const trigger = find(params.id);
      if (!trigger) return notFound();
      const parsed = runNowRequestSchema.safeParse(await request.json().catch(() => ({})));
      if (!parsed.success) return validationError(parsed.error);
      const now = new Date().toISOString();
      const run: RunDetail = {
        id: `run_${Date.now().toString(36)}`,
        status: 'queued',
        trigger: { id: trigger.id, name: trigger.name, type: trigger.type },
        source: 'manual',
        target: {
          type: trigger.target.type,
          id: trigger.target.id,
          name: trigger.target.name,
          version: trigger.target.version ?? 1,
        },
        chainDepth: 0,
        attempt: 0,
        maxAttempts: trigger.retry.maxAttempts,
        createdAt: now,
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
        timeline: [{ status: 'queued', at: now, attempt: 0, note: null }],
        deliveries: [],
        parentRunId: null,
        payloadsPurged: false,
        steps: [],
        artifacts: [],
        workflowSteps: [],
      };
      data.runs.unshift(run);
      const {
        input: _i,
        renderedPrompt: _r,
        output: _o,
        provider: _p,
        model: _m,
        attempts: _a,
        logs: _l,
        ...summary
      } = run;
      trigger.recentRuns = [summary, ...trigger.recentRuns].slice(0, 10);
      trigger.lastFiredAt = now;
      trigger.lastRunStatus = 'queued';
      return HttpResponse.json({ run: summary, duplicate: false }, { status: 201 });
    }),
    http.get(at(routePattern(apiRoutes.triggerWebhook)), async ({ params }) => {
      await wait();
      const trigger = find(params.id);
      if (!trigger?.webhook) return notFound();
      const secret = secrets.get(trigger.id) ?? `whsec_demo_${trigger.id}`;
      return HttpResponse.json({
        url: trigger.webhook.url,
        secret,
        requireSignature: trigger.webhook.requireSignature,
      });
    }),
    http.post(at(routePattern(apiRoutes.triggerWebhookRotate)), async ({ params, request }) => {
      await wait();
      const trigger = find(params.id);
      if (!trigger?.webhook) return notFound();
      const parsed = rotateWebhookSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      if (parsed.data.part === 'url')
        trigger.webhook.url = `http://localhost:4000/hooks/demo-${trigger.id}-${Date.now().toString(36)}`;
      else secrets.set(trigger.id, `whsec_demo_${Date.now().toString(36)}`);
      const secret = secrets.get(trigger.id) ?? `whsec_demo_${trigger.id}`;
      return HttpResponse.json({
        url: trigger.webhook.url,
        secret,
        requireSignature: trigger.webhook.requireSignature,
      });
    }),
  ];
}
