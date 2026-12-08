// Run execution writes (Phase 8). Every transition is a compare-and-set on the run's current
// status (and, while running, its lease token), checked against the state machine in
// @aivanta/core, so a stale worker or a late writer can never overwrite a newer state.
import { type RunState, assertTransition, redactText, redactValue } from '@aivanta/core';
import type { Types } from 'mongoose';
import type { Database } from '../connection';
import type {
  DeliveryAttemptDoc,
  DeliveryDoc,
  RunAttemptDoc,
  RunDoc,
  RunErrorDoc,
  WorkerDoc,
} from '../models';
import { type WorkspaceContext, toObjectId } from './ids';
import { type LastRunSource, createLastRunSync } from './last-run';

type HistoryEntry = RunDoc['history'][number];

/** Secrets never reach stored errors (P11-09): known shapes and connection strings are masked. */
const cleanError = <T extends RunErrorDoc | null | undefined>(error: T): T =>
  (error ? { ...error, message: redactText(error.message) } : error) as T;

export interface FinishPatch {
  status: Extract<RunState, 'succeeded' | 'failed' | 'timed_out' | 'cancelled'>;
  error?: RunErrorDoc | null;
  output?: RunDoc['output'];
  renderedPrompt?: RunDoc['renderedPrompt'];
  provider?: RunDoc['provider'];
  model?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  costMicroUsd?: number | null;
  deadLettered?: boolean;
  note?: string | null;
}

