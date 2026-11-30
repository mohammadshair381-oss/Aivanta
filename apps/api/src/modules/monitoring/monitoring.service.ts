// The dashboard summary and the monitoring page (P11-01). Read-only: everything comes from MongoDB
// (runs, attempts, the queue, worker heartbeats and the scheduler's published state).
import type { Bucket, Repositories } from '@triggerx/db';
import type { JobQueue } from '@triggerx/queue';
import type { DashboardSummary, MonitoringOverview, MonitoringRange, RunListQuery } from '@triggerx/shared';
import type { AuthContext } from '../../http/auth-context';
import type { RunsService } from '../triggers/runs.service';
import type { TriggersService } from '../triggers/triggers.service';

interface Deps {
  repos: Repositories;
  queue: JobQueue;
  runs: RunsService;
  triggers: TriggersService;
  now?: () => Date;
}

const HOUR = 3_600_000;
const RANGES: Record<MonitoringRange, { ms: number; bucket: Bucket }> = {
  '1h': { ms: HOUR, bucket: { unit: 'minute', binSize: 5 } },
  '24h': { ms: 24 * HOUR, bucket: { unit: 'hour', binSize: 1 } },
  '7d': { ms: 7 * 24 * HOUR, bucket: { unit: 'hour', binSize: 6 } },
  '30d': { ms: 30 * 24 * HOUR, bucket: { unit: 'day', binSize: 1 } },
};
/** With the default 15 s heartbeat: "stale" after three missed beats, "offline" after two minutes. */
const STALE_AFTER_MS = 45_000;
const OFFLINE_AFTER_MS = 120_000;
const SCHEDULER_HEALTHY_MS = 15_000;

const workerStatus = (silentMs: number) =>
  silentMs > OFFLINE_AFTER_MS ? 'offline' : silentMs > STALE_AFTER_MS ? 'stale' : 'online';

export function createMonitoringService({ repos, queue, runs, triggers, now = () => new Date() }: Deps) {
  const ctx = (auth: AuthContext) => ({ workspaceId: auth.workspaceId });

  return {
    async overview(auth: AuthContext, range: MonitoringRange): Promise<MonitoringOverview> {
      const to = now();
      const spec = RANGES[range];
      const from = new Date(to.getTime() - spec.ms);
      const [runStats, reExecutions, stats, workers, scheduler] = await Promise.all([
        repos.insights.runOverview(ctx(auth), from, to, spec.bucket),
        repos.insights.reExecutions(ctx(auth), from, to),
        queue.stats(),
        repos.execution.workers(),
        repos.scheduler.state(),
      ]);
      const { totals } = runStats;
      return {
        range,
        from: from.toISOString(),
        to: to.toISOString(),
        totals: {
          runs: totals.runs,
          succeeded: totals.succeeded,
          failed: totals.failed,
          successRate: totals.finished > 0 ? totals.succeeded / totals.finished : null,
          p50DurationMs: totals.p50DurationMs,
          p95DurationMs: totals.p95DurationMs,
          inputTokens: totals.inputTokens,
          outputTokens: totals.outputTokens,
          costMicroUsd: totals.costMicroUsd,
          reExecutions,
        },
        series: runStats.series.map((s) => ({ at: s.at.toISOString(), counts: s.counts })),
        costByProvider: runStats.costByProvider.map((r) => ({
          ...r,
          type: (r.type ?? null) as MonitoringOverview['costByProvider'][number]['type'],
        })),
        costByModel: runStats.costByModel,
        costByTrigger: runStats.costByTrigger,
        topFailingTriggers: runStats.topFailingTriggers.map((t) => ({
          ...t,
          triggerId: t.triggerId.toString(),
        })),
        queue: {
          depth: stats.ready,
          running: stats.byStatus.running,
          oldestAgeSeconds: stats.oldestReadyAt
            ? Math.max(0, (to.getTime() - stats.oldestReadyAt.getTime()) / 1000)
            : null,
          deadLettered: stats.byStatus.dead_lettered,
        },
        workers: workers.map((w) => ({
          id: w._id,
          status: workerStatus(to.getTime() - w.lastHeartbeatAt.getTime()),
          version: w.version,
          hostname: w.hostname,
          lastHeartbeatAt: w.lastHeartbeatAt.toISOString(),
          activeJobs: w.activeJobs,
          rssMb: w.rssMb,
        })),
        scheduler: {
          leaderId: scheduler?.leaderId ?? null,
          lastTickAt: scheduler?.lastTickAt.toISOString() ?? null,
          lagMs: scheduler?.lagMs ?? null,
          healthy: Boolean(
            scheduler && to.getTime() - scheduler.lastTickAt.getTime() <= SCHEDULER_HEALTHY_MS,
          ),
        },
      };
    },

    async dashboard(auth: AuthContext): Promise<DashboardSummary> {
      const to = now();
      const from = new Date(to.getTime() - 24 * HOUR);
      const dayStart = new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate()));
      const recentQuery: RunListQuery = { page: 1, pageSize: 8 };
      const [stats, costToday, recent, upcoming, all] = await Promise.all([
        repos.insights.runOverview(ctx(auth), from, to, { unit: 'hour', binSize: 1 }),
        repos.insights.costBetween(ctx(auth), dayStart, to),
        runs.list(auth, recentQuery),
        triggers.upcoming(auth, 2),
        repos.triggers.all(ctx(auth)),
      ]);
      const { totals } = stats;
      return {
        stats: {
          runs24h: totals.runs,
          failedRuns24h: totals.failed,
          successRate24h: totals.finished > 0 ? totals.succeeded / totals.finished : null,
          activeTriggers: all.filter((t) => t.enabled).length,
          costTodayMicroUsd: costToday,
        },
        runsByHour: stats.series.map((s) => ({
          hour: s.at.toISOString(),
          succeeded: s.counts.succeeded,
          failed: s.counts.failed + s.counts.timed_out,
        })),
        recentRuns: recent.items,
        upcomingFires: upcoming.items
          .slice(0, 5)
          .map((f) => ({ triggerId: f.triggerId, triggerName: f.triggerName, fireAt: f.at })),
      };
    },
  };
}

export type MonitoringService = ReturnType<typeof createMonitoringService>;
