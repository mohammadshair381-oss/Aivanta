// MongoDB implementation of JobQueue (P8-01, P8-07). Jobs live in the `jobs` collection, which
// no other package touches (enforced by the boundary check). Claims are a single atomic
// findOneAndUpdate on an index-backed query; every state change after the claim filters on the
// lease token, which fences off workers whose lease has expired.
import { randomUUID } from 'node:crypto';
import type { ChangeStream, Collection, Db } from 'mongodb';
import {
  type ClaimOptions,
  type ClaimedJob,
  type EnqueueInput,
  type FailOptions,
  type FailOutcome,
  JOB_STATUSES,
  type Job,
  type JobQueue,
  type JobStatus,
  type QueueStats,
  type RecoveredJob,
} from './types';

export const JOBS_COLLECTION = 'jobs';

interface JobDocument extends Omit<Job, 'id'> {
  _id: string;
}

export interface MongoJobQueueOptions {
  now?: () => Date;
  /** Watch the collection for new or released jobs (needs a replica set). Default true. */
  changeStreams?: boolean;
}

const toJob = ({ _id, ...rest }: JobDocument): Job => ({ id: _id, ...rest, revivals: rest.revivals ?? 0 });
const isDuplicateKey = (err: unknown) => (err as { code?: number }).code === 11000;

/** Create the indexes the queue's queries rely on (idempotent). */
export async function ensureQueueIndexes(db: Db): Promise<void> {
  const jobs = db.collection<JobDocument>(JOBS_COLLECTION);
  await jobs.createIndexes([
    // Claim: status = queued, availableAt <= now, by priority then age (one cross-workspace queue).
    { key: { status: 1, priority: -1, availableAt: 1 }, name: 'claim' },
    // Recovery: running jobs by lease expiry.
    { key: { status: 1, leaseExpiresAt: 1 }, name: 'lease_expiry' },
    { key: { workspaceId: 1, status: 1, updatedAt: -1 }, name: 'workspace_status' },
  ]);
}

/**
 * `db` may be a function, resolved on first use: apps create the queue at startup, before their
 * database connection is open.
 */