export function createExecutionRepository(db: Database) {
  const { Run, RunAttempt, RunLog, Delivery, Worker, Limiter } = db.models;
  const trusted = <T>(value: T) => db.mongoose.trusted(value) as T;
  const ws = (ctx: WorkspaceContext) => toObjectId(ctx.workspaceId);
  const syncLastRun = createLastRunSync(db);

  /**
   * Apply `to` (with intermediate steps) if the run is still exactly as read, then copy the new
   * status to the run's trigger. Every status change of every run comes through here, whether it
   * was scheduled, started by hand, by a webhook or by another run.
   */
  async function transition(
    ctx: WorkspaceContext,
    run: Pick<RunDoc, '_id' | 'status' | 'leaseToken'>,
    steps: RunState[],
    set: Record<string, unknown>,
    at: Date,
    attempt: number,
    note: string | null = null,
  ): Promise<boolean> {
    let from = run.status;
    const history: HistoryEntry[] = [];
    for (const to of steps) {
      assertTransition(from, to);
      history.push({ status: to, at, attempt, note });
      from = to;
    }
    const updated = await Run.findOneAndUpdate(
      { workspaceId: ws(ctx), _id: run._id, status: run.status, leaseToken: run.leaseToken },
      {
        $set: { ...set, status: from },
        $push: { history: { $each: history } },
        $inc: { statusVersion: 1 },
      },
      { returnDocument: 'after' },
    )
      .select('triggerId status statusVersion scheduledFor createdAt')
      .lean<LastRunSource & Pick<RunDoc, 'triggerId'>>();
    if (!updated) return false;
    if (updated.triggerId) {
      try {
        await syncLastRun(ctx, updated.triggerId, updated);
      } catch {
        // The run's own state is saved; the trigger catches up with the next change of this run,
        // and the post-run job copies the final status again once the run has finished.
      }
    }
    return true;
  }

  return {
    get: (ctx: WorkspaceContext, runId: Types.ObjectId | string) =>
      Run.findOne({ workspaceId: ws(ctx), _id: toObjectId(runId) }).lean<RunDoc>(),

    /**
     * Start an attempt under a new lease. A run found still `running` belonged to a lost worker:
     * its attempt is closed as lost and this one is marked `recovered`.
     */
    async startAttempt(
      ctx: WorkspaceContext,
      run: RunDoc,
      lease: { token: string; workerId: string },
      at: Date,
    ): Promise<{ started: boolean; recovered: boolean; attempt: number }> {
      // Attempts are numbered by the run itself: 1, 2, 3… with no gaps, whatever happened to
      // earlier claims of the job.
      const attempt = run.attempt + 1;
      const steps: RunState[] =
        run.status === 'queued'
          ? ['running']
          : run.status === 'retry_scheduled'
            ? ['queued', 'running']
            : run.status === 'running'
              ? ['retry_scheduled', 'queued', 'running']
              : [];
      if (steps.length === 0) return { started: false, recovered: false, attempt };
      const lostError = {
        category: 'worker_lost',
        message: 'The worker stopped before finishing this attempt',
      };
      // Close any earlier attempt a crashed worker left open.
      const closed = await RunAttempt.updateMany(
        { workspaceId: ws(ctx), runId: run._id, number: trusted({ $lt: attempt }), status: 'running' },
        { $set: { status: 'failed', finishedAt: at, error: lostError } },
      );
      // A re-execution after a lost worker: the run is still running (not yet swept) or was swept
      // with worker_lost, or the previous attempt was lost. A worker can stop after saving the run's
      // new status but before closing its attempt, and recovery can close an attempt as lost while
      // its worker saves a result: the run's own state does not show those.
      const previous =
        attempt > 1
          ? await RunAttempt.findOne({ workspaceId: ws(ctx), runId: run._id, number: attempt - 1 })
              .select('error')
              .lean<Pick<RunAttemptDoc, 'error'>>()
          : null;
      const recovered =
        run.status === 'running' ||
        run.error?.category === 'worker_lost' ||
        closed.modifiedCount > 0 ||
        previous?.error?.category === 'worker_lost';
      // The attempt record is written first: a crash right after it leaves a record the next start
      // overwrites (same number), never a started run without its attempt.
      await RunAttempt.updateOne(
        { workspaceId: ws(ctx), runId: run._id, number: attempt },
        {
          $set: {
            workerId: lease.workerId,
            leaseToken: lease.token,
            status: 'running',
            recovered,
            startedAt: at,
            finishedAt: null,
            durationMs: null,
            error: null,
          },
        },
        { upsert: true },
      );
      const started = await transition(
        ctx,
        run,
        steps,
        {
          leaseToken: lease.token,
          workerId: lease.workerId,
          attempt,
          nextAttemptAt: null,
          startedAt: run.startedAt ?? at,
        },
        at,
        attempt,
        recovered ? 'Recovered after the previous worker was lost' : null,
      );
      if (!started) {
        await RunAttempt.deleteOne({
          workspaceId: ws(ctx),
          runId: run._id,
          number: attempt,
          leaseToken: lease.token,
        });
      }
      return { started, recovered, attempt };
    },

    /** Final result of the current attempt; false when the lease is no longer ours. */
    async finish(ctx: WorkspaceContext, run: RunDoc, leaseToken: string, patch: FinishPatch, at: Date) {
      const { status, note = null, ...rest } = patch;
      const fields = 'error' in rest ? { ...rest, error: cleanError(rest.error) } : rest;
      const durationMs = run.startedAt ? at.getTime() - run.startedAt.getTime() : null;
      const ok = await transition(
        ctx,
        { _id: run._id, status: 'running', leaseToken },
        [status],
        { ...fields, finishedAt: at, durationMs, leaseToken: null },
        at,
        run.attempt,
        note,
      );
      if (ok)
        await this.closeAttempt(
          ctx,
          run._id,
          run.attempt,
          leaseToken,
          status,
          cleanError(patch.error ?? null),
          at,
        );
      return ok;
    },

    /** The attempt failed but another one follows at `nextAttemptAt`. */
    async scheduleRetry(
      ctx: WorkspaceContext,
      run: RunDoc,
      leaseToken: string,
      nextAttemptAt: Date,
      error: RunErrorDoc,
      at: Date,
    ) {
      error = cleanError(error);
      const ok = await transition(
        ctx,
        { _id: run._id, status: 'running', leaseToken },
        ['retry_scheduled'],
        { nextAttemptAt, error, leaseToken: null },
        at,
        run.attempt,
        `Retry ${run.attempt + 1} of ${run.maxAttempts} at ${nextAttemptAt.toISOString()}`,
      );
      if (ok) await this.closeAttempt(ctx, run._id, run.attempt, leaseToken, 'retry_scheduled', error, at);
      return ok;
    },

    /** Recovery of a lost worker's run: retry later, or fail with `worker_lost` (P8-07). */
    async markLost(ctx: WorkspaceContext, run: RunDoc, outcome: 'retry' | 'failed', at: Date) {
      if (run.status !== 'running') return false;
      const error = { category: 'worker_lost', message: 'The worker stopped renewing its lease' };
      await this.closeAttempt(ctx, run._id, run.attempt, run.leaseToken ?? '', 'failed', error, at);
      return outcome === 'retry'
        ? transition(
            ctx,
            run,
            ['retry_scheduled'],
            { nextAttemptAt: at, error, leaseToken: null },
            at,
            run.attempt,
            'Worker lost; retrying',
          )
        : transition(
            ctx,
            run,
            ['failed'],
            { error, finishedAt: at, leaseToken: null, deadLettered: true },
            at,
            run.attempt,
            'Worker lost; no attempts left',
          );
    },

    /**
     * A queued or waiting run whose job ended for good (dead-lettered or failed) before the run
     * could start: the job's last attempt went to a worker that stopped, or failed, between
     * claiming it and starting the run. Nothing would ever run it, so it fails (P8-07). A
     * compare-and-set like every transition: whoever calls it, it happens once, and never to a
     * run that has started or finished meanwhile. The trigger's last run follows (transition).
     */
    async failUnstarted(
      ctx: WorkspaceContext,
      run: RunDoc,
      jobStatus: 'dead_lettered' | 'failed',
      at: Date,
    ): Promise<boolean> {
      if (run.status !== 'queued' && run.status !== 'retry_scheduled') return false;
      return transition(
        ctx,
        run,
        ['failed'],
        {
          error: {
            category: 'worker_lost',
            message:
              'The run could not start: its job used all its attempts before the run began (the worker stopped or failed first)',
          },
          finishedAt: at,
          nextAttemptAt: null,
          leaseToken: null,
          deadLettered: jobStatus === 'dead_lettered',
        },
        at,
        run.attempt,
        `Job ${jobStatus === 'dead_lettered' ? 'dead-lettered' : 'failed'} before the run started`,
      );
    },

    /**
     * An agent run that waited too long for a worker that can run agents (ADR-042, local-first):
     * it fails instead of running hours late. Compare-and-set like every transition.
     */
    async failWaitingAgent(
      ctx: WorkspaceContext,
      run: RunDoc,
      waitedMinutes: number,
      at: Date,
    ): Promise<boolean> {
      if (run.status !== 'queued' && run.status !== 'retry_scheduled') return false;
      return transition(
        ctx,
        run,
        ['failed'],
        {
          error: {
            category: 'worker_lost',
            message: `Your PC's Aivanta worker was not available: no worker that can run agent tasks picked this up within ${waitedMinutes} minutes. Start Aivanta on your PC (pnpm dev or pnpm worker:supervise) with OpenCode running, then run it again.`,
          },
          finishedAt: at,
          nextAttemptAt: null,
          leaseToken: null,
          deadLettered: false,
        },
        at,
        run.attempt,
        'Not started: no worker that can run agent tasks was available',
      );
    },

    /** Agent runs (all workspaces) still waiting to start, created before `before`. */
    waitingAgentRuns: (before: Date, limit: number) =>
      Run.find({
        status: trusted({ $in: ['queued', 'retry_scheduled'] }),
        'target.type': 'agent_task',
        createdAt: trusted({ $lt: before }),
      })
        .setOptions({ crossWorkspace: true })
        .sort({ createdAt: 1 })
        .limit(limit)
        .lean<RunDoc[]>(),

    /** Cancel: queued or waiting runs at once; a running run is asked to stop (P8-05). */
    /**
     * Cancel: queued or waiting runs at once; a running run is asked to stop (P8-05). `note`
     * explains why (default: a user cancelled it).
     */
    async cancel(
      ctx: WorkspaceContext,
      run: RunDoc,
      at: Date,
      note = 'Cancelled by a user',
    ): Promise<'cancelled' | 'requested' | null> {
      if (run.status === 'queued' || run.status === 'retry_scheduled') {
        const ok = await transition(
          ctx,
          run,
          ['cancelled'],
          { finishedAt: at, nextAttemptAt: null },
          at,
          run.attempt,
          note,
        );
        return ok ? 'cancelled' : null;
      }
      if (run.status === 'running') {
        await Run.updateOne(
          { workspaceId: ws(ctx), _id: run._id, status: 'running' },
          { $set: { cancelRequestedAt: at } },
        );
        return 'requested';
      }
      return null;
    },

    /**
     * Undo the start of an attempt that could not proceed for a reason that is not the run's fault
     * (a shared limit was full, the worker is shutting down): back to waiting, attempt not counted.
     */
    async deferAttempt(
      ctx: WorkspaceContext,
      run: RunDoc,
      leaseToken: string,
      until: Date,
      note: string,
      at: Date,
    ) {
      const ok = await transition(
        ctx,
        { _id: run._id, status: 'running', leaseToken },
        ['retry_scheduled'],
        { nextAttemptAt: until, leaseToken: null, attempt: Math.max(0, run.attempt - 1) },
        at,
        run.attempt,
        note,
      );
      if (ok)
        await RunAttempt.deleteOne({ workspaceId: ws(ctx), runId: run._id, number: run.attempt, leaseToken });
      return ok;
    },

    async closeAttempt(
      ctx: WorkspaceContext,
      runId: Types.ObjectId,
      number: number,
      leaseToken: string,
      status: RunAttemptDoc['status'],
      error: RunErrorDoc | null,
      at: Date,
    ) {
      const attempt = await RunAttempt.findOne({ workspaceId: ws(ctx), runId, number }).lean<RunAttemptDoc>();
      if (!attempt || attempt.status !== 'running' || (leaseToken && attempt.leaseToken !== leaseToken))
        return;
      await RunAttempt.updateOne(
        { workspaceId: ws(ctx), runId, number, status: 'running' },
        { $set: { status, error, finishedAt: at, durationMs: at.getTime() - attempt.startedAt.getTime() } },
      );
    },

    attempts: (ctx: WorkspaceContext, runId: Types.ObjectId) =>
      RunAttempt.find({ workspaceId: ws(ctx), runId })
        .sort({ number: 1 })
        .lean<RunAttemptDoc[]>(),

    async log(
      ctx: WorkspaceContext,
      runId: Types.ObjectId,
      attempt: number,
      entries: Array<{
        level: 'debug' | 'info' | 'warn' | 'error';
        message: string;
        data?: Record<string, unknown>;
      }>,
      at: Date,
      retentionDays: number,
    ) {
      if (entries.length === 0) return;
      const expiresAt = new Date(at.getTime() + retentionDays * 86_400_000);
      await RunLog.insertMany(
        entries.map((e, i) => ({
          workspaceId: ws(ctx),
          runId,
          attempt,
          at: new Date(at.getTime() + i),
          level: e.level,
          // Log lines are free text from executors and providers: mask secrets before storing.
          message: redactText(e.message).slice(0, 2_000),
          data: e.data ? (redactValue(e.data) as Record<string, unknown>) : null,
          expiresAt,
        })),
      );
    },

    logs: (ctx: WorkspaceContext, runId: Types.ObjectId, limit = 500) =>
      RunLog.find({ workspaceId: ws(ctx), runId })
        .sort({ at: 1 })
        .limit(limit)
        .lean(),

    markPostProcessed: (ctx: WorkspaceContext, runId: Types.ObjectId, at: Date) =>
      Run.updateOne(
        { workspaceId: ws(ctx), _id: runId, postProcessedAt: null },
        { $set: { postProcessedAt: at } },
      ),

    // ── Deliveries (P8-10) ──
    async ensureDelivery(
      ctx: WorkspaceContext,
      input: Pick<DeliveryDoc, 'runId' | 'actionIndex' | 'url' | 'idempotencyKey'>,
      retentionDays: number,
      at: Date,
    ): Promise<DeliveryDoc> {
      const doc = await Delivery.findOneAndUpdate(
        { workspaceId: ws(ctx), runId: input.runId, actionIndex: input.actionIndex },
        {
          $setOnInsert: {
            url: input.url,
            idempotencyKey: input.idempotencyKey,
            status: 'pending',
            attempts: [],
            expiresAt: new Date(at.getTime() + retentionDays * 86_400_000),
          },
        },
        { upsert: true, returnDocument: 'after' },
      ).lean<DeliveryDoc>();
      if (!doc) throw new Error('delivery upsert failed');
      return doc;
    },

    getDelivery: (ctx: WorkspaceContext, id: Types.ObjectId | string) =>
      Delivery.findOne({ workspaceId: ws(ctx), _id: toObjectId(id) }).lean<DeliveryDoc>(),

    recordDeliveryAttempt: (
      ctx: WorkspaceContext,
      id: Types.ObjectId,
      attempt: DeliveryAttemptDoc,
      status: DeliveryDoc['status'],
    ) =>
      Delivery.updateOne(
        { workspaceId: ws(ctx), _id: id },
        { $push: { attempts: attempt }, $set: { status } },
      ),

    deliveries: (ctx: WorkspaceContext, runId: Types.ObjectId) =>
      Delivery.find({ workspaceId: ws(ctx), runId })
        .sort({ actionIndex: 1 })
        .lean<DeliveryDoc[]>(),

    // ── Reconciler and retention scans (cross-workspace) ──
    /**
     * Queued or waiting runs not touched for a while: their jobs may be missing or ended. Oldest
     * first; pass the last run of a page as `after` for the next one, so runs that legitimately
     * wait a long time never hide the ones behind them.
     */
    staleQueued: (before: Date, limit: number, after?: Pick<RunDoc, '_id' | 'updatedAt'>) =>
      Run.find({
        status: trusted({ $in: ['queued', 'retry_scheduled'] }),
        updatedAt: trusted({ $lte: before }),
        ...(after
          ? {
              $or: trusted([
                { updatedAt: trusted({ $gt: after.updatedAt }) },
                { updatedAt: after.updatedAt, _id: trusted({ $gt: after._id }) },
              ]),
            }
          : {}),
      })
        .setOptions({ crossWorkspace: true })
        .sort({ updatedAt: 1, _id: 1 })
        .limit(limit)
        .lean<RunDoc[]>(),

    staleRunning: (before: Date, limit: number) =>
      Run.find({ status: 'running', updatedAt: trusted({ $lte: before }) })
        .setOptions({ crossWorkspace: true })
        .sort({ updatedAt: 1 })
        .limit(limit)
        .lean<RunDoc[]>(),

    /** Finished runs whose post-run actions were not created yet. */
    /**
     * Finished runs whose after-run step has not completed. Oldest first; pass the last run of a
     * page as `after` for the next one (runs waiting for a revived job must not hide others).
     */
    pendingPostProcessing: (before: Date, limit: number, after?: Pick<RunDoc, '_id' | 'finishedAt'>) =>
      Run.find({
        postProcessedAt: trusted({ $type: 'null' }),
        finishedAt: trusted({ $lte: before }),
        ...(after?.finishedAt
          ? {
              $or: trusted([
                { finishedAt: trusted({ $gt: after.finishedAt }) },
                { finishedAt: after.finishedAt, _id: trusted({ $gt: after._id }) },
              ]),
            }
          : {}),
      })
        .setOptions({ crossWorkspace: true })
        .sort({ finishedAt: 1, _id: 1 })
        .limit(limit)
        .lean<RunDoc[]>(),

    /**
     * Outgoing webhooks still pending and untouched since `before` (all workspaces): their job may
     * have ended without a result (a worker stopped while sending). Oldest first, paged like above.
     */
    stalePendingDeliveries: (before: Date, limit: number, after?: Pick<DeliveryDoc, '_id' | 'updatedAt'>) =>
      Delivery.find({
        status: 'pending',
        updatedAt: trusted({ $lte: before }),
        ...(after
          ? {
              $or: trusted([
                { updatedAt: trusted({ $gt: after.updatedAt }) },
                { updatedAt: after.updatedAt, _id: trusted({ $gt: after._id }) },
              ]),
            }
          : {}),
      })
        .setOptions({ crossWorkspace: true })
        .sort({ updatedAt: 1, _id: 1 })
        .limit(limit)
        .lean<DeliveryDoc[]>(),

    /** Retention: drop payloads of runs finished before `before`, in one bounded batch (P8-13). */
    async purgePayloads(before: Date, limit: number, at: Date): Promise<number> {
      const ids = await Run.find({
        payloadsPurgedAt: trusted({ $type: 'null' }),
        finishedAt: trusted({ $lte: before }),
      })
        .setOptions({ crossWorkspace: true })
        .select('_id')
        .limit(limit)
        .lean<Array<{ _id: Types.ObjectId }>>();
      if (ids.length === 0) return 0;
      const result = await Run.updateMany(
        { _id: trusted({ $in: ids.map((d) => d._id) }) },
        { $set: { input: {}, context: {}, output: null, renderedPrompt: null, payloadsPurgedAt: at } },
      ).setOptions({ crossWorkspace: true });
      return result.modifiedCount;
    },

    // ── Workers (P8-07) ──
    heartbeatWorker: (worker: Omit<WorkerDoc, 'expiresAt'>, ttlMs: number) =>
      Worker.updateOne(
        { _id: worker._id },
        { $set: { ...worker, expiresAt: new Date(worker.lastHeartbeatAt.getTime() + ttlMs) } },
        { upsert: true },
      ),

    removeWorker: (id: string) => Worker.deleteOne({ _id: id }),

    /**
     * A worker that starts on a host replaces the records of earlier processes there that stopped
     * heartbeating (a crash the supervisor recovered from), so they do not show as offline.
     */
    pruneReplacedWorkers: (hostname: string, exceptId: string, silentSince: Date) =>
      Worker.deleteMany({
        hostname,
        _id: trusted({ $ne: exceptId }),
        lastHeartbeatAt: trusted({ $lt: silentSince }),
      }),

    workers: () => Worker.find({}).sort({ startedAt: 1 }).lean<WorkerDoc[]>(),

    /** Workers that can run `capability` and heartbeated since `since` (ADR-042). */
    capableWorkers: (capability: string, since: Date) =>
      Worker.find({ capabilities: capability, lastHeartbeatAt: trusted({ $gte: since }) }).lean<
        WorkerDoc[]
      >(),

    // ── Limiters (P8-06) ──
    /** Take one of `limit` slots for `key`; expired slots (crashed holders) are freed first. */
    async acquireSlot(key: string, limit: number, token: string, ttlMs: number, at: Date): Promise<boolean> {
      await Limiter.updateOne({ _id: key }, { $pull: { slots: { expiresAt: { $lte: at } } } });
      try {
        const result = await Limiter.updateOne(
          { _id: key, [`slots.${limit - 1}`]: trusted({ $exists: false }) },
          { $push: { slots: { token, expiresAt: new Date(at.getTime() + ttlMs) } } },
          { upsert: true },
        );
        return result.modifiedCount + result.upsertedCount === 1;
      } catch (err) {
        if ((err as { code?: number }).code === 11000) return false; // full: the upsert collided
        throw err;
      }
    },

    releaseSlot: (key: string, token: string) =>
      Limiter.updateOne({ _id: key }, { $pull: { slots: { token } } }),
  };
}

export type ExecutionRepository = ReturnType<typeof createExecutionRepository>;
