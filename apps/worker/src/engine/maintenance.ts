// Background upkeep, safe to run on every worker at once (each step is idempotent):
//  - recovery (P8-07): jobs whose lease expired go back to the queue (or dead-letter), and their
//    runs are marked lost → retry_scheduled or failed with `worker_lost`;
//  - reconciler (CLAUDE.md §2.4): a queued run without a job gets one; a queued run whose job ended
//    for good before the run started is failed; a running run whose job is gone is failed; a
//    finished run whose post-run job is missing gets one; a trigger's last run is re-copied;
//  - retention (P8-13): payloads of old runs are removed in small batches (logs and deliveries
//    expire through TTL indexes); expired browser artifacts lose their file, then their record (P9-06);
//  - automations (ADR-042): a managed trigger no live automation owns is turned off; an automation
//    whose trigger is gone is archived (legacy: its trigger was deleted) or paused and reported;
//    agent runs waiting with no worker that can run them get a "waiting for your PC" note, and
//    fail once they have waited past the limit.
import { isTerminalJobStatus, JOB_TYPES, type JobQueue, runJob } from '@aivanta/queue';
import type { ArtifactStore } from '@aivanta/core';
import type { DeliveryDoc, Repositories, RunDoc } from '@aivanta/db';
import type { Logger } from 'pino';
import { DELIVERY_MAX_ATTEMPTS, POST_RUN_MAX_ATTEMPTS } from './post-run';
import { type ReviveConfig, REVIVE_DEFAULTS, ensureJob } from './revive';
import { pruneSnapshots } from '../agents/folder-guard';

/** Stale queued runs checked per reconcile pass: up to 25 pages of 200. */
const STALE_PAGE_SIZE = 200;
const STALE_QUEUED_PAGES = 25;

export interface MaintenanceConfig {
  recoveryIntervalMs: number;
  reconcileIntervalMs: number;
  retentionIntervalMs: number;
  retentionDays: number;
  leaseMs: number;
  /** Back-off for reviving after-run steps and webhooks whose job ended for good. */
  revive?: ReviveConfig;
  /** An agent run waiting longer than this, with no capable worker online, fails (default 60 min). */
  agentWaitLimitMs?: number;
}

export interface Maintenance {
  recover(): Promise<number>;
  reconcile(): Promise<{
    enqueued: number;
    failed: number;
    unstarted: number;
    postRuns: number;
    revivedPostRuns: number;
    deliveries: number;
    revivedDeliveries: number;
    triggers: number;
    orphanTriggers: number;
    automationsWithoutTrigger: number;
    agentRunsNoticed: number;
    agentRunsFailed: number;
  }>;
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
  /** Folder tasks' pre-run copies (ADR-044); removed after 7 days. */
  agentRunsDir?: string;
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

  const revive = config.revive ?? REVIVE_DEFAULTS;
  const agentWaitLimitMs = config.agentWaitLimitMs ?? 60 * 60_000;
  /** Agent runs already given the "waiting for your PC" note by this process. */
  const noticed = new Set<string>();

