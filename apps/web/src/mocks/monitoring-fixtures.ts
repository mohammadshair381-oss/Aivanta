// Phase 11 mock data: the monitoring overview (computed from the mock runs), alert rules and
// channels, notifications, the audit log, sessions, API tokens and two-factor state.
import {
  type AlertRule,
  type ApiTokenInfo,
  type AuditEvent,
  type Channel,
  type MonitoringOverview,
  type MonitoringRange,
  type Notification,
  type ProviderConnection,
  type RunDetail,
  type RunStatus,
  type SessionInfo,
  type User,
  runStatusSchema,
} from '@triggerx/shared';

const iso = (ms: number) => new Date(ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const RANGE_MS: Record<MonitoringRange, { ms: number; bucket: number }> = {
  '1h': { ms: HOUR, bucket: 5 * MIN },
  '24h': { ms: DAY, bucket: HOUR },
  '7d': { ms: 7 * DAY, bucket: 6 * HOUR },
  '30d': { ms: 30 * DAY, bucket: DAY },
};

const percentile = (sorted: number[], p: number) =>
  sorted.length ? (sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] as number) : null;

/** The monitoring page's data for a range, aggregated from the mock runs like the API does. */
export function buildMonitoringOverview(
  nowMs: number,
  range: MonitoringRange,
  runs: RunDetail[],
  providers: ProviderConnection[],
): MonitoringOverview {
  const spec = RANGE_MS[range];
  const from = nowMs - spec.ms;
  const inRange = runs.filter((r) => Date.parse(r.createdAt) >= from);
  const finished = inRange.filter((r) =>
    ['succeeded', 'failed', 'timed_out', 'cancelled'].includes(r.status),
  );
  const succeeded = inRange.filter((r) => r.status === 'succeeded').length;
  const failed = inRange.filter((r) => r.status === 'failed' || r.status === 'timed_out').length;
  const durations = inRange
    .map((r) => r.durationMs)
    .filter((d): d is number => d !== null)
    .sort((a, b) => a - b);
  const sum = (pick: (r: RunDetail) => number | null) => inRange.reduce((n, r) => n + (pick(r) ?? 0), 0);

  const empty = () =>
    Object.fromEntries(runStatusSchema.options.map((s) => [s, 0])) as Record<RunStatus, number>;
  const buckets = new Map<number, Record<RunStatus, number>>();
  for (let t = from - (from % spec.bucket); t <= nowMs; t += spec.bucket) buckets.set(t, empty());
  for (const r of inRange) {
    const t = Date.parse(r.createdAt);
    const key = t - (t % spec.bucket);
    const counts = buckets.get(key) ?? empty();
    counts[r.status] += 1;
    buckets.set(key, counts);
  }

  const group = (keyOf: (r: RunDetail) => { key: string; label: string }) => {
    const rows = new Map<
      string,
      {
        key: string;
        label: string;
        runs: number;
        inputTokens: number;
        outputTokens: number;
        costMicroUsd: number;
      }
    >();
    for (const r of inRange) {
      const { key, label } = keyOf(r);
      const row = rows.get(key) ?? { key, label, runs: 0, inputTokens: 0, outputTokens: 0, costMicroUsd: 0 };
      row.runs += 1;
      row.inputTokens += r.inputTokens ?? 0;
      row.outputTokens += r.outputTokens ?? 0;
      row.costMicroUsd += r.costMicroUsd ?? 0;
      rows.set(key, row);
    }
    return [...rows.values()].sort((a, b) => b.costMicroUsd - a.costMicroUsd || b.runs - a.runs).slice(0, 10);
  };

  const byTrigger = new Map<string, { triggerId: string; name: string; failed: number; total: number }>();
  for (const r of inRange) {
    if (!r.trigger) continue;
    const row = byTrigger.get(r.trigger.id) ?? {
      triggerId: r.trigger.id,
      name: r.trigger.name,
      failed: 0,
      total: 0,
    };
    row.total += 1;
    if (r.status === 'failed' || r.status === 'timed_out') row.failed += 1;
    byTrigger.set(r.trigger.id, row);
  }

  return {
    range,
    from: iso(from),
    to: iso(nowMs),
    totals: {
      runs: inRange.length,
      succeeded,
      failed,
      successRate: finished.length ? succeeded / finished.length : null,
      p50DurationMs: percentile(durations, 0.5),
      p95DurationMs: percentile(durations, 0.95),
      inputTokens: sum((r) => r.inputTokens),
      outputTokens: sum((r) => r.outputTokens),
      costMicroUsd: sum((r) => r.costMicroUsd),
      reExecutions: Math.max(1, Math.round(inRange.length / 40)),
    },
    series: [...buckets.entries()].map(([at, counts]) => ({ at: iso(at), counts })),
    costByProvider: group((r) => {
      const p = providers.find((c) => c.name === r.provider);
      return { key: p?.id ?? 'none', label: r.provider ?? 'No provider' };
    }).map((row) => ({ ...row, type: providers.find((c) => c.id === row.key)?.type ?? null })),
    costByModel: group((r) => ({ key: r.model ?? 'none', label: r.model ?? 'No model' })),
    costByTrigger: group((r) => ({
      key: r.trigger?.id ?? 'none',
      label: r.trigger?.name ?? 'Run without a trigger',
    })),
    topFailingTriggers: [...byTrigger.values()]
      .filter((t) => t.failed > 0)
      .sort((a, b) => b.failed - a.failed || b.total - a.total)
      .slice(0, 5),
    queue: { depth: 7, running: 3, oldestAgeSeconds: 42, deadLettered: 1 },
    workers: [
      {
        id: 'worker-1',
        status: 'online',
        version: '0.1.0',
        hostname: 'ops-box-1',
        lastHeartbeatAt: iso(nowMs - 4_000),
        activeJobs: 2,
        rssMb: 182,
      },
      {
        id: 'worker-2',
        status: 'online',
        version: '0.1.0',
        hostname: 'ops-box-1',
        lastHeartbeatAt: iso(nowMs - 9_000),
        activeJobs: 1,
        rssMb: 164,
      },
      {
        id: 'worker-3',
        status: 'stale',
        version: '0.1.0',
        hostname: 'ops-box-2',
        lastHeartbeatAt: iso(nowMs - 75_000),
        activeJobs: 0,
        rssMb: 140,
      },
    ],
    scheduler: { leaderId: 'worker-1', lastTickAt: iso(nowMs - 600), lagMs: 180, healthy: true },
  };
}