export function createMongoJobQueue(db: Db | (() => Db), options: MongoJobQueueOptions = {}): JobQueue {
  let collection: Collection<JobDocument> | null = null;
  const col = () =>
    (collection ??= (typeof db === 'function' ? db() : db).collection<JobDocument>(JOBS_COLLECTION));
  const now = options.now ?? (() => new Date());
  const listeners = new Set<() => void>();
  let stream: ChangeStream | null = null;

  function startStream() {
    if (stream || options.changeStreams === false) return;
    try {
      stream = col().watch(
        [
          {
            $match: {
              $or: [{ operationType: 'insert' }, { 'updateDescription.updatedFields.status': 'queued' }],
            },
          },
        ],
        { fullDocument: 'default' },
      );
      stream.on('change', () => listeners.forEach((l) => l()));
      // Standalone servers have no change streams: polling in the consumer covers it.
      stream.on('error', () => {
        void stream?.close().catch(() => undefined);
        stream = null;
      });
    } catch {
      stream = null;
    }
  }

  const held = (id: string, leaseToken: string) => ({ _id: id, status: 'running' as const, leaseToken });

  return {
    async enqueue(input: EnqueueInput) {
      const at = now();
      try {
        await col().insertOne({
          _id: input.id,
          workspaceId: input.workspaceId,
          type: input.type,
          payload: input.payload ?? {},
          status: 'queued',
          priority: input.priority ?? 0,
          availableAt: input.availableAt ?? at,
          attempt: 0,
          maxAttempts: input.maxAttempts,
          workerId: null,
          leaseToken: null,
          leaseExpiresAt: null,
          cancelRequested: false,
          lastError: null,
          revivals: 0,
          createdAt: at,
          updatedAt: at,
        });
        return true;
      } catch (err) {
        if (isDuplicateKey(err)) return false;
        throw err;
      }
    },

    async claim({ workerId, leaseMs, types }: ClaimOptions) {
      const at = now();
      const doc = await col().findOneAndUpdate(
        { status: 'queued', availableAt: { $lte: at }, ...(types ? { type: { $in: types } } : {}) },
        {
          $set: {
            status: 'running',
            workerId,
            leaseToken: randomUUID(),
            leaseExpiresAt: new Date(at.getTime() + leaseMs),
            updatedAt: at,
          },
          $inc: { attempt: 1 },
        },
        { sort: { priority: -1, availableAt: 1 }, returnDocument: 'after' },
      );
      return doc ? (toJob(doc) as ClaimedJob) : null;
    },

    async extendLease(id, leaseToken, leaseMs) {
      const at = now();
      const doc = await col().findOneAndUpdate(
        held(id, leaseToken),
        { $set: { leaseExpiresAt: new Date(at.getTime() + leaseMs), updatedAt: at } },
        { returnDocument: 'after', projection: { cancelRequested: 1 } },
      );
      return doc ? { cancelRequested: Boolean(doc.cancelRequested) } : null;
    },

    async complete(id, leaseToken) {
      const result = await col().updateOne(held(id, leaseToken), {
        $set: { status: 'succeeded', leaseToken: null, leaseExpiresAt: null, updatedAt: now() },
      });
      return result.modifiedCount === 1;
    },

    async fail(id, leaseToken, { error, retryAt }: FailOptions): Promise<FailOutcome | null> {
      const job = await col().findOne(held(id, leaseToken));
      if (!job) return null;
      const exhausted = job.attempt >= job.maxAttempts;
      const outcome: FailOutcome =
        retryAt && !exhausted ? 'retry_scheduled' : exhausted && retryAt ? 'dead_lettered' : 'failed';
      const set =
        outcome === 'retry_scheduled'
          ? { status: 'queued' as const, availableAt: retryAt as Date }
          : { status: outcome === 'dead_lettered' ? ('dead_lettered' as const) : ('failed' as const) };
      const result = await col().updateOne(held(id, leaseToken), {
        $set: {
          ...set,
          lastError: error.slice(0, 2_000),
          leaseToken: null,
          leaseExpiresAt: null,
          updatedAt: now(),
        },
      });
      return result.modifiedCount === 1 ? outcome : null;
    },

    async release(id, leaseToken, availableAt) {
      const result = await col().updateOne(held(id, leaseToken), {
        $set: {
          status: 'queued',
          availableAt,
          leaseToken: null,
          leaseExpiresAt: null,
          workerId: null,
          updatedAt: now(),
        },
        $inc: { attempt: -1 },
      });
      return result.modifiedCount === 1;
    },

    async markCancelled(id, leaseToken) {
      const result = await col().updateOne(held(id, leaseToken), {
        $set: { status: 'cancelled', leaseToken: null, leaseExpiresAt: null, updatedAt: now() },
      });
      return result.modifiedCount === 1;
    },

    async cancel(id) {
      const at = now();
      const queued = await col().updateOne(
        { _id: id, status: 'queued' },
        { $set: { status: 'cancelled', cancelRequested: true, updatedAt: at } },
      );
      if (queued.modifiedCount === 1) return 'cancelled';
      const running = await col().updateOne(
        { _id: id, status: 'running' },
        { $set: { cancelRequested: true, updatedAt: at } },
      );
      return running.matchedCount === 1 ? 'requested' : null;
    },

    async recoverExpired() {
      const at = now();
      const recovered: RecoveredJob[] = [];
      // One by one, each with a compare-and-set on the expired lease token, so two sweepers never
      // recover the same lease twice.
      for (;;) {
        const expired = await col().findOne({ status: 'running', leaseExpiresAt: { $lt: at } });
        if (!expired) break;
        const exhausted = expired.attempt >= expired.maxAttempts;
        const doc = await col().findOneAndUpdate(
          { _id: expired._id, status: 'running', leaseToken: expired.leaseToken },
          {
            $set: {
              status: exhausted ? 'dead_lettered' : 'queued',
              availableAt: at,
              lastError: 'worker_lost: the worker stopped renewing its lease',
              leaseToken: null,
              leaseExpiresAt: null,
              workerId: null,
              updatedAt: at,
            },
          },
          { returnDocument: 'after' },
        );
        if (doc) recovered.push({ job: toJob(doc), outcome: exhausted ? 'dead_lettered' : 'requeued' });
      }
      return recovered;
    },

    async revive(id, availableAt) {
      const doc = await col().findOneAndUpdate(
        { _id: id, status: { $in: ['failed', 'dead_lettered'] } },
        {
          $set: {
            status: 'queued',
            attempt: 0,
            availableAt,
            workerId: null,
            leaseToken: null,
            leaseExpiresAt: null,
            cancelRequested: false,
            updatedAt: now(),
          },
          $inc: { revivals: 1 },
        },
        { returnDocument: 'after' },
      );
      return doc ? toJob(doc) : null;
    },

    async get(id) {
      const doc = await col().findOne({ _id: id });
      return doc ? toJob(doc) : null;
    },

    async stats(): Promise<QueueStats> {
      const at = now();
      const ready = { status: 'queued' as const, availableAt: { $lte: at } };
      const [counts, readyCount, oldest] = await Promise.all([
        col()
          .aggregate<{ _id: JobStatus; n: number }>([{ $group: { _id: '$status', n: { $sum: 1 } } }])
          .toArray(),
        col().countDocuments(ready),
        col()
          .find(ready, { projection: { availableAt: 1 } })
          .sort({ availableAt: 1 })
          .limit(1)
          .next(),
      ]);
      const byStatus = Object.fromEntries(JOB_STATUSES.map((s) => [s, 0])) as Record<JobStatus, number>;
      for (const c of counts) byStatus[c._id] = c.n;
      return { byStatus, ready: readyCount, oldestReadyAt: oldest ? (oldest.availableAt as Date) : null };
    },

    onReady(listener) {
      listeners.add(listener);
      startStream();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && stream) {
          void stream.close().catch(() => undefined);
          stream = null;
        }
      };
    },
  };
}
