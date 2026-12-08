// The scheduler (Phase 7): one leader across all workers turns due schedule slots into queued runs.
//
//  - Leadership is a lease in `locks` with a fencing token (P7-01). Every tick renews it; a
//    standby takes it once it expires.
//  - Each tick reads due triggers by `nextDueAt` (P7-02), plans the slots (misfires, max runs,
//    completion — @aivanta/core `planSlots`) and then, per trigger, creates the slot runs and
//    advances `nextFireAt` with a compare-and-set.
//  - With transactions (replica sets, Atlas) both writes and a lease check commit together.
//    Without them the runs are created first and the advance follows; a crash in between is
//    harmless because the unique slot index turns the retry into "already created" (P7-03).
import { DEFAULT_MISFIRE_GRACE_SECONDS, type SlotPlan, dueAtFor, planSlots } from '@aivanta/core';
import {
  type Database,
  FiringError,
  type NewRun,
  type Repositories,
  type RunDoc,
  type TriggerAdvance,
  type TriggerDoc,
  prepareRun,
  scheduleFromDoc,
  schedulePolicyFromDoc,
} from '@aivanta/db';
import { type JobQueue, runJob } from '@aivanta/queue';
import type { Logger } from 'pino';

export const SCHEDULER_LEASE = 'scheduler';

export interface SchedulerConfig {
  workerId: string;
  tickMs: number;
  leaseTtlMs: number;
  batchSize: number;
  misfireGraceSeconds: number;
  /** `auto` uses transactions when the deployment supports them (replica set or sharded). */
  transactions: 'auto' | 'on' | 'off';
}

export const DEFAULT_SCHEDULER_CONFIG: Omit<SchedulerConfig, 'workerId'> = {
  tickMs: 1_000,
  leaseTtlMs: 10_000,
  batchSize: 100,
  misfireGraceSeconds: DEFAULT_MISFIRE_GRACE_SECONDS,
  transactions: 'auto',
};

export interface SchedulerDependencies {
  config: SchedulerConfig;
  db: Database;
  repos: Pick<
    Repositories,
    'prompts' | 'browserTasks' | 'workflows' | 'automations' | 'runs' | 'leases' | 'scheduler' | 'triggers'
  >;
  logger: Logger;
  now?: () => Date;
  random?: () => number;
  /**
   * Test hook: called after a trigger's slot runs are written and before the advance is final
   * (inside the transaction, or between the two writes without one). Throwing simulates a crash.
   */
  afterRunsCreated?: (trigger: TriggerDoc) => void | Promise<void>;
  /** Phase 8: the created runs are enqueued (the reconciler covers a crash before this). */
  queue?: JobQueue;
}

export interface SchedulerStatus {
  role: 'leader' | 'standby' | 'stopped';
  leaderToken: number | null;
  lastTickAt: Date | null;
  lagMs: number | null;
}

export interface TickResult {
  role: 'leader' | 'standby';
  token: number | null;
  processed: number;
  runsCreated: number;
  misfires: number;
  lagMs: number;
}

/** The lease was lost while processing: stop writing. */
class DeposedError extends Error {}
/** Someone else advanced, edited or paused the trigger first: nothing to do. */
class StaleTriggerError extends Error {}

export interface Scheduler {
  tick(): Promise<TickResult>;
  start(): void;
  stop(): Promise<void>;
  status(): SchedulerStatus;
}