export interface SecurityFixtures {
  sessions: SessionInfo[];
  tokens: ApiTokenInfo[];
  /** Users (by id) with two-factor sign-in on; the mock accepts code 123456 and recovery codes. */
  twoFactorUsers: Set<string>;
  require2fa: boolean;
  rules: AlertRule[];
  channels: Channel[];
  notifications: Notification[];
  audit: AuditEvent[];
}

export const MOCK_TOTP_CODE = '123456';

export function createSecurityFixtures(nowMs: number, users: User[], triggerIds: string[]): SecurityFixtures {
  const actor = (u: User | undefined) => (u ? { id: u.id, name: u.name, email: u.email } : null);
  const [avery, eli, sam, robin] = users;
  const actions: Array<[string, string, string | null, number]> = [
    ['user.login', 'user', avery?.id ?? null, 0],
    ['prompt.update', 'prompt', 'prm_1', 1],
    ['trigger.create', 'trigger', triggerIds[0] ?? null, 1],
    ['run.cancel', 'run', 'run_7', 1],
    ['secret.create', 'secret', 'sec_1', 0],
    ['settings.security_update', 'setting', 'security', 0],
    ['provider.update', 'provider', 'prv_1', 3],
    ['user.login_failed', 'user', null, 2],
    ['api_token.create', 'api_token', 'tok_1', 3],
    ['user.role_change', 'user', sam?.id ?? null, 0],
    ['workflow.publish', 'workflow', 'wf_1', 1],
    ['channel.test', 'channel', 'ch_1', 0],
  ];
  const audit: AuditEvent[] = Array.from({ length: 64 }, (_, i) => {
    const [action, resource, resourceId, who] = actions[i % actions.length] as (typeof actions)[number];
    return {
      id: `aud_${i + 1}`,
      at: iso(nowMs - i * 47 * MIN),
      actor: action === 'user.login_failed' ? null : actor(users[who]),
      action,
      outcome: action.endsWith('_failed') ? 'failure' : 'success',
      resource,
      resourceId,
      ip: i % 3 ? '203.0.113.7' : '198.51.100.24',
      metadata: action === 'user.role_change' ? { from: 'editor', to: 'viewer' } : {},
    };
  });

  return {
    sessions: [
      {
        id: 'ses_1',
        current: true,
        createdAt: iso(nowMs - 2 * HOUR),
        lastSeenAt: iso(nowMs - MIN),
        ip: '203.0.113.7',
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/142.0',
      },
      {
        id: 'ses_2',
        current: false,
        createdAt: iso(nowMs - 3 * DAY),
        lastSeenAt: iso(nowMs - 5 * HOUR),
        ip: '198.51.100.24',
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Safari/605.1',
      },
      {
        id: 'ses_3',
        current: false,
        createdAt: iso(nowMs - 9 * DAY),
        lastSeenAt: iso(nowMs - 2 * DAY),
        ip: null,
        userAgent: 'curl/8.9.1',
      },
    ],
    tokens: [
      {
        id: 'tok_1',
        name: 'CI pipeline',
        prefix: 'tx_pat_Q3f1',
        scopes: ['read', 'write'],
        expiresAt: iso(nowMs + 60 * DAY),
        revokedAt: null,
        lastUsedAt: iso(nowMs - 20 * MIN),
        createdAt: iso(nowMs - 30 * DAY),
      },
      {
        id: 'tok_2',
        name: 'Grafana (read only)',
        prefix: 'tx_pat_m8Zp',
        scopes: ['read'],
        expiresAt: null,
        revokedAt: null,
        lastUsedAt: null,
        createdAt: iso(nowMs - 12 * DAY),
      },
      {
        id: 'tok_3',
        name: 'Old laptop script',
        prefix: 'tx_pat_a0Lk',
        scopes: ['read'],
        expiresAt: iso(nowMs - 2 * DAY),
        revokedAt: iso(nowMs - DAY),
        lastUsedAt: iso(nowMs - 40 * DAY),
        createdAt: iso(nowMs - 90 * DAY),
      },
    ],
    twoFactorUsers: new Set(robin ? [robin.id] : []),
    require2fa: false,
    rules: [
      {
        id: 'alr_1',
        name: 'Morning digest keeps failing',
        params: { type: 'consecutive_failures', count: 3, triggerId: triggerIds[0] ?? null },
        channelIds: ['ch_1', 'ch_2'],
        enabled: true,
        state: 'firing',
        lastValue: '"Morning digest" failed 3 times in a row',
        lastEvaluatedAt: iso(nowMs - 40_000),
        firedAt: iso(nowMs - 35 * MIN),
        resolvedAt: null,
      },
      {
        id: 'alr_2',
        name: 'Failure rate above 20%',
        params: { type: 'failure_rate', percent: 20, windowMinutes: 60, minRuns: 10 },
        channelIds: ['ch_1'],
        enabled: true,
        state: 'ok',
        lastValue: '4 of 52 runs failed (8%) in the last 60 min',
        lastEvaluatedAt: iso(nowMs - 40_000),
        firedAt: iso(nowMs - 3 * DAY),
        resolvedAt: iso(nowMs - 3 * DAY + 50 * MIN),
      },
      {
        id: 'alr_3',
        name: 'Worker silent',
        params: { type: 'worker_offline', minutes: 5 },
        channelIds: ['ch_2'],
        enabled: true,
        state: 'ok',
        lastValue: 'Every worker is sending heartbeats',
        lastEvaluatedAt: iso(nowMs - 40_000),
        firedAt: null,
        resolvedAt: null,
      },
      {
        id: 'alr_4',
        name: 'Daily spend over $25',
        params: { type: 'daily_cost', budgetMicroUsd: 25_000_000 },
        channelIds: ['ch_3'],
        enabled: false,
        state: 'ok',
        lastValue: null,
        lastEvaluatedAt: null,
        firedAt: null,
        resolvedAt: null,
      },
    ],
    channels: [
      { id: 'ch_1', name: 'In-app', config: { type: 'in_app' }, enabled: true, lastTest: null },
      {
        id: 'ch_2',
        name: '#ops-alerts (Slack)',
        config: { type: 'webhook', url: 'https://hooks.slack.com/services/T000/B000/XXXX', format: 'slack' },
        enabled: true,
        lastTest: { at: iso(nowMs - 2 * DAY), ok: true, error: null },
      },
      {
        id: 'ch_3',
        name: 'On-call email',
        config: { type: 'email', to: ['oncall@example.com'] },
        enabled: true,
        lastTest: {
          at: iso(nowMs - 6 * DAY),
          ok: false,
          error: 'Email is not configured (Settings → Email)',
        },
      },
    ],
    notifications: [
      {
        id: 'ntf_1',
        kind: 'firing',
        title: 'Alert: Morning digest keeps failing',
        message: '"Morning digest" failed 3 times in a row',
        read: false,
        createdAt: iso(nowMs - 35 * MIN),
      },
      {
        id: 'ntf_2',
        kind: 'resolved',
        title: 'Resolved: Failure rate above 20%',
        message: '1 of 31 runs failed (3%) in the last 60 min',
        read: false,
        createdAt: iso(nowMs - 3 * DAY + 50 * MIN),
      },
      {
        id: 'ntf_3',
        kind: 'firing',
        title: 'Alert: Failure rate above 20%',
        message: '9 of 30 runs failed (30%) in the last 60 min',
        read: true,
        createdAt: iso(nowMs - 3 * DAY),
      },
      {
        id: 'ntf_4',
        kind: 'test',
        title: 'Test notification for "In-app"',
        message: `${eli?.name ?? 'Someone'} sent this test from TriggerX. If you can read it, the channel works.`,
        read: true,
        createdAt: iso(nowMs - 5 * DAY),
      },
    ],
    audit,
  };
}
