// Mock-mode emulation of monitoring (P11-01), alert rules and channels (P11-03/04), the
// notification center and the audit log with CSV export (P11-05).
import {
  type AlertRule,
  type Channel,
  apiRoutes,
  markNotificationsReadSchema,
  monitoringRangeSchema,
  routePattern,
  saveAlertRuleSchema,
  saveChannelSchema,
} from '@triggerx/shared';
import { http, HttpResponse } from 'msw';
import type { MockFixtures } from './fixtures';
import { buildMonitoringOverview } from './monitoring-fixtures';
import { errorResponse, validationError } from './responses';
import type { SessionControls } from './security-handlers';

interface Context {
  data: MockFixtures;
  at: (path: string) => string;
  wait: () => Promise<unknown>;
  scenario: () => 'error' | 'empty' | 'slow' | null;
  session: SessionControls;
}

const csvCell = (value: string) => {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function monitoringHandlers({ data, at, wait, scenario, session }: Context) {
  const sec = data.security;
  const failure = () =>
    scenario() === 'error'
      ? errorResponse(500, 'internal_error', 'Simulated server error (mock scenario)')
      : null;
  const body = async (request: Request) => request.json().catch(() => null);
  const isAdmin = () => session.user()?.role === 'admin';
  const forbidden = () => errorResponse(403, 'forbidden', 'You do not have permission to do this');

  const auditFilter = (url: URL) => {
    const q = Object.fromEntries(url.searchParams);
    return sec.audit.filter(
      (e) =>
        (!q.actor || e.actor?.id === q.actor) &&
        (!q.action || e.action.startsWith(q.action)) &&
        (!q.resource || e.resource === q.resource) &&
        (!q.resourceId || e.resourceId === q.resourceId) &&
        (!q.from || e.at >= q.from) &&
        (!q.to || e.at < q.to),
    );
  };

  const toRule = (
    id: string,
    input: ReturnType<typeof saveAlertRuleSchema.parse>,
    prev?: AlertRule,
  ): AlertRule => ({
    id,
    name: input.name,
    params: input.params,
    channelIds: input.channelIds,
    enabled: input.enabled,
    state: prev?.state ?? 'ok',
    lastValue: prev?.lastValue ?? null,
    lastEvaluatedAt: prev?.lastEvaluatedAt ?? null,
    firedAt: prev?.firedAt ?? null,
    resolvedAt: prev?.resolvedAt ?? null,
  });

  return [
    http.get(at(apiRoutes.monitoring), async ({ request }) => {
      await wait();
      const failed = failure();
      if (failed) return failed;
      const range = monitoringRangeSchema
        .catch('24h')
        .parse(new URL(request.url).searchParams.get('range') ?? '24h');
      const runs = scenario() === 'empty' ? [] : data.runs;
      // The mock runs are placed relative to the fixtures' clock, so the overview uses it too.
      return HttpResponse.json(buildMonitoringOverview(data.generatedAt, range, runs, data.providers));
    }),

    http.get(at(apiRoutes.alertRules), async () => {
      await wait();
      return failure() ?? HttpResponse.json({ items: scenario() === 'empty' ? [] : sec.rules });
    }),
    http.post(at(apiRoutes.alertRules), async ({ request }) => {
      await wait();
      if (!isAdmin()) return forbidden();
      const parsed = saveAlertRuleSchema.safeParse(await body(request));
      if (!parsed.success) return validationError(parsed.error);
      const rule = toRule(`alr_${Date.now().toString(36)}`, parsed.data);
      sec.rules.push(rule);
      return HttpResponse.json(rule, { status: 201 });
    }),
    http.put(at(routePattern(apiRoutes.alertRule)), async ({ params, request }) => {
      await wait();
      if (!isAdmin()) return forbidden();
      const index = sec.rules.findIndex((r) => r.id === params.id);
      if (index < 0) return errorResponse(404, 'not_found', 'Alert rule not found');
      const parsed = saveAlertRuleSchema.safeParse(await body(request));
      if (!parsed.success) return validationError(parsed.error);
      const rule = toRule(params.id as string, parsed.data, sec.rules[index]);
      sec.rules[index] = rule;
      return HttpResponse.json(rule);
    }),
    http.delete(at(routePattern(apiRoutes.alertRule)), async ({ params }) => {
      await wait();
      if (!isAdmin()) return forbidden();
      sec.rules = sec.rules.filter((r) => r.id !== params.id);
      return new HttpResponse(null, { status: 204 });
    }),

    http.get(at(apiRoutes.alertChannels), async () => {
      await wait();
      if (!isAdmin()) return forbidden();
      return failure() ?? HttpResponse.json({ items: sec.channels });
    }),
    http.post(at(apiRoutes.alertChannels), async ({ request }) => {
      await wait();
      if (!isAdmin()) return forbidden();
      const parsed = saveChannelSchema.safeParse(await body(request));
      if (!parsed.success) return validationError(parsed.error);
      const channel: Channel = { id: `ch_${Date.now().toString(36)}`, ...parsed.data, lastTest: null };
      sec.channels.push(channel);
      return HttpResponse.json(channel, { status: 201 });
    }),
    http.put(at(routePattern(apiRoutes.alertChannel)), async ({ params, request }) => {
      await wait();
      if (!isAdmin()) return forbidden();
      const channel = sec.channels.find((c) => c.id === params.id);
      if (!channel) return errorResponse(404, 'not_found', 'Channel not found');
      const parsed = saveChannelSchema.safeParse(await body(request));
      if (!parsed.success) return validationError(parsed.error);
      Object.assign(channel, parsed.data);
      return HttpResponse.json(channel);
    }),
    http.delete(at(routePattern(apiRoutes.alertChannel)), async ({ params }) => {
      await wait();
      if (!isAdmin()) return forbidden();
      sec.channels = sec.channels.filter((c) => c.id !== params.id);
      for (const rule of sec.rules) rule.channelIds = rule.channelIds.filter((id) => id !== params.id);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post(at(routePattern(apiRoutes.alertChannelTest)), async ({ params }) => {
      await wait();
      if (!isAdmin()) return forbidden();
      const channel = sec.channels.find((c) => c.id === params.id);
      if (!channel) return errorResponse(404, 'not_found', 'Channel not found');
      const now = new Date().toISOString();
      // Mock mode never sends anything outside the browser: every test "succeeds" locally.
      channel.lastTest = { at: now, ok: true, error: null };
      if (channel.config.type === 'in_app') {
        sec.notifications.unshift({
          id: `ntf_${Date.now().toString(36)}`,
          kind: 'test',
          title: `Test notification for "${channel.name}"`,
          message: `${session.user()?.name ?? 'Someone'} sent this test from TriggerX. If you can read it, the channel works.`,
          read: false,
          createdAt: now,
        });
      }
      return HttpResponse.json(channel);
    }),

    http.get(at(apiRoutes.notifications), async () => {
      await wait();
      return HttpResponse.json({
        items: sec.notifications,
        unread: sec.notifications.filter((n) => !n.read).length,
      });
    }),
    http.post(at(apiRoutes.notificationsRead), async ({ request }) => {
      await wait();
      const parsed = markNotificationsReadSchema.safeParse(await body(request));
      if (!parsed.success) return validationError(parsed.error);
      for (const n of sec.notifications)
        if (parsed.data.ids === 'all' || parsed.data.ids.includes(n.id)) n.read = true;
      return HttpResponse.json({
        items: sec.notifications,
        unread: sec.notifications.filter((n) => !n.read).length,
      });
    }),

    http.get(at(apiRoutes.audit), async ({ request }) => {
      await wait();
      if (!isAdmin()) return forbidden();
      const failed = failure();
      if (failed) return failed;
      const url = new URL(request.url);
      const items = scenario() === 'empty' ? [] : auditFilter(url);
      const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1);
      const pageSize = Math.min(200, Math.max(1, Number(url.searchParams.get('pageSize') ?? 50) || 50));
      return HttpResponse.json({
        items: items.slice((page - 1) * pageSize, page * pageSize),
        total: items.length,
        page,
        pageSize,
      });
    }),
    http.get(at(apiRoutes.auditExport), async ({ request }) => {
      await wait();
      if (!isAdmin()) return forbidden();
      const rows = auditFilter(new URL(request.url))
        .slice()
        .reverse()
        .map((e) =>
          [
            e.at,
            e.actor?.email ?? '',
            e.actor?.name ?? '',
            e.action,
            e.outcome,
            e.resource ?? '',
            e.resourceId ?? '',
            e.ip ?? '',
            Object.keys(e.metadata).length ? JSON.stringify(e.metadata) : '',
          ]
            .map(csvCell)
            .join(','),
        );
      const csv = [
        'time,actor_email,actor_name,action,outcome,resource,resource_id,ip,details',
        ...rows,
      ].join('\r\n');
      return new HttpResponse(`${csv}\r\n`, { headers: { 'Content-Type': 'text/csv; charset=utf-8' } });
    }),
  ];
}
