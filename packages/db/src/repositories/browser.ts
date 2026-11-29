// Browser automation repositories (Phase 9): tasks + versions, secrets, session profiles,
// artifacts and run steps. Every query is workspace-scoped except the retention scan.
import type { ClientSession, Types } from 'mongoose';
import type { Database } from '../connection';
import type {
  ArtifactDoc,
  BrowserSessionDoc,
  BrowserTaskDoc,
  BrowserTaskSnapshotDoc,
  BrowserTaskVersionDoc,
  RunStepDoc,
  SecretDoc,
} from '../models';
import { type WorkspaceContext, toObjectId } from './ids';

const isDuplicateKey = (err: unknown) => (err as { code?: number }).code === 11000;
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export class DuplicateNameError extends Error {
  constructor(what: string) {
    super(`A ${what} with this name already exists`);
    this.name = 'DuplicateNameError';
  }
}
export class VersionConflictError extends Error {
  constructor(readonly latestVersion: number) {
    super(`Someone saved version ${latestVersion} in the meantime`);
    this.name = 'VersionConflictError';
  }
}
export class ArchivedError extends Error {
  constructor() {
    super('Archived items are read-only; restore it first');
    this.name = 'ArchivedError';
  }
}

export interface Author {
  id: string | null;
  name: string;
}

export function createBrowserTaskRepository(db: Database) {
  const { BrowserTask, BrowserTaskVersion } = db.models;
  const scope = (ctx: WorkspaceContext) => ({ workspaceId: toObjectId(ctx.workspaceId) });
  const trusted = <T>(value: T) => db.mongoose.trusted(value) as T;

  async function inTransaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
    const session = await db.connection.startSession();
    try {
      let result: T | undefined;
      await session.withTransaction(async () => {
        result = await work(session);
      });
      return result as T;
    } finally {
      await session.endSession();
    }
  }

  const writeVersion = (
    ctx: WorkspaceContext,
    session: ClientSession,
    taskId: Types.ObjectId,
    version: number,
    snapshot: BrowserTaskSnapshotDoc,
    note: string,
    author: Author,
  ) =>
    BrowserTaskVersion.create(
      [
        {
          workspaceId: toObjectId(ctx.workspaceId),
          taskId,
          version,
          snapshot,
          note,
          authorId: author.id ? toObjectId(author.id) : null,
          authorName: author.name,
        },
      ],
      { session },
    );

  return {
    async list(ctx: WorkspaceContext, filter: { search?: string; archived: 'false' | 'true' | 'all' }) {
      const query: Record<string, unknown> = { ...scope(ctx) };
      if (filter.archived === 'false') query.archivedAt = null;
      if (filter.archived === 'true') query.archivedAt = trusted({ $ne: null });
      if (filter.search) query.name = new RegExp(escapeRegex(filter.search), 'i');
      return BrowserTask.find(query).sort({ updatedAt: -1 }).limit(200).lean<BrowserTaskDoc[]>();
    },

    get: (ctx: WorkspaceContext, id: string) =>
      BrowserTask.findOne({ ...scope(ctx), _id: toObjectId(id) }).lean<BrowserTaskDoc>(),

    getMany: (ctx: WorkspaceContext, ids: string[]) =>
      BrowserTask.find({ ...scope(ctx), _id: trusted({ $in: ids.map((id) => toObjectId(id)) }) }).lean<
        BrowserTaskDoc[]
      >(),

    async create(
      ctx: WorkspaceContext,
      id: Types.ObjectId,
      snapshot: BrowserTaskSnapshotDoc,
      note: string,
      author: Author,
    ) {
      try {
        return await inTransaction(async (session) => {
          const authorId = author.id ? toObjectId(author.id) : null;
          const [doc] = await BrowserTask.create(
            [
              {
                _id: id,
                workspaceId: toObjectId(ctx.workspaceId),
                ...snapshot,
                nameKey: snapshot.name.trim().toLowerCase(),
                latestVersion: 1,
                createdBy: authorId,
                updatedBy: authorId,
              },
            ],
            { session },
          );
          if (!doc) throw new Error('browser task insert failed');
          await writeVersion(ctx, session, id, 1, snapshot, note, author);
          return doc.toObject() as BrowserTaskDoc;
        });
      } catch (err) {
        if (isDuplicateKey(err)) throw new DuplicateNameError('browser task');
        throw err;
      }
    },

    /** New immutable version with a compare-and-set on `latestVersion`. */
    async saveVersion(
      ctx: WorkspaceContext,
      id: string,
      input: { baseVersion: number; snapshot: BrowserTaskSnapshotDoc; note: string; author: Author },
    ): Promise<BrowserTaskDoc> {
      const taskId = toObjectId(id);
      try {
        return await inTransaction(async (session) => {
          const next = input.baseVersion + 1;
          const updated = await BrowserTask.findOneAndUpdate(
            { ...scope(ctx), _id: taskId, latestVersion: input.baseVersion, archivedAt: null },
            {
              $set: {
                ...input.snapshot,
                nameKey: input.snapshot.name.trim().toLowerCase(),
                latestVersion: next,
                updatedBy: input.author.id ? toObjectId(input.author.id) : null,
              },
            },
            { returnDocument: 'after', runValidators: true, session },
          ).lean<BrowserTaskDoc>();
          if (!updated) {
            const current = await BrowserTask.findOne({ ...scope(ctx), _id: taskId }, null, {
              session,
            }).lean<BrowserTaskDoc>();
            if (!current) throw new Error('not found');
            if (current.archivedAt) throw new ArchivedError();
            throw new VersionConflictError(current.latestVersion);
          }
          await writeVersion(ctx, session, taskId, next, input.snapshot, input.note, input.author);
          return updated;
        });
      } catch (err) {
        if (isDuplicateKey(err)) {
          if (String((err as Error).message).includes('nameKey'))
            throw new DuplicateNameError('browser task');
          const current = await BrowserTask.findOne({ ...scope(ctx), _id: taskId }).lean<BrowserTaskDoc>();
          throw new VersionConflictError(current?.latestVersion ?? input.baseVersion + 1);
        }
        throw err;
      }
    },

    listVersions: (ctx: WorkspaceContext, taskId: string) =>
      BrowserTaskVersion.find({ ...scope(ctx), taskId: toObjectId(taskId) })
        .select('-snapshot')
        .sort({ version: -1 })
        .lean<Array<Omit<BrowserTaskVersionDoc, 'snapshot'>>>(),

    getVersion: (ctx: WorkspaceContext, taskId: string, version: number) =>
      BrowserTaskVersion.findOne({
        ...scope(ctx),
        taskId: toObjectId(taskId),
        version,
      }).lean<BrowserTaskVersionDoc>(),

    setArchived: (ctx: WorkspaceContext, id: string, archived: boolean, by: string | null) =>
      BrowserTask.findOneAndUpdate(
        { ...scope(ctx), _id: toObjectId(id) },
        { $set: { archivedAt: archived ? new Date() : null, updatedBy: by ? toObjectId(by) : null } },
        { returnDocument: 'after' },
      ).lean<BrowserTaskDoc>(),

    setLastRunStatus: (ctx: WorkspaceContext, id: Types.ObjectId, status: string) =>
      BrowserTask.updateOne(
        { ...scope(ctx), _id: id },
        { $set: { lastRunStatus: status } },
        { timestamps: false },
      ),

    /** Tasks using a session profile (it cannot be deleted while in use). */
    usingSession: (ctx: WorkspaceContext, sessionId: string) =>
      BrowserTask.find({ ...scope(ctx), archivedAt: null, sessionProfileId: toObjectId(sessionId) })
        .select('_id name')
        .lean<Array<Pick<BrowserTaskDoc, '_id' | 'name'>>>(),
  };
}

