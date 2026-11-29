// Leader election (P7-01) and the scheduler's trigger reads and writes (P7-02, P7-11).
import type { ClientSession } from 'mongoose';
import type { Database } from '../connection';
import type { LockDoc, SchedulerStateDoc, TriggerDoc } from '../models';

const isDuplicateKey = (err: unknown) => (err as { code?: number }).code === 11000;

export interface Lease {
  token: number;
  /** True when this call took the lease (new holder or new term), false when it renewed it. */
  acquired: boolean;
}

export function createLeaseRepository(db: Database) {
  const { Lock } = db.models;
  const trusted = <T>(value: T) => db.mongoose.trusted(value) as T;

  return {
    /**
     * Renew our unexpired lease, or take the lease when it is free or expired (which starts a new
     * term with a higher token). Returns null while someone else holds it.
     */
    async acquire(name: string, holder: string, ttlMs: number, now: Date): Promise<Lease | null> {
      const expiresAt = new Date(now.getTime() + ttlMs);
      const renewed = await Lock.findOneAndUpdate(
        { _id: name, holder, expiresAt: trusted({ $gt: now }) },
        { $set: { expiresAt, renewedAt: now } },
        { returnDocument: 'after' },
      ).lean<LockDoc>();
      if (renewed) return { token: renewed.token, acquired: false };
      try {
        const taken = await Lock.findOneAndUpdate(
          { _id: name, expiresAt: trusted({ $lte: now }) },
          { $set: { holder, expiresAt, acquiredAt: now, renewedAt: now }, $inc: { token: 1 } },
          { returnDocument: 'after', upsert: true },
        ).lean<LockDoc>();
        return taken ? { token: taken.token, acquired: true } : null;
      } catch (err) {
        if (isDuplicateKey(err)) return null; // held by someone else
        throw err;
      }
    },

    /** Give the lease up early (graceful shutdown), so a standby takes over without waiting. */
    release: (name: string, holder: string, token: number) =>
      Lock.updateOne({ _id: name, holder, token }, { $set: { expiresAt: new Date(0) } }),

    /**
     * Inside a transaction: touch the lease only if we still hold it with this token. A takeover
     * by a new holder then conflicts with (and aborts) the transaction, so a deposed leader's
     * writes never commit. Returns false when the lease is no longer ours.
     */
    async fence(
      name: string,
      holder: string,
      token: number,
      now: Date,
      session: ClientSession,
    ): Promise<boolean> {
      const result = await Lock.updateOne(
        { _id: name, holder, token, expiresAt: trusted({ $gt: now }) },
        { $set: { renewedAt: now } },
        { session },
      );
      return result.matchedCount === 1;
    },

    /** Whether we still hold the lease with this token (outside transactions). */
    holds: async (name: string, holder: string, token: number, now: Date) =>
      (await Lock.countDocuments({ _id: name, holder, token, expiresAt: trusted({ $gt: now }) })) === 1,

    get: (name: string) => Lock.findById(name).lean<LockDoc>(),
  };
}

export interface TriggerAdvance {
  set: Partial<
    Pick<
      TriggerDoc,
      | 'nextFireAt'
      | 'nextDueAt'
      | 'lastFiredAt'
      | 'lastRunStatus'
      | 'lastMisfireAt'
      | 'scheduleCompletedAt'
      | 'lastScheduleError'
      | 'enabled'
    >
  >;
  inc: { firedCount?: number; misfireCount?: number };
}

export interface SchedulerTickReport {
  name: string;
  leaderId: string;
  token: number;
  lastTickAt: Date;
  lagMs: number;
  runsCreated: number;
  misfires: number;
}

export function createSchedulerRepository(db: Database) {
  const { Trigger, SchedulerState } = db.models;
  const trusted = <T>(value: T) => db.mongoose.trusted(value) as T;

  return {
    /** Triggers due now, most overdue first (index on `nextDueAt`; spans all workspaces). */
    dueTriggers: (now: Date, limit: number) =>
      Trigger.find({ nextDueAt: trusted({ $lte: now }) })
        .setOptions({ crossWorkspace: true })
        .sort({ nextDueAt: 1 })
        .limit(limit)
        .lean<TriggerDoc[]>(),

    /**
     * Compare-and-set advance: applies only if the trigger is still due at the same moment (nobody
     * advanced, edited, paused or deleted it meanwhile) and no newer leader has written it.
     */
    async advance(
      trigger: Pick<TriggerDoc, '_id' | 'workspaceId' | 'nextDueAt'>,
      fence: number,
      change: TriggerAdvance,
      session?: ClientSession,
    ): Promise<boolean> {
      const result = await Trigger.updateOne(
        {
          _id: trigger._id,
          workspaceId: trigger.workspaceId,
          nextDueAt: trigger.nextDueAt,
          schedulerFence: trusted({ $lte: fence }),
        },
        { $set: { ...change.set, schedulerFence: fence }, $inc: change.inc },
        session ? { session } : {},
      );
      return result.modifiedCount === 1;
    },

    publishState: (report: SchedulerTickReport) =>
      SchedulerState.updateOne(
        { _id: report.name },
        {
          $set: {
            leaderId: report.leaderId,
            token: report.token,
            lastTickAt: report.lastTickAt,
            lagMs: report.lagMs,
            updatedAt: report.lastTickAt,
          },
          $inc: { runsCreated: report.runsCreated, misfires: report.misfires },
        },
        { upsert: true },
      ),

    state: (name = 'scheduler') => SchedulerState.findById(name).lean<SchedulerStateDoc>(),
  };
}

export type LeaseRepository = ReturnType<typeof createLeaseRepository>;
export type SchedulerRepository = ReturnType<typeof createSchedulerRepository>;
