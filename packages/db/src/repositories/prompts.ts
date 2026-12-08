import type { ClientSession, Types } from 'mongoose';
import type { Database } from '../connection';
import type { PlaygroundRunDoc, PromptDoc, PromptSnapshotDoc, PromptVersionDoc } from '../models';
import { type WorkspaceContext, toObjectId } from './ids';

export class DuplicatePromptNameError extends Error {
  constructor() {
    super('A prompt with this name already exists');
    this.name = 'DuplicatePromptNameError';
  }
}

/** Someone saved a newer version since the editor loaded the prompt. */
export class PromptVersionConflictError extends Error {
  constructor(readonly latestVersion: number) {
    super(`This prompt has changed: version ${latestVersion} was saved in the meantime`);
    this.name = 'PromptVersionConflictError';
  }
}

export class PromptArchivedError extends Error {
  constructor() {
    super('Archived prompts are read-only; restore the prompt first');
    this.name = 'PromptArchivedError';
  }
}

export class PromptNotFoundError extends Error {
  constructor() {
    super('Prompt not found');
    this.name = 'PromptNotFoundError';
  }
}

const isDuplicateKey = (err: unknown) => (err as { code?: number }).code === 11000;
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface PromptAuthor {
  id: string | null;
  name: string;
}

export interface PromptListFilter {
  search?: string;
  tag?: string;
  archived: 'false' | 'true' | 'all';
  sort: 'updated' | 'name';
  page: number;
  pageSize: number;
}

