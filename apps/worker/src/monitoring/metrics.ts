// Prometheus metrics for the worker (P11-02), served on the local health port.
import { MetricsRegistry } from '@triggerx/core';
import type { JobQueue } from '@triggerx/queue';
import type { Engine } from '../engine/engine';
import type { Scheduler } from '../scheduler/scheduler';

export function createWorkerMetrics(deps: {
  workerId: string;
  engine?: Engine;
  scheduler?: Scheduler;
  queue?: JobQueue;
  lastHeartbeatAt: () => Date | null;
  now?: () => Date;
  startedAt?: number;
}) {
  const now = deps.now ?? (() => new Date());
  const registry = new MetricsRegistry().withProcessMetrics(deps.startedAt);
  const labels = { worker: deps.workerId };
  let processedSeen = 0;
  const processed = registry.counter('worker_jobs_processed_total', 'Jobs this worker has finished handling');
  registry.gauge('worker_jobs_active', 'Jobs this worker is running now', (g) =>
    g.set(deps.engine?.status().active ?? 0, labels),
  );
  registry.gauge(
    'worker_heartbeat_age_seconds',
    'Seconds since the last heartbeat reached the database',
    (g) => {
      const last = deps.lastHeartbeatAt();
      g.set(last ? (now().getTime() - last.getTime()) / 1000 : -1, labels);
    },
  );
  registry.gauge('scheduler_leader', '1 when this worker is the scheduler leader', (g) =>
    g.set(deps.scheduler?.status().role === 'leader' ? 1 : 0, labels),
  );
  registry.gauge('scheduler_lag_seconds', 'How late the most overdue trigger was at the last tick', (g) =>
    g.set((deps.scheduler?.status().lagMs ?? 0) / 1000, labels),
  );
  const jobs = registry.gauge('queue_jobs', 'Jobs in the queue by status');
  const ready = registry.gauge('queue_ready_jobs', 'Queued jobs that are ready to run');
  const oldest = registry.gauge('queue_oldest_ready_age_seconds', 'Age of the longest-waiting ready job');

  return {
    async render(): Promise<string> {
      const total = deps.engine?.status().processed ?? 0;
      if (total > processedSeen) processed.inc(labels, total - processedSeen);
      processedSeen = total;
      if (deps.queue) {
        try {
          const stats = await deps.queue.stats();
          jobs.reset();
          for (const [status, n] of Object.entries(stats.byStatus)) jobs.set(n, { status });
          ready.set(stats.ready);
          oldest.set(
            stats.oldestReadyAt ? Math.max(0, (now().getTime() - stats.oldestReadyAt.getTime()) / 1000) : 0,
          );
        } catch {
          // Database down: process and engine metrics are still useful.
        }
      }
      return registry.render();
    },
  };
}
