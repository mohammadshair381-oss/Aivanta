// Making sure idempotent background work (a run's after-run step, an outgoing webhook) has a job
// that can still run — without ever creating a second job for it. The job ID is the work's
// identity: if the job is missing it is enqueued; if it ended for good (dead-lettered after its
// attempts, or failed) while the work is still undone, that same job is revived.
import type { EnqueueInput, Job, JobQueue } from '@aivanta/queue';

export interface ReviveConfig {
  /** Wait before the first revival, counted from when the job ended; doubles with each revival. */
  baseDelayMs: number;
  /** The longest wait between revivals. */
  maxDelayMs: number;
}

/** 1 min, 2, 4, 8 … up to 6 h: work that keeps failing is retried rarely, but never dropped. */
export const REVIVE_DEFAULTS: ReviveConfig = { baseDelayMs: 60_000, maxDelayMs: 6 * 3_600_000 };

export type EnsureJobOutcome =
  | { kind: 'enqueued' }
  /** The job had ended for good; `previous` is how it ended (its last error, its attempts). */
  | { kind: 'revived'; job: Job; previous: Job }
  /** The job exists and can still run (queued, running), or succeeded: nothing to do. */
  | { kind: 'present' };

export async function ensureJob(
  queue: JobQueue,
  input: EnqueueInput,
  config: ReviveConfig = REVIVE_DEFAULTS,
): Promise<EnsureJobOutcome> {
  if (await queue.enqueue(input)) return { kind: 'enqueued' };
  const previous = await queue.get(input.id);
  if (!previous || (previous.status !== 'failed' && previous.status !== 'dead_lettered'))
    return { kind: 'present' };
  const delay = Math.min(config.maxDelayMs, config.baseDelayMs * 2 ** previous.revivals);
  // A compare-and-set in the queue: with several workers, one revives it and the others see it queued.
  const job = await queue.revive(input.id, new Date(previous.updatedAt.getTime() + delay));
  return job ? { kind: 'revived', job, previous } : { kind: 'present' };
}