export function createPromptRepository(db: Database) {
  const { Prompt, PromptVersion, PlaygroundRun } = db.models;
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

  async function writeVersion(
    ctx: WorkspaceContext,
    session: ClientSession,
    promptId: Types.ObjectId,
    version: number,
    snapshot: PromptSnapshotDoc,
    meta: { note: string; author: PromptAuthor; restoredFrom: number | null },
  ) {
    await PromptVersion.create(
      [
        {
          workspaceId: toObjectId(ctx.workspaceId),
          promptId,
          version,
          snapshot,
          note: meta.note,
          authorId: meta.author.id ? toObjectId(meta.author.id) : null,
          authorName: meta.author.name,
          restoredFrom: meta.restoredFrom,
        },
      ],
      { session },
    );
  }

  return {
    async list(
      ctx: WorkspaceContext,
      filter: PromptListFilter,
    ): Promise<{ items: PromptDoc[]; total: number }> {
      // Prompts owned by a task are part of that task, not of the prompt library (ADR-044).
      const query: Record<string, unknown> = { ...scope(ctx), managedBy: null };
      if (filter.archived === 'false') query.archivedAt = null;
      if (filter.archived === 'true') query.archivedAt = trusted({ $ne: null });
      if (filter.tag) query.tags = filter.tag;
      if (filter.search) {
        const pattern = new RegExp(escapeRegex(filter.search), 'i');
        query.$or = trusted([{ name: pattern }, { description: pattern }, { tags: pattern }]);
      }
      const sort: Record<string, 1 | -1> =
        filter.sort === 'name' ? { nameKey: 1 } : { updatedAt: -1, _id: -1 };
      const [items, total] = await Promise.all([
        Prompt.find(query)
          .sort(sort)
          .skip((filter.page - 1) * filter.pageSize)
          .limit(filter.pageSize)
          .lean<PromptDoc[]>(),
        Prompt.countDocuments(query),
      ]);
      return { items, total };
    },

    tags: async (ctx: WorkspaceContext): Promise<string[]> =>
      ((await Prompt.distinct('tags', { ...scope(ctx), archivedAt: null })) as string[]).sort((a, b) =>
        a.localeCompare(b),
      ),

    get: (ctx: WorkspaceContext, id: string) =>
      Prompt.findOne({ ...scope(ctx), _id: toObjectId(id) }).lean<PromptDoc>(),

    getMany: (ctx: WorkspaceContext, ids: string[]) =>
      Prompt.find({ ...scope(ctx), _id: trusted({ $in: ids.map((id) => toObjectId(id)) }) }).lean<
        PromptDoc[]
      >(),

    /** All non-archived prompts (export of "everything"). */
    listActive: (ctx: WorkspaceContext, limit: number) =>
      Prompt.find({ ...scope(ctx), archivedAt: null, managedBy: null })
        .sort({ nameKey: 1 })
        .limit(limit)
        .lean<PromptDoc[]>(),

    nameExists: async (ctx: WorkspaceContext, name: string) =>
      (await Prompt.exists({ ...scope(ctx), nameKey: name.trim().toLowerCase() })) !== null,

    /** Create a prompt and its version 1 atomically. */
    async create(
      ctx: WorkspaceContext,
      input: {
        id: Types.ObjectId;
        snapshot: PromptSnapshotDoc;
        note: string;
        author: PromptAuthor;
        /** The task that owns the prompt (ADR-044). */
        managedBy?: Types.ObjectId | null;
      },
    ): Promise<PromptDoc> {
      try {
        return await inTransaction(async (session) => {
          const authorId = input.author.id ? toObjectId(input.author.id) : null;
          const [doc] = await Prompt.create(
            [
              {
                _id: input.id,
                workspaceId: toObjectId(ctx.workspaceId),
                ...input.snapshot,
                nameKey: input.snapshot.name.trim().toLowerCase(),
                latestVersion: 1,
                managedBy: input.managedBy ?? null,
                createdBy: authorId,
                updatedBy: authorId,
              },
            ],
            { session },
          );
          if (!doc) throw new Error('prompt insert failed');
          await writeVersion(ctx, session, input.id, 1, input.snapshot, {
            note: input.note,
            author: input.author,
            restoredFrom: null,
          });
          return doc.toObject();
        });
      } catch (err) {
        if (isDuplicateKey(err)) throw new DuplicatePromptNameError();
        throw err;
      }
    },

    /**
     * Save a new version. Compare-and-set on `latestVersion` plus the unique version index make
     * concurrent saves safe: exactly one of two saves from the same base succeeds.
     */
    async saveVersion(
      ctx: WorkspaceContext,
      id: string,
      input: {
        baseVersion: number;
        snapshot: PromptSnapshotDoc;
        note: string;
        author: PromptAuthor;
        restoredFrom?: number;
      },
    ): Promise<PromptDoc> {
      const promptId = toObjectId(id);
      try {
        return await inTransaction(async (session) => {
          const next = input.baseVersion + 1;
          const updated = await Prompt.findOneAndUpdate(
            { ...scope(ctx), _id: promptId, latestVersion: input.baseVersion, archivedAt: null },
            {
              $set: {
                ...input.snapshot,
                nameKey: input.snapshot.name.trim().toLowerCase(),
                latestVersion: next,
                updatedBy: input.author.id ? toObjectId(input.author.id) : null,
              },
            },
            { returnDocument: 'after', runValidators: true, session },
          ).lean<PromptDoc>();
          if (!updated) {
            const current = await Prompt.findOne({ ...scope(ctx), _id: promptId }, null, {
              session,
            }).lean<PromptDoc>();
            if (!current) throw new PromptNotFoundError();
            if (current.archivedAt) throw new PromptArchivedError();
            throw new PromptVersionConflictError(current.latestVersion);
          }
          await writeVersion(ctx, session, promptId, next, input.snapshot, {
            note: input.note,
            author: input.author,
            restoredFrom: input.restoredFrom ?? null,
          });
          return updated;
        });
      } catch (err) {
        if (isDuplicateKey(err)) {
          // A duplicate version means another save won the race; a duplicate name is a naming clash.
          if (String((err as Error).message).includes('nameKey')) throw new DuplicatePromptNameError();
          const current = await Prompt.findOne({ ...scope(ctx), _id: promptId }).lean<PromptDoc>();
          throw new PromptVersionConflictError(current?.latestVersion ?? input.baseVersion + 1);
        }
        throw err;
      }
    },

    listVersions: (ctx: WorkspaceContext, promptId: string) =>
      PromptVersion.find({ ...scope(ctx), promptId: toObjectId(promptId) })
        .select('-snapshot')
        .sort({ version: -1 })
        .lean<Array<Omit<PromptVersionDoc, 'snapshot'>>>(),

    getVersion: (ctx: WorkspaceContext, promptId: string, version: number) =>
      PromptVersion.findOne({
        ...scope(ctx),
        promptId: toObjectId(promptId),
        version,
      }).lean<PromptVersionDoc>(),

    async setArchived(
      ctx: WorkspaceContext,
      id: string,
      archived: boolean,
      by: string | null,
    ): Promise<PromptDoc | null> {
      return Prompt.findOneAndUpdate(
        { ...scope(ctx), _id: toObjectId(id) },
        { $set: { archivedAt: archived ? new Date() : null, updatedBy: by ? toObjectId(by) : null } },
        { returnDocument: 'after' },
      ).lean<PromptDoc>();
    },

    /** Record a playground run and keep only the newest `keep` runs for the prompt (P5-07). */
    async addPlaygroundRun(
      ctx: WorkspaceContext,
      run: Omit<PlaygroundRunDoc, '_id' | 'workspaceId' | 'createdAt'>,
      keep: number,
    ): Promise<PlaygroundRunDoc> {
      const [doc] = await PlaygroundRun.create([{ ...run, workspaceId: toObjectId(ctx.workspaceId) }]);
      if (!doc) throw new Error('playground run insert failed');
      const newest = await PlaygroundRun.find({ ...scope(ctx), promptId: run.promptId })
        .sort({ createdAt: -1, _id: -1 })
        .limit(keep)
        .select('_id')
        .lean<Array<{ _id: Types.ObjectId }>>();
      await PlaygroundRun.deleteMany({
        ...scope(ctx),
        promptId: run.promptId,
        _id: trusted({ $nin: newest.map((r) => r._id) }),
      });
      return doc.toObject();
    },

    listPlaygroundRuns: (ctx: WorkspaceContext, promptId: string, limit: number) =>
      PlaygroundRun.find({ ...scope(ctx), promptId: toObjectId(promptId) })
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit)
        .lean<PlaygroundRunDoc[]>(),
  };
}

export type PromptRepository = ReturnType<typeof createPromptRepository>;
