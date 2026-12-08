// A trigger's "last run": which run its list row and page describe, when that run fired, and the
// run's current status. Every writer goes through `syncLastRun` — run creation (manual, webhook,
// chained and scheduled runs) and every status change of a run — so all of them stay in step the
// same way.
//
// Each write is a compare-and-set, so concurrent or late writers cannot move it backwards:
//  - for the run already shown, only a higher status version is accepted (each status change of a
//    run increments `runs.statusVersion` atomically); a delayed write from a stalled worker can
//    never bring back "running" after "succeeded", whatever the workers' clocks say;
//    A final status (succeeded, failed, timed out, cancelled) is also accepted at any version
//    while the trigger still shows an unfinished one: a run never leaves a final state, and code
//    from before status versions (still running during a rolling deploy) moved runs without
//    counting;
//  - another run takes over only if it fired later (ties broken by id), so an older run that
//    finishes late never hides a newer one.
import { TERMINAL_RUN_STATES } from '@aivanta/core';
import type { ClientSession, Types } from 'mongoose';
import type { Database } from '../connection';
import type { RunDoc } from '../models';
import { type WorkspaceContext, toObjectId } from './ids';

/** What the sync reads from a run. */
export type LastRunSource = Pick<RunDoc, '_id' | 'status' | 'createdAt'> &
  Partial<Pick<RunDoc, 'scheduledFor' | 'statusVersion'>>;

export interface SyncLastRunOptions {
  /**
   * When the run fired, known by whoever creates it (the schedule slot, or the moment of "Run now",
   * the webhook call or the upstream run). Later status changes leave it out: the slot, or failing
   * that the creation time, stands in if such a change has to adopt the run.
   */
  firedAt?: Date;
  session?: ClientSession;
}

export function createLastRunSync(db: Database) {
  const { Trigger } = db.models;
  const trusted = <T>(value: T) => db.mongoose.trusted(value) as T;

  /** Copy `run` into the trigger's last-run fields if it is not older than what is there. */
  return async function syncLastRun(
    ctx: WorkspaceContext,
    triggerId: Types.ObjectId,
    run: LastRunSource,
    options: SyncLastRunOptions = {},
  ): Promise<boolean> {
    const version = run.statusVersion ?? 0;
    const write = { timestamps: false, ...(options.session ? { session: options.session } : {}) };
    const trigger = { workspaceId: toObjectId(ctx.workspaceId), _id: triggerId };

    // The run already shown: a newer status of it (the usual case after the first sync), or its
    // final status while an unfinished one is shown.
    const final = (TERMINAL_RUN_STATES as readonly string[]).includes(run.status);
    const same = await Trigger.updateOne(
      {
        ...trigger,
        lastRunId: run._id,
        $or: trusted([
          { lastRunVersion: trusted({ $lt: version }) },
          ...(final ? [{ lastRunStatus: trusted({ $nin: [...TERMINAL_RUN_STATES] }) }] : []),
        ]),
      },
      { $set: { lastRunStatus: run.status }, $max: { lastRunVersion: version } },
      write,
    );
    if (same.modifiedCount === 1) return true;

    // Another run is shown (or none): this one takes over if it fired later, or at the same moment
    // with a higher id. Never matches the run already shown, so a stale version stops here.
    const firedAt = options.firedAt ?? run.scheduledFor ?? run.createdAt;
    const taken = await Trigger.updateOne(
      {
        ...trigger,
        lastRunId: trusted({ $ne: run._id }),
        // Each operator object is marked trusted itself: the filter sanitizer looks at every one.
        $or: trusted([
          { lastFiredAt: null },
          { lastFiredAt: trusted({ $lt: firedAt }) },
          {
            lastFiredAt: firedAt,
            $or: trusted([{ lastRunId: null }, { lastRunId: trusted({ $lt: run._id }) }]),
          },
        ]),
      },
      {
        $set: {
          lastRunId: run._id,
          lastRunVersion: version,
          lastRunStatus: run.status,
          lastFiredAt: firedAt,
        },
      },
      write,
    );
    return taken.modifiedCount === 1;
  };
}

export type SyncLastRun = ReturnType<typeof createLastRunSync>;
