// The job consumer (Phase 8). Claims jobs from the queue up to the worker's concurrency, runs
// each under a renewed lease, and writes results only while the lease is still ours:
//
//  - run:       execute a run (prompt executor), with timeout, cancellation, retries (P8-02…P8-06)
//  - browser_run: the same for browser task runs, claimed in a separate lane (P9-05)
//  - post_run:  create outbound deliveries and chained runs once a run has finished (P8-10)
//  - delivery:  POST one outbound webhook, retried on its own schedule (P8-10)
//
// A job whose lease is lost (stall, crash) is recovered by the maintenance loop and executed
// again by any worker: at-least-once delivery, with every attempt recorded (CLAUDE.md §2.6).
import { type ResolveHost, isTerminalRunState, retryDelayMs } from '@triggerx/core';
import type { Repositories, RunDoc } from '@triggerx/db';
import { type ClaimedJob, JOB_TYPES, type JobQueue } from '@triggerx/queue';
import type { Logger } from 'pino';
import { type ExecutionLog, ExecutionError, type Executor, RetryLaterError } from './executor';
import { createPostRunHandlers } from './post-run';

export interface EngineConfig {
  workerId: string;
  /** Jobs this worker runs at the same time (prompt runs, post-run work, deliveries). */
  concurrency: number;
  /** Browser task runs at the same time, in their own lane (P9-05); 0 turns the lane off. */
  browserConcurrency?: number;
  leaseMs: number;
  /** Polling interval: the fallback when change streams are unavailable (P8-01). */
  pollMs: number;
  retentionDays: number;
  maxChainDepth: number;
}

export interface EngineDependencies {
  config: EngineConfig;
  queue: JobQueue;
  repos: Repositories;
  executors: Partial<Record<RunDoc['target']['type'], Executor>>;
  logger: Logger;
  now?: () => Date;
  random?: () => number;
  resolveHost?: ResolveHost;
  fetch?: typeof fetch;
  /** Sends alert and test notifications to webhook and email channels (P11-04). */
  notifier?: { send(job: ClaimedJob): Promise<void> };
}

/** Why an execution was aborted. */
class AbortReason extends Error {
  constructor(readonly kind: 'cancelled' | 'timeout' | 'lease_lost' | 'shutdown') {
    super(kind);
  }
}

export interface Engine {
  start(): void;
  /** Stop claiming, let in-flight jobs finish within `graceMs`, then hand the rest back (P8-08). */
  stop(graceMs: number): Promise<void>;
  status(): { active: number; processed: number; claiming: boolean };
}