export function createSecretRepository(db: Database) {
  const { Secret } = db.models;
  const scope = (ctx: WorkspaceContext) => ({ workspaceId: toObjectId(ctx.workspaceId) });
  return {
    list: (ctx: WorkspaceContext) => Secret.find(scope(ctx)).sort({ name: 1 }).lean<SecretDoc[]>(),

    async create(
      ctx: WorkspaceContext,
      input: {
        id: Types.ObjectId;
        name: string;
        description: string;
        encryptedValue: string;
        preview: string;
        by: string | null;
      },
    ) {
      try {
        const doc = await Secret.create({
          _id: input.id,
          workspaceId: toObjectId(ctx.workspaceId),
          name: input.name,
          description: input.description,
          encryptedValue: input.encryptedValue,
          preview: input.preview,
          createdBy: input.by ? toObjectId(input.by) : null,
        });
        const { encryptedValue: _omit, ...rest } = doc.toObject();
        return rest as Omit<SecretDoc, 'encryptedValue'>;
      } catch (err) {
        if (isDuplicateKey(err)) throw new DuplicateNameError('secret');
        throw err;
      }
    },

    update: (
      ctx: WorkspaceContext,
      id: string,
      patch: Partial<Pick<SecretDoc, 'description' | 'encryptedValue' | 'preview'>>,
    ) =>
      Secret.findOneAndUpdate(
        { ...scope(ctx), _id: toObjectId(id) },
        { $set: patch },
        { returnDocument: 'after' },
      ).lean<SecretDoc>(),

    delete: async (ctx: WorkspaceContext, id: string) =>
      (await Secret.deleteOne({ ...scope(ctx), _id: toObjectId(id) })).deletedCount === 1,

    /** Encrypted values of the named secrets, for the worker only. */
    withValues: (ctx: WorkspaceContext, names: string[]) =>
      Secret.find({ ...scope(ctx), name: db.mongoose.trusted({ $in: names }) })
        .select('+encryptedValue')
        .lean<SecretDoc[]>(),
  };
}