export function createScheduler(deps: SchedulerDependencies): Scheduler {
  const { config, repos } = deps;
  const now = deps.now ?? (() => new Date());
  const random = deps.random ?? Math.random;
  const log = deps.logger.child({ component: 'scheduler', workerId: config.workerId });
  const status: SchedulerStatus = { role: 'standby', leaderToken: null, lastTickAt: null, lagMs: null };
  let useTransactions: boolean | null = config.transactions === 'auto' ? null : config.transactions === 'on';
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<unknown> | null = null;
  let stopped = false;

  async function transactionsSupported(): Promise<boolean> {
    if (useTransactions !== null) return useTransactions;
    const hello = (await deps.db.connection.db?.admin().command({ hello: 1 })) as
      { setName?: string; msg?: string } | undefined;
    useTransactions = Boolean(hello?.setName || hello?.msg === 'isdbgrid');
    log.info({ transactions: useTransactions }, 'scheduler write mode chosen');
    return useTransactions;
  }

  /** The runs for the plan's slots that do not exist yet; a slot whose run cannot be built is reported. */
  async function buildRuns(trigger: TriggerDoc, plan: SlotPlan) {
    const ctx = { workspaceId: trigger.workspaceId.toString() };
    const existing = await repos.runs.existingSlots(ctx, trigger._id, plan.fire);
    const runs: NewRun[] = [];
    let error: TriggerDoc['lastScheduleError'] = null;
    let failed = 0;
    for (const slot of plan.fire) {
      if (existing.has(slot.getTime())) continue;
      try {
        runs.push(
          await prepareRun(repos, ctx, {
            trigger,
            source: 'schedule',
            idempotencyKey: `schedule:${trigger._id.toString()}:${slot.toISOString()}`,
            firedAt: slot,
            scheduledFor: slot,
          }),
        );
      } catch (err) {
        if (!(err instanceof FiringError)) throw err;
        failed += 1;
        const detail = err.issues.map((i) => i.message).join('; ');
        error = { message: detail ? `${err.message}: ${detail}` : err.message, at: now(), slot };
      }
    }
    return { ctx, runs, error, fired: plan.fire.length - failed };
  }

  function advanceFor(trigger: TriggerDoc, plan: SlotPlan, built: Awaited<ReturnType<typeof buildRuns>>) {
    const policy = schedulePolicyFromDoc(trigger.schedule as NonNullable<TriggerDoc['schedule']>);
    const change: TriggerAdvance = {
      set: {
        nextFireAt: plan.nextFireAt,
        nextDueAt: plan.nextFireAt ? dueAtFor(plan.nextFireAt, policy.jitterSeconds, random) : null,
      },
      inc: { firedCount: built.fired, misfireCount: plan.misfireCount },
    };
    // The trigger's last run (fired time and status) is copied from the newest created run by
    // `syncLastRun`, like for every other way a run starts.
    if (built.fired > 0) change.set.lastScheduleError = null;
    if (built.error) change.set.lastScheduleError = built.error;
    if (plan.lastMisfireAt) change.set.lastMisfireAt = plan.lastMisfireAt;
    if (plan.exhausted) {
      change.set.scheduleCompletedAt = now();
      change.set.enabled = false;
    }
    return change;
  }

  /** Returns the number of runs created, or null when another writer got there first. */
  async function processTrigger(
    trigger: TriggerDoc,
    token: number,
  ): Promise<{ runs: number; misfires: number } | null> {
    const at = now();
    if (
      trigger.type !== 'schedule' ||
      !trigger.schedule ||
      !trigger.enabled ||
      trigger.deletedAt ||
      !trigger.nextFireAt
    ) {
      // Not schedulable any more (defensive: the API clears these fields itself).
      await repos.scheduler.advance(trigger, token, { set: { nextFireAt: null, nextDueAt: null }, inc: {} });
      return null;
    }
    const plan = planSlots({
      schedule: scheduleFromDoc(trigger.schedule),
      policy: schedulePolicyFromDoc(trigger.schedule),
      nextFireAt: trigger.nextFireAt,
      firedCount: trigger.firedCount,
      anchor: trigger.createdAt,
      now: at,
      graceSeconds: config.misfireGraceSeconds,
    });
    const built = await buildRuns(trigger, plan);
    const change = advanceFor(trigger, plan, built);
    const created: RunDoc[] = [];

    if (await transactionsSupported()) {
      const session = await deps.db.connection.startSession();
      try {
        await session.withTransaction(async () => {
          if (!(await repos.leases.fence(SCHEDULER_LEASE, config.workerId, token, now(), session))) {
            throw new DeposedError();
          }
          if (!(await repos.scheduler.advance(trigger, token, change, session)))
            throw new StaleTriggerError();
          created.length = 0;
          for (const run of built.runs)
            created.push((await repos.runs.createQueued(built.ctx, run, session)).run);
          const newest = created.at(-1);
          if (newest) await repos.triggers.syncLastRun(built.ctx, trigger._id, newest, { session });
          // A crash here aborts the transaction: nothing of this slot is committed.
          await deps.afterRunsCreated?.(trigger);
        });
      } catch (err) {
        if (err instanceof StaleTriggerError) return null;
        throw err;
      } finally {
        await session.endSession();
      }
    } else {
      if (!(await repos.leases.holds(SCHEDULER_LEASE, config.workerId, token, now())))
        throw new DeposedError();
      for (const run of built.runs) created.push((await repos.runs.createQueued(built.ctx, run)).run);
      const newest = created.at(-1);
      if (newest) await repos.triggers.syncLastRun(built.ctx, trigger._id, newest);
      await deps.afterRunsCreated?.(trigger);
      if (!(await repos.scheduler.advance(trigger, token, change))) return null;
    }

    if (built.error) {
      log.warn(
        { triggerId: trigger._id.toString(), slot: built.error.slot, error: built.error.message },
        'schedule slot could not create a run',
      );
    }
    if (plan.misfireCount > 0) {
      log.warn(
        { triggerId: trigger._id.toString(), misfires: plan.misfireCount, lastMisfireAt: plan.lastMisfireAt },
        'schedule slots missed',
      );
    }
    if (plan.exhausted) log.info({ triggerId: trigger._id.toString() }, 'schedule completed');
    for (const run of created) {
      await deps.queue?.enqueue(
        runJob({
          id: run._id.toString(),
          workspaceId: built.ctx.workspaceId,
          maxAttempts: run.maxAttempts,
          targetType: run.target.type,
        }),
      );
    }
    return { runs: built.runs.length, misfires: plan.misfireCount };
  }

  async function tick(): Promise<TickResult> {
    const startedAt = now();
    const lease = await repos.leases.acquire(SCHEDULER_LEASE, config.workerId, config.leaseTtlMs, startedAt);
    if (!lease) {
      if (status.role === 'leader') log.warn('scheduler leadership lost');
      Object.assign(status, { role: 'standby', leaderToken: null, lagMs: null });
      return { role: 'standby', token: null, processed: 0, runsCreated: 0, misfires: 0, lagMs: 0 };
    }
    if (lease.acquired) log.info({ token: lease.token }, 'scheduler leadership acquired');
    status.role = 'leader';
    status.leaderToken = lease.token;

    const due = await repos.scheduler.dueTriggers(startedAt, config.batchSize);
    const first = due[0]?.nextDueAt;
    const lagMs = first ? Math.max(0, startedAt.getTime() - first.getTime()) : 0;
    let runsCreated = 0;
    let misfires = 0;
    for (const trigger of due) {
      try {
        const result = await processTrigger(trigger, lease.token);
        runsCreated += result?.runs ?? 0;
        misfires += result?.misfires ?? 0;
      } catch (err) {
        if (err instanceof DeposedError) {
          log.warn('scheduler lease lost during a tick; stopping writes');
          Object.assign(status, { role: 'standby', leaderToken: null });
          return { role: 'standby', token: null, processed: 0, runsCreated, misfires, lagMs };
        }
        log.error(
          { err, triggerId: trigger._id.toString() },
          'scheduling a trigger failed; retrying next tick',
        );
      }
    }
    status.lastTickAt = startedAt;
    status.lagMs = lagMs;
    await repos.scheduler.publishState({
      name: SCHEDULER_LEASE,
      leaderId: config.workerId,
      token: lease.token,
      lastTickAt: startedAt,
      lagMs,
      runsCreated,
      misfires,
    });
    return { role: 'leader', token: lease.token, processed: due.length, runsCreated, misfires, lagMs };
  }

  function schedule() {
    if (stopped) return;
    timer = setTimeout(() => {
      running = tick()
        .catch((err: unknown) => log.error({ err }, 'scheduler tick failed'))
        .finally(() => {
          running = null;
          schedule();
        });
    }, config.tickMs);
  }

  return {
    tick,
    start() {
      stopped = false;
      log.info({ tickMs: config.tickMs, leaseTtlMs: config.leaseTtlMs }, 'scheduler started');
      running = tick()
        .catch((err: unknown) => log.error({ err }, 'scheduler tick failed'))
        .finally(() => {
          running = null;
          schedule();
        });
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running;
      if (status.role === 'leader' && status.leaderToken !== null) {
        await repos.leases.release(SCHEDULER_LEASE, config.workerId, status.leaderToken);
        log.info('scheduler lease released');
      }
      Object.assign(status, { role: 'stopped', leaderToken: null });
    },
    status: () => ({ ...status }),
  };
}