export function createEngine(deps: EngineDependencies): Engine {
  const { config, queue, repos } = deps;
  const now = deps.now ?? (() => new Date());
  const random = deps.random ?? Math.random;
  const log = deps.logger.child({ component: 'engine', workerId: config.workerId });
  const ex = repos.execution;
  const inFlight = new Map<string, { controller: AbortController; done: Promise<void> }>();
  // Lanes claim different job types with their own limits, so slow browser runs never take the
  // slots of prompt runs and webhook deliveries.
  const lanes = [
    {
      types: [
        JOB_TYPES.run,
        JOB_TYPES.postRun,
        JOB_TYPES.delivery,
        ...(deps.notifier ? [JOB_TYPES.notification] : []),
      ] as string[],
      max: config.concurrency,
      active: 0,
      pumping: false,
    },
    {
      types: [JOB_TYPES.browserRun] as string[],
      max: config.browserConcurrency ?? 0,
      active: 0,
      pumping: false,
    },
  ].filter((lane) => lane.max > 0);
  let processed = 0;
  let claiming = false;
  let pollTimer: NodeJS.Timeout | undefined;
  let unsubscribe: (() => void) | null = null;
  const post = createPostRunHandlers({ ...deps, log, now, random });

  const enqueuePost = (run: RunDoc) =>
    queue.enqueue({
      id: `post:${run._id.toString()}`,
      workspaceId: run.workspaceId.toString(),
      type: JOB_TYPES.postRun,
      maxAttempts: 5,
    });

  /** Renew the lease every third of its length; abort when it is lost or cancel was requested. */
  function heartbeat(job: ClaimedJob, controller: AbortController) {
    const timer = setInterval(
      () => {
        queue
          .extendLease(job.id, job.leaseToken, config.leaseMs)
          .then((state) => {
            if (!state) controller.abort(new AbortReason('lease_lost'));
            else if (state.cancelRequested) controller.abort(new AbortReason('cancelled'));
          })
          .catch((err: unknown) => log.warn({ err, jobId: job.id }, 'lease renewal failed'));
      },
      Math.max(250, Math.floor(config.leaseMs / 3)),
    );
    return () => clearInterval(timer);
  }

  async function runJob(job: ClaimedJob, controller: AbortController): Promise<void> {
    const ctx = { workspaceId: job.workspaceId };
    let run = await ex.get(ctx, job.id);
    if (!run) {
      await queue.fail(job.id, job.leaseToken, { error: 'The run no longer exists', retryAt: null });
      return;
    }
    if (isTerminalRunState(run.status)) {
      // Finished before (e.g. a crash after the result was saved, or cancelled while queued).
      await queue.complete(job.id, job.leaseToken);
      return;
    }
    const executor = deps.executors[run.target.type];
    const lines: Parameters<typeof ex.log>[3] = [];
    const write: ExecutionLog = (level, message, data) =>
      lines.push({ level, message, ...(data ? { data } : {}) });

    // Per-trigger overlap policy across all workers (P8-06): one slot per trigger.
    const slotKey =
      run.triggerId && run.concurrencyPolicy !== 'allow' ? `trigger:${run.triggerId.toString()}` : null;
    if (slotKey) {
      const ttlMs = run.timeoutSeconds * 1000 + config.leaseMs;
      if (!(await ex.acquireSlot(slotKey, 1, job.leaseToken, ttlMs, now()))) {
        if (run.concurrencyPolicy === 'skip_if_running') {
          await ex.cancel(ctx, run, now(), 'Skipped: the previous run of this trigger was still running');
          await queue.markCancelled(job.id, job.leaseToken);
        } else {
          await queue.release(job.id, job.leaseToken, new Date(now().getTime() + 2_000));
        }
        return;
      }
    }
    const stopHeartbeat = heartbeat(job, controller);
    const timeout = setTimeout(() => controller.abort(new AbortReason('timeout')), run.timeoutSeconds * 1000);
    try {
      const start = await ex.startAttempt(
        ctx,
        run,
        { token: job.leaseToken, workerId: config.workerId },
        now(),
      );
      if (!start.started) {
        const fresh = await ex.get(ctx, job.id);
        if (!fresh || isTerminalRunState(fresh.status)) await queue.complete(job.id, job.leaseToken);
        else await queue.release(job.id, job.leaseToken, new Date(now().getTime() + 1_000));
        return;
      }
      run = (await ex.get(ctx, job.id)) as RunDoc;
      write(
        start.recovered ? 'warn' : 'info',
        start.recovered
          ? `Attempt ${start.attempt} started on ${config.workerId} after the previous worker was lost`
          : `Attempt ${start.attempt} of ${run.maxAttempts} started on ${config.workerId}`,
      );
      if (!executor)
        throw new ExecutionError('validation', `No executor for ${run.target.type} targets yet`, false);
      try {
        const result = await executor.execute({
          run,
          attempt: start.attempt,
          signal: controller.signal,
          log: write,
          leaseToken: job.leaseToken,
        });
        if (controller.signal.aborted) throw controller.signal.reason;
        write('info', 'Run succeeded');
        if (
          await ex.finish(ctx, run, job.leaseToken, { status: 'succeeded', error: null, ...result }, now())
        ) {
          await queue.complete(job.id, job.leaseToken);
          await enqueuePost(run);
        }
      } catch (err) {
        await handleFailure(job, run, err, controller.signal.reason, write);
      }
    } finally {
      clearTimeout(timeout);
      stopHeartbeat();
      if (slotKey) await ex.releaseSlot(slotKey, job.leaseToken).catch(() => undefined);
      await ex
        .log(ctx, run._id, run.attempt, lines, now(), config.retentionDays)
        .catch((err: unknown) => log.warn({ err }, 'writing run logs failed'));
    }
  }

  async function handleFailure(
    job: ClaimedJob,
    run: RunDoc,
    err: unknown,
    reason: unknown,
    write: ExecutionLog,
  ) {
    const ctx = { workspaceId: job.workspaceId };
    const at = now();
    if (reason instanceof AbortReason) {
      if (reason.kind === 'lease_lost') {
        // Another worker owns the job now: write nothing (its writes would win anyway).
        log.warn({ runId: job.id }, 'lease lost during execution; result discarded');
        return;
      }
      if (reason.kind === 'shutdown') {
        write('warn', 'The worker is shutting down; the run will continue on another worker');
        if (await ex.deferAttempt(ctx, run, job.leaseToken, at, 'Handed back during shutdown', at)) {
          await queue.release(job.id, job.leaseToken, at);
        }
        return;
      }
      if (reason.kind === 'cancelled') {
        write('warn', 'Cancelled by a user');
        if (
          await ex.finish(
            ctx,
            run,
            job.leaseToken,
            { status: 'cancelled', error: null, note: 'Cancelled by a user' },
            at,
          )
        ) {
          await queue.markCancelled(job.id, job.leaseToken);
          await enqueuePost(run);
        }
        return;
      }
      write('error', `Stopped after the time limit of ${run.timeoutSeconds} s`);
      const error = { category: 'timeout', message: `The run took longer than ${run.timeoutSeconds} s` };
      if (await ex.finish(ctx, run, job.leaseToken, { status: 'timed_out', error }, at)) {
        await queue.fail(job.id, job.leaseToken, { error: error.message, retryAt: null });
        await enqueuePost(run);
      }
      return;
    }
    if (err instanceof RetryLaterError) {
      write('info', `Waiting: ${err.message}`);
      const until = new Date(at.getTime() + err.delayMs);
      if (await ex.deferAttempt(ctx, run, job.leaseToken, until, err.message, at)) {
        await queue.release(job.id, job.leaseToken, until);
      }
      return;
    }
    const failure =
      err instanceof ExecutionError
        ? err
        : new ExecutionError('unknown', err instanceof Error ? err.message : String(err), true);
    if (!(err instanceof ExecutionError)) log.error({ err, runId: job.id }, 'unexpected execution error');
    const error = { category: failure.category, message: failure.message.slice(0, 2_000) };
    write('error', failure.message, { category: failure.category, retryable: failure.retryable });
    // Claims that crashed before starting count too (the queue dead-letters on its own count).
    const used = Math.max(job.attempt, run.attempt);
    if (failure.retryable && used < run.maxAttempts) {
      const delay = retryDelayMs(run.retry, run.attempt, { retryAfterMs: failure.retryAfterMs, random });
      const retryAt = new Date(at.getTime() + delay);
      if (await ex.scheduleRetry(ctx, run, job.leaseToken, retryAt, error, at)) {
        await queue.fail(job.id, job.leaseToken, { error: error.message, retryAt });
      }
      return;
    }
    const deadLettered = failure.retryable;
    const note = deadLettered ? `All ${run.maxAttempts} attempts failed; moved to dead letters` : null;
    if (await ex.finish(ctx, run, job.leaseToken, { status: 'failed', error, deadLettered, note }, at)) {
      await queue.fail(job.id, job.leaseToken, { error: error.message, retryAt: deadLettered ? at : null });
      await enqueuePost(run);
    }
  }

  async function handle(job: ClaimedJob) {
    const controller = new AbortController();
    const done = (async () => {
      try {
        if (job.type === JOB_TYPES.run || job.type === JOB_TYPES.browserRun) await runJob(job, controller);
        else if (job.type === JOB_TYPES.postRun) await post.postRun(job);
        else if (job.type === JOB_TYPES.delivery) await post.deliver(job);
        else if (job.type === JOB_TYPES.notification && deps.notifier) await deps.notifier.send(job);
        else
          await queue.fail(job.id, job.leaseToken, { error: `Unknown job type ${job.type}`, retryAt: null });
      } catch (err) {
        log.error({ err, jobId: job.id, type: job.type }, 'job failed unexpectedly; retrying later');
        await queue
          .fail(job.id, job.leaseToken, { error: String(err), retryAt: new Date(now().getTime() + 30_000) })
          .catch(() => undefined);
      } finally {
        processed += 1;
        inFlight.delete(job.id);
      }
    })();
    inFlight.set(job.id, { controller, done });
    await done;
  }

  /** Claim while a lane has room (P8-06: worker-wide maximum per lane). */
  async function pumpLane(lane: (typeof lanes)[number]) {
    if (lane.pumping || !claiming) return;
    lane.pumping = true;
    try {
      while (claiming && lane.active < lane.max) {
        const job = (await queue.claim({
          workerId: config.workerId,
          leaseMs: config.leaseMs,
          types: lane.types,
        })) as ClaimedJob | null;
        if (!job) break;
        lane.active += 1;
        void handle(job).then(() => {
          lane.active -= 1;
          void pumpLane(lane);
        });
      }
    } catch (err) {
      log.error({ err }, 'claiming failed');
    } finally {
      lane.pumping = false;
    }
  }
  const pump = () => Promise.all(lanes.map(pumpLane));

  return {
    start() {
      claiming = true;
      unsubscribe = queue.onReady(() => void pump());
      pollTimer = setInterval(() => void pump(), config.pollMs);
      void pump();
      log.info(
        {
          concurrency: config.concurrency,
          browserConcurrency: config.browserConcurrency ?? 0,
          leaseMs: config.leaseMs,
        },
        'job engine started',
      );
    },

    async stop(graceMs) {
      claiming = false;
      clearInterval(pollTimer);
      unsubscribe?.();
      const pending = [...inFlight.values()];
      if (pending.length) log.info({ inFlight: pending.length, graceMs }, 'waiting for in-flight jobs');
      const all = Promise.all(pending.map((p) => p.done));
      const timedOut = await Promise.race([
        all.then(() => false),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(true), graceMs).unref()),
      ]);
      if (timedOut) {
        log.warn({ remaining: inFlight.size }, 'grace period over; handing remaining jobs back');
        for (const entry of inFlight.values()) entry.controller.abort(new AbortReason('shutdown'));
        await Promise.race([all, new Promise((resolve) => setTimeout(resolve, 5_000).unref())]);
      }
      log.info({ processed }, 'job engine stopped');
    },

    status: () => ({ active: inFlight.size, processed, claiming }),
  };
}
