// Background upkeep, safe to run on every worker at once (each step is idempotent):
//  - recovery (P8-07): jobs whose lease expired go back to the queue (or dead-letter), and their
//    runs are marked lost → retry_scheduled or failed with `worker_lost`;
//  - reconciler (CLAUDE.md §2.4): a queued run without a job gets one; a running run whose job is
//    gone is failed; a finished run whose post-run job is missing gets one;
//  - retention (P8-13): payloads of old runs are removed in small batches (logs and deliveries
//    expire through TTL indexes); expired browser artifacts lose their file, then their record (P9-06).
import { isTerminalJobStatus, JOB_TYPES, type JobQueue, runJob } from '@triggerx/queue';
import type { ArtifactStore } from '@triggerx/core';
import type { Repositories } from '@triggerx/db';
import type { Logger } from 'pino';

export interface MaintenanceConfig {
  recoveryIntervalMs: number;
  reconcileIntervalMs: number;
  retentionIntervalMs: number;
  retentionDays: number;
  leaseMs: number;
}

export interface Maintenance {
  recover(): Promise<number>;
  reconcile(): Promise<{ enqueued: number; failed: number; postRuns: number }>;
  purge(): Promise<number>;
  start(): void;
  stop(): void;
}

export function createMaintenance(deps: {
  config: MaintenanceConfig;
  queue: JobQueue;
  repos: Repositories;
  logger: Logger;
  /** Where artifact files live; without it, artifact retention is skipped. */
  store?: ArtifactStore;
  now?: () => Date;
}): Maintenance {
  const { config, queue, repos } = deps;
  const ex = repos.execution;
  const now = deps.now ?? (() => new Date());
  const log = deps.logger.child({ component: 'maintenance' });
  const timers: NodeJS.Timeout[] = [];

  const every = (ms: number, task: () => Promise<unknown>, name: string) => {
    let busy = false;
    timers.push(
      setInterval(() => {
        if (busy) return;
        busy = true;
        task()
          .catch((err: unknown) => log.error({ err }, `${name} failed`))
          .finally(() => {
            busy = false;
          });
      }, ms),
    );
  };

  const maintenance: Maintenance = {
    async recover() {
      const recovered = await queue.recoverExpired();
      for (const { job, outcome } of recovered) {
        if (job.type !== JOB_TYPES.run) continue;
        const ctx = { workspaceId: job.workspaceId };
        const run = await ex.get(ctx, job.id);
        if (!run || run.status !== 'running') continue;
        // If another worker already claimed the job again, its start wins and this CAS fails.
        await ex.markLost(ctx, run, outcome === 'requeued' ? 'retry' : 'failed', now());
        log.warn({ runId: job.id, outcome }, 'recovered a job from a lost worker');
      }
      return recovered.length;
    },

    async reconcile() {
      const at = now();
      const settled = new Date(at.getTime() - 2 * config.leaseMs);
      let enqueued = 0;
      let failed = 0;
      for (const run of await ex.staleQueued(new Date(at.getTime() - 10_000), 200)) {
        const added = await queue.enqueue(
          runJob({
            id: run._id.toString(),
            workspaceId: run.workspaceId.toString(),
            maxAttempts: run.maxAttempts,
            targetType: run.target.type,
            availableAt: run.nextAttemptAt,
          }),
        );
        if (added) {
          enqueued += 1;
          log.warn({ runId: run._id.toString() }, 'reconciler enqueued a run that had no job');
        }
      }
      for (const run of await ex.staleRunning(settled, 200)) {
        const job = await queue.get(run._id.toString());
        if (job && !isTerminalJobStatus(job.status)) continue;
        if (await ex.markLost({ workspaceId: run.workspaceId.toString() }, run, 'failed', at)) {
          failed += 1;
          log.warn({ runId: run._id.toString() }, 'reconciler failed a running run without a live job');
        }
      }
      let postRuns = 0;
      for (const run of await ex.pendingPostProcessing(new Date(at.getTime() - 10_000), 200)) {
        const added = await queue.enqueue({
          id: `post:${run._id.toString()}`,
          workspaceId: run.workspaceId.toString(),
          type: JOB_TYPES.postRun,
          maxAttempts: 5,
        });
        if (added) postRuns += 1;
      }
      return { enqueued, failed, postRuns };
    },

    async purge() {
      const before = new Date(now().getTime() - config.retentionDays * 86_400_000);
      let total = 0;
      // Small batches with pauses, so retention never competes with live traffic.
      for (let i = 0; i < 20; i += 1) {
        const purged = await ex.purgePayloads(before, 500, now());
        total += purged;
        if (purged < 500) break;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      if (total) log.info({ runs: total, retentionDays: config.retentionDays }, 'removed old run payloads');
      if (deps.store) {
        let files = 0;
        for (let i = 0; i < 20; i += 1) {
          const expired = await repos.artifacts.expired(now(), 200);
          for (const artifact of expired) {
            // The file goes first: a crash in between leaves a record whose file is gone (retried
            // next time), never an orphaned file.
            await deps.store.delete(artifact.storageKey);
            await repos.artifacts.deleteById(artifact._id);
          }
          files += expired.length;
          if (expired.length < 200) break;
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
        if (files) log.info({ artifacts: files }, 'removed expired artifacts');
        total += files;
      }
      return total;
    },

    start() {
      every(config.recoveryIntervalMs, () => maintenance.recover(), 'recovery');
      every(config.reconcileIntervalMs, () => maintenance.reconcile(), 'reconcile');
      every(config.retentionIntervalMs, () => maintenance.purge(), 'retention');
    },

    stop() {
      for (const timer of timers) clearInterval(timer);
      timers.length = 0;
    },
  };
  return maintenance;
}