  /** A revival is shown on the run (its logs) and in the worker log: work is retried, not lost. */
  async function noteRevival(
    ctx: { workspaceId: string },
    run: Pick<RunDoc, '_id' | 'attempt'>,
    what: string,
    outcome: Extract<Awaited<ReturnType<typeof ensureJob>>, { kind: 'revived' }>,
  ) {
    const { job, previous } = outcome;
    const message = `${what} stopped after ${previous.attempt} attempt${previous.attempt === 1 ? '' : 's'}${previous.lastError ? ` (last error: ${previous.lastError.slice(0, 300)})` : ''}; trying again at ${job.availableAt.toISOString()} (time ${job.revivals + 1})`;
    await ex.log(ctx, run._id, run.attempt, [{ level: 'warn', message }], now(), config.retentionDays);
    log.warn(
      { jobId: job.id, revivals: job.revivals, lastError: previous.lastError },
      'revived a job that had ended for good',
    );
  }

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
      let unstarted = 0;
      // Every stale queued or waiting run, page by page (bounded per pass).
      let after: Pick<RunDoc, '_id' | 'updatedAt'> | undefined;
      for (let page = 0; page < STALE_QUEUED_PAGES; page += 1) {
        const runs = await ex.staleQueued(new Date(at.getTime() - 10_000), STALE_PAGE_SIZE, after);
        for (const run of runs) {
          const id = run._id.toString();
          const ctx = { workspaceId: run.workspaceId.toString() };
          const added = await queue.enqueue(
            runJob({
              id,
              workspaceId: ctx.workspaceId,
              maxAttempts: run.maxAttempts,
              targetType: run.target.type,
              availableAt: run.nextAttemptAt,
            }),
          );
          if (added) {
            enqueued += 1;
            log.warn({ runId: id }, 'reconciler enqueued a run that had no job');
            continue;
          }
          // Its job exists. If that job ended for good, the run never started on its last attempt
          // (the worker stopped or failed between claiming and starting it) and nothing will
          // ever pick it up again: fail it. A job that is still queued or running is left alone.
          const job = await queue.get(id);
          if (job && (job.status === 'dead_lettered' || job.status === 'failed')) {
            if (await ex.failUnstarted(ctx, run, job.status, at)) {
              unstarted += 1;
              log.warn(
                { runId: id, jobStatus: job.status },
                'reconciler failed a run whose job ended before it started',
              );
              // Its post-run step (failure listeners, the trigger's last run), as when a run ends.
              await queue.enqueue({
                id: `post:${id}`,
                workspaceId: ctx.workspaceId,
                type: JOB_TYPES.postRun,
                maxAttempts: POST_RUN_MAX_ATTEMPTS,
              });
            }
          }
        }
        if (runs.length < STALE_PAGE_SIZE) break;
        after = runs.at(-1);
        if (page === STALE_QUEUED_PAGES - 1)
          log.warn(
            { checked: STALE_QUEUED_PAGES * STALE_PAGE_SIZE },
            'reconciler stopped early; the rest waits for the next pass',
          );
      }
      for (const run of await ex.staleRunning(settled, 200)) {
        const job = await queue.get(run._id.toString());
        if (job && !isTerminalJobStatus(job.status)) continue;
        if (await ex.markLost({ workspaceId: run.workspaceId.toString() }, run, 'failed', at)) {
          failed += 1;
          log.warn({ runId: run._id.toString() }, 'reconciler failed a running run without a live job');
        }
      }
      // After-run steps (chained runs, webhooks) of finished runs: a missing job is created; one
      // that ended for good (its attempts used up by errors or lost workers) is revived, with a
      // growing pause. Re-running the step is safe: chained runs are deduplicated by key, each
      // webhook is one delivery per run and action, and the trigger's last run never goes back.
      let postRuns = 0;
      let revivedPostRuns = 0;
      let afterRun: Pick<RunDoc, '_id' | 'finishedAt'> | undefined;
      for (let page = 0; page < STALE_QUEUED_PAGES; page += 1) {
        const runs = await ex.pendingPostProcessing(
          new Date(at.getTime() - 10_000),
          STALE_PAGE_SIZE,
          afterRun,
        );
        for (const run of runs) {
          const ctx = { workspaceId: run.workspaceId.toString() };
          const outcome = await ensureJob(
            queue,
            {
              id: `post:${run._id.toString()}`,
              workspaceId: ctx.workspaceId,
              type: JOB_TYPES.postRun,
              maxAttempts: POST_RUN_MAX_ATTEMPTS,
            },
            revive,
          );
          if (outcome.kind === 'enqueued') postRuns += 1;
          if (outcome.kind === 'revived') {
            revivedPostRuns += 1;
            await noteRevival(ctx, run, 'The after-run steps (chained runs, webhooks)', outcome);
          }
        }
        if (runs.length < STALE_PAGE_SIZE) break;
        afterRun = runs.at(-1);
      }

      // Outgoing webhooks still pending whose job is missing or ended without a result.
      let deliveries = 0;
      let revivedDeliveries = 0;
      let afterDelivery: Pick<DeliveryDoc, '_id' | 'updatedAt'> | undefined;
      for (let page = 0; page < STALE_QUEUED_PAGES; page += 1) {
        const pending = await ex.stalePendingDeliveries(
          new Date(at.getTime() - 10_000),
          STALE_PAGE_SIZE,
          afterDelivery,
        );
        for (const delivery of pending) {
          const ctx = { workspaceId: delivery.workspaceId.toString() };
          const outcome = await ensureJob(
            queue,
            {
              id: `delivery:${delivery._id.toString()}`,
              workspaceId: ctx.workspaceId,
              type: JOB_TYPES.delivery,
              maxAttempts: DELIVERY_MAX_ATTEMPTS,
            },
            revive,
          );
          if (outcome.kind === 'enqueued') {
            deliveries += 1;
            log.warn(
              { deliveryId: delivery._id.toString() },
              'reconciler enqueued a webhook that had no job',
            );
          }
          if (outcome.kind === 'revived') {
            revivedDeliveries += 1;
            const run = await ex.get(ctx, delivery.runId);
            if (run) await noteRevival(ctx, run, `The webhook to ${delivery.url}`, outcome);
          }
        }
        if (pending.length < STALE_PAGE_SIZE) break;
        afterDelivery = pending.at(-1);
      }
      // Triggers whose last run is shown as unfinished although the run has moved on (its copy
      // was lost, or code from before status versions moved it): copy the run's status again.
      let triggers = 0;
      for (const trigger of await repos.triggers.withUnfinishedLastRun(200)) {
        const ctx = { workspaceId: trigger.workspaceId.toString() };
        const run = trigger.lastRunId ? await ex.get(ctx, trigger.lastRunId) : null;
        if (!run || run.status === trigger.lastRunStatus) continue;
        if (await repos.triggers.syncLastRun(ctx, trigger._id, run)) triggers += 1;
      }
      if (triggers) log.info({ triggers }, "reconciler updated triggers' last-run status");

