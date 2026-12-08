// Blocking an unrecognized worker at the database (security incident 2026-12-05, PROGRESS D9).
//
// A worker that holds the database credentials could claim jobs and take scheduler or alert
// leases. These collection validators make MongoDB itself refuse any job claimed by, or lease held
// by, a worker whose ID matches the pattern (error 121), whatever code that worker runs. They are
// defence in depth: the real fix is that the worker no longer has working credentials.
//
// The rules are the ones applied by hand to the old database on 2026-12-05
// (.data/backups/worker-block-2026-12-05.txt), now as reviewed code:
//  - `jobs`: validationLevel `moderate`, so a job such a worker claimed before the block can still
//    be released and recovered by the healthy workers;
//  - `locks`: validationLevel `strict`, so such a worker can neither take nor renew a lease;
//  - `workers` (2026-12-08): validationLevel `strict`, so such a worker cannot register a heartbeat
//    under its own ID or hostname, and never shows as online.
//
// Changing collection rules needs the `collMod` privilege (e.g. `dbAdmin`), which the app's
// `readWrite` user does not have. Backups do not carry these rules: re-apply after a restore.
import type { mongo } from 'mongoose';

/** The worker the owner does not recognize (hostname of a Mac; IDs are `<hostname>-<pid>`). */
export const BLOCKED_WORKER_PATTERN = '^applys-MacBook-Pro\\.local';

/**
 * The collections the block covers, and the fields that name the worker. `jobs` is owned by
 * packages/queue (JOBS_COLLECTION). `workers` (heartbeats, added 2026-12-08 when the owner
 * decommissioned the Mac) checks both the worker ID and the hostname, so the Mac cannot appear as
 * an online worker under another ID either: the scheduler, alerts and agent tasks read heartbeats.
 */
const BLOCKED_FIELDS = { jobs: ['workerId'], locks: ['holder'], workers: ['_id', 'hostname'] } as const;
type BlockedCollection = keyof typeof BLOCKED_FIELDS;
const LEVELS: Record<BlockedCollection, 'moderate' | 'strict'> = {
  jobs: 'moderate',
  locks: 'strict',
  workers: 'strict',
};

export interface CollectionRules {
  validator: Record<string, unknown>;
  validationLevel: string;
  validationAction: string;
}

export function workerBlockRules(
  pattern = BLOCKED_WORKER_PATTERN,
): Record<BlockedCollection, CollectionRules> {
  const notBlocked = (field: string) => ({
    $or: [{ [field]: null }, { [field]: { $not: { $regex: pattern } } }],
  });
  const rules = (collection: BlockedCollection): CollectionRules => {
    const fields: readonly string[] = BLOCKED_FIELDS[collection];
    return {
      validator: fields.length === 1 ? notBlocked(fields[0]!) : { $and: fields.map(notBlocked) },
      validationLevel: LEVELS[collection],
      validationAction: 'error',
    };
  };
  return { jobs: rules('jobs'), locks: rules('locks'), workers: rules('workers') };
}

/**
 * `absent`: no validator (or the collection does not exist yet). `applied`: exactly this block.
 * `other`: some other validator, which this command never overwrites or removes.
 */
export type BlockState = 'absent' | 'applied' | 'other';

export interface WorkerBlockStatus {
  pattern: string;
  collections: Array<{
    name: BlockedCollection;
    exists: boolean;
    state: BlockState;
    current: CollectionRules | null;
  }>;
}

/** Key order does not matter to MongoDB; compare a canonical form. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export async function readWorkerBlock(
  db: mongo.Db,
  pattern = BLOCKED_WORKER_PATTERN,
): Promise<WorkerBlockStatus> {
  const wanted = workerBlockRules(pattern);
  const infos = await db.listCollections({}, { nameOnly: false }).toArray();
  const collections = (Object.keys(BLOCKED_FIELDS) as BlockedCollection[]).map((name) => {
    const info = infos.find((c) => c.name === name) as { options?: Record<string, unknown> } | undefined;
    const options = info?.options ?? {};
    const validator = options.validator as Record<string, unknown> | undefined;
    const current =
      validator && Object.keys(validator).length
        ? {
            validator,
            validationLevel: String(options.validationLevel ?? 'strict'),
            validationAction: String(options.validationAction ?? 'error'),
          }
        : null;
    const state: BlockState = !current
      ? 'absent'
      : canonical(current) === canonical(wanted[name])
        ? 'applied'
        : 'other';
    return { name, exists: Boolean(info), state, current };
  });
  return { pattern, collections };
}

export class WorkerBlockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkerBlockError';
  }
}

const NOT_ALLOWED =
  'This database user may not change collection rules (it lacks the collMod privilege). The app’s readWrite user cannot do this: run the command with a user that has dbAdmin on this database.';

async function guarded<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (err) {
    if ((err as { code?: number }).code === 13) throw new WorkerBlockError(NOT_ALLOWED);
    throw err;
  }
}

/** Add the block where it is absent; leave it where present; refuse to replace other rules. */
export async function applyWorkerBlock(
  db: mongo.Db,
  pattern = BLOCKED_WORKER_PATTERN,
): Promise<{ changed: BlockedCollection[]; status: WorkerBlockStatus }> {
  const before = await readWorkerBlock(db, pattern);
  const foreign = before.collections.filter((c) => c.state === 'other');
  if (foreign.length) {
    throw new WorkerBlockError(
      `Not changed: ${foreign.map((c) => c.name).join(', ')} already ${foreign.length === 1 ? 'has' : 'have'} other validation rules. Review them first; this command never replaces rules it did not create.`,
    );
  }
  const wanted = workerBlockRules(pattern);
  const changed: BlockedCollection[] = [];
  for (const c of before.collections) {
    if (c.state === 'applied') continue;
    await guarded(() =>
      c.exists
        ? db.command({ collMod: c.name, ...wanted[c.name] })
        : db.createCollection(c.name, wanted[c.name] as mongo.CreateCollectionOptions),
    );
    changed.push(c.name);
  }
  const status = await readWorkerBlock(db, pattern);
  const missing = status.collections.filter((c) => c.state !== 'applied');
  if (missing.length) {
    throw new WorkerBlockError(
      `The block could not be confirmed on: ${missing.map((c) => c.name).join(', ')}`,
    );
  }
  return { changed, status };
}

/** Undo: remove the block's rules (only where they are exactly this block). */
export async function removeWorkerBlock(
  db: mongo.Db,
  pattern = BLOCKED_WORKER_PATTERN,
): Promise<{ changed: BlockedCollection[]; status: WorkerBlockStatus }> {
  const before = await readWorkerBlock(db, pattern);
  const changed: BlockedCollection[] = [];
  for (const c of before.collections) {
    if (c.state !== 'applied') continue;
    await guarded(() =>
      db.command({ collMod: c.name, validator: {}, validationLevel: 'strict', validationAction: 'error' }),
    );
    changed.push(c.name);
  }
  return { changed, status: await readWorkerBlock(db, pattern) };
}