export function createBrowserSessionRepository(db: Database) {
  const { BrowserSession } = db.models;
  const scope = (ctx: WorkspaceContext) => ({ workspaceId: toObjectId(ctx.workspaceId) });
  return {
    list: (ctx: WorkspaceContext) =>
      BrowserSession.find(scope(ctx)).sort({ nameKey: 1 }).lean<BrowserSessionDoc[]>(),

    get: (ctx: WorkspaceContext, id: string) =>
      BrowserSession.findOne({ ...scope(ctx), _id: toObjectId(id) }).lean<BrowserSessionDoc>(),

    /** Includes the encrypted state; only for the worker that is about to use it. */
    getWithState: (ctx: WorkspaceContext, id: string) =>
      BrowserSession.findOne({ ...scope(ctx), _id: toObjectId(id) })
        .select('+encryptedState')
        .lean<BrowserSessionDoc>(),

    async create(
      ctx: WorkspaceContext,
      input: Omit<BrowserSessionDoc, '_id' | 'workspaceId' | 'nameKey' | 'createdAt' | 'updatedAt'> & {
        id: Types.ObjectId;
      },
    ) {
      try {
        const { id, ...rest } = input;
        const doc = await BrowserSession.create({
          _id: id,
          workspaceId: toObjectId(ctx.workspaceId),
          ...rest,
          nameKey: rest.name.trim().toLowerCase(),
        });
        const { encryptedState: _omit, ...out } = doc.toObject();
        return out as Omit<BrowserSessionDoc, 'encryptedState'>;
      } catch (err) {
        if (isDuplicateKey(err)) throw new DuplicateNameError('session profile');
        throw err;
      }
    },

    delete: async (ctx: WorkspaceContext, id: string) =>
      (await BrowserSession.deleteOne({ ...scope(ctx), _id: toObjectId(id) })).deletedCount === 1,
  };
}

/** What a browser step records (P9-10). */
export type BrowserStepRecord = Pick<
  RunStepDoc,
  'runId' | 'attempt' | 'type' | 'label' | 'detail' | 'error' | 'selector' | 'screenshotId' | 'expiresAt'
> & { index: number; status: 'succeeded' | 'failed' | 'skipped'; startedAt: Date; durationMs: number };

export function createArtifactRepository(db: Database) {
  const { Artifact, RunStep } = db.models;
  const scope = (ctx: WorkspaceContext) => ({ workspaceId: toObjectId(ctx.workspaceId) });
  return {
    async create(ctx: WorkspaceContext, input: Omit<ArtifactDoc, 'workspaceId' | 'createdAt'>) {
      const doc = await Artifact.create({ ...input, workspaceId: toObjectId(ctx.workspaceId) });
      return doc.toObject() as ArtifactDoc;
    },
    get: (ctx: WorkspaceContext, id: string) =>
      Artifact.findOne({ ...scope(ctx), _id: toObjectId(id) }).lean<ArtifactDoc>(),
    forRun: (ctx: WorkspaceContext, runId: Types.ObjectId) =>
      Artifact.find({ ...scope(ctx), runId })
        .sort({ createdAt: 1 })
        .lean<ArtifactDoc[]>(),
    /** Retention (P9-06): expired artifacts across workspaces; the caller deletes the files first. */
    expired: (before: Date, limit: number) =>
      Artifact.find({ expiresAt: db.mongoose.trusted({ $lte: before }) })
        .setOptions({ crossWorkspace: true })
        .limit(limit)
        .lean<ArtifactDoc[]>(),
    deleteById: (id: Types.ObjectId) => Artifact.deleteOne({ _id: id }).setOptions({ crossWorkspace: true }),

    recordStep: (ctx: WorkspaceContext, step: BrowserStepRecord) =>
      RunStep.updateOne(
        { ...scope(ctx), kind: 'browser', runId: step.runId, attempt: step.attempt, index: step.index },
        { $set: { ...step, kind: 'browser', workspaceId: toObjectId(ctx.workspaceId) } },
        { upsert: true },
      ),
    /** Browser steps of a run (workflow node steps live in the same collection, kind "workflow"). */
    steps: (ctx: WorkspaceContext, runId: Types.ObjectId) =>
      RunStep.find({ ...scope(ctx), kind: 'browser', runId })
        .sort({ attempt: 1, index: 1 })
        .lean<RunStepDoc[]>(),
  };
}

export type BrowserTaskRepository = ReturnType<typeof createBrowserTaskRepository>;
export type SecretRepository = ReturnType<typeof createSecretRepository>;
export type BrowserSessionRepository = ReturnType<typeof createBrowserSessionRepository>;
export type ArtifactRepository = ReturnType<typeof createArtifactRepository>;

/** Associated data binding an encrypted session profile to its workspace and ID (P9-07). */
export const browserSessionAad = (workspaceId: string | Types.ObjectId, id: string | Types.ObjectId) =>
  `browserSessions:${String(workspaceId)}:${String(id)}`;

/** Associated data binding an encrypted secret to its workspace and name (P9-08). */
export const secretAad = (workspaceId: string | Types.ObjectId, name: string) =>
  `secrets:${String(workspaceId)}:${name}`;