      // Automations (ADR-042). A managed trigger with no live owner was left by a crash between the
      // steps of an automation change: turned off, so it never fires on its own.
      let orphanTriggers = 0;
      for (const trigger of await repos.triggers.managedWithoutOwner(200)) {
        if (!trigger.enabled) continue;
        const ctx = { workspaceId: trigger.workspaceId.toString() };
        await repos.triggers.update(
          ctx,
          trigger._id.toString(),
          { enabled: false, nextFireAt: null, nextDueAt: null },
          null,
        );
        await repos.audit.record(ctx, {
          actorUserId: null,
          action: 'automation.orphan_trigger_disabled',
          outcome: 'success',
          targetType: 'trigger',
          targetId: trigger._id.toString(),
          metadata: { name: trigger.name },
        });
        orphanTriggers += 1;
        log.warn(
          { triggerId: trigger._id.toString() },
          'reconciler turned off a managed trigger no automation owns',
        );
      }
      // An automation whose trigger is gone. Legacy: its trigger was deleted on the Triggers page,
      // so the automation goes too (archived). Others: paused and reported; recreating the trigger
      // from the stored plan arrives with the planner (Phase 3).
      let automationsWithoutTrigger = 0;
      for (const automation of await repos.automations.withMissingTrigger(200)) {
        const ctx = { workspaceId: automation.workspaceId.toString() };
        const legacy = automation.engine === 'legacy';
        if (legacy) {
          if (!(await repos.automations.archive(ctx, automation._id, at))) continue;
        } else {
          if (automation.status === 'paused') continue;
          await repos.automations.update(ctx, automation._id, { status: 'paused' }, null);
        }
        await repos.audit.record(ctx, {
          actorUserId: null,
          action: legacy ? 'automation.archived_trigger_deleted' : 'automation.paused_trigger_missing',
          outcome: 'success',
          targetType: 'automation',
          targetId: automation._id.toString(),
          metadata: { name: automation.name, triggerId: automation.triggerId?.toString() ?? null },
        });
        automationsWithoutTrigger += 1;
        log.warn(
          { automationId: automation._id.toString(), legacy },
          'reconciler found an automation without its trigger',
        );
      }

      // Agent runs (local-first, ADR-042): with no worker that can run agents online, say so on the
      // run, and fail it once it has waited past the limit (it must not run hours late).
      let agentRunsNoticed = 0;
      let agentRunsFailed = 0;
      const waiting = await ex.waitingAgentRuns(new Date(at.getTime() - 60_000), 200);
      if (waiting.length) {
        const capable = await ex.capableWorkers('agent', new Date(at.getTime() - 90_000));
        if (capable.length === 0) {
          for (const run of waiting) {
            const id = run._id.toString();
            const ctx = { workspaceId: run.workspaceId.toString() };
            const since = (run.scheduledFor ?? run.createdAt).getTime();
            if (at.getTime() - since > agentWaitLimitMs) {
              if (await ex.failWaitingAgent(ctx, run, Math.round(agentWaitLimitMs / 60_000), at)) {
                agentRunsFailed += 1;
                await queue.enqueue({
                  id: `post:${id}`,
                  workspaceId: ctx.workspaceId,
                  type: JOB_TYPES.postRun,
                  maxAttempts: POST_RUN_MAX_ATTEMPTS,
                });
              }
            } else if (!noticed.has(id)) {
              noticed.add(id);
              await ex.log(
                ctx,
                run._id,
                run.attempt,
                [
                  {
                    level: 'warn',
                    message:
                      'Waiting for your PC: no Aivanta worker with OpenCode is running. Start it (pnpm dev or pnpm worker:supervise); this task fails if it cannot start within the hour.',
                  },
                ],
                at,
                config.retentionDays,
              );
              agentRunsNoticed += 1;
            }
          }
        }
      }
      return {
        enqueued,
        failed,
        unstarted,
        postRuns,
        revivedPostRuns,
        deliveries,
        revivedDeliveries,
        triggers,
        orphanTriggers,
        automationsWithoutTrigger,
        agentRunsNoticed,
        agentRunsFailed,
      };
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
      if (deps.agentRunsDir) {
        const copies = await pruneSnapshots(deps.agentRunsDir, now());
        if (copies) log.info({ copies }, 'removed old folder-task copies');
        total += copies;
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
