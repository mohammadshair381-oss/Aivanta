// Workflow repositories (Phase 10): workflows with immutable versions (compare-and-set saves, as
// for prompts and browser tasks), and the per-node steps of workflow runs, written only while the
// writer still holds the run's lease (P10-05).
import type { ClientSession, Types } from 'mongoose';
import type { Database } from '../connection';
import type { RunStepDoc, WorkflowDoc, WorkflowSnapshotDoc, WorkflowVersionDoc } from '../models';
import { ArchivedError, type Author, DuplicateNameError, VersionConflictError } from './browser';
import { type WorkspaceContext, toObjectId } from './ids';

const isDuplicateKey = (err: unknown) => (err as { code?: number }).code === 11000;
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What a workflow node step records (see RunStepDoc). */
export type WorkflowStepRecord = Pick<
  RunStepDoc,
  | 'key'
  | 'nodeId'
  | 'type'
  | 'label'
  | 'status'
  | 'exit'
  | 'attempt'
  | 'startedAt'
  | 'finishedAt'
  | 'resumeAt'
  | 'input'
  | 'output'
  | 'error'
  | 'usage'
>;

export function createWorkflowRepository(db: Database) {
  const { Workflow, WorkflowVersion, RunStep, Run } = db.models;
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
    workflowId: Types.ObjectId,
    version: number,
    snapshot: WorkflowSnapshotDoc,
    note: string,
    author: Author,
  ) =>
    WorkflowVersion.create(
      [
        {
          workspaceId: toObjectId(ctx.workspaceId),
          workflowId,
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
      return Workflow.find(query).sort({ updatedAt: -1 }).limit(200).lean<WorkflowDoc[]>();
    },

    get: (ctx: WorkspaceContext, id: string) =>
      Workflow.findOne({ ...scope(ctx), _id: toObjectId(id) }).lean<WorkflowDoc>(),

    getMany: (ctx: WorkspaceContext, ids: string[]) =>
      Workflow.find({ ...scope(ctx), _id: trusted({ $in: ids.map((id) => toObjectId(id)) }) }).lean<
        WorkflowDoc[]
      >(),

    async create(
      ctx: WorkspaceContext,
      id: Types.ObjectId,
      snapshot: WorkflowSnapshotDoc,
      note: string,
      author: Author,
    ) {
      try {
        return await inTransaction(async (session) => {
          const authorId = author.id ? toObjectId(author.id) : null;
          const [doc] = await Workflow.create(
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
          if (!doc) throw new Error('workflow insert failed');
          await writeVersion(ctx, session, id, 1, snapshot, note, author);
          return doc.toObject() as WorkflowDoc;
        });
      } catch (err) {
        if (isDuplicateKey(err)) throw new DuplicateNameError('workflow');
        throw err;
      }
    },

    /** New immutable version with a compare-and-set on `latestVersion`. */
    async saveVersion(
      ctx: WorkspaceContext,
      id: string,
      input: { baseVersion: number; snapshot: WorkflowSnapshotDoc; note: string; author: Author },
    ): Promise<WorkflowDoc> {
      const workflowId = toObjectId(id);
      try {
        return await inTransaction(async (session) => {
          const next = input.baseVersion + 1;
          const updated = await Workflow.findOneAndUpdate(
            { ...scope(ctx), _id: workflowId, latestVersion: input.baseVersion, archivedAt: null },
            {
              $set: {
                ...input.snapshot,
                nameKey: input.snapshot.name.trim().toLowerCase(),
                latestVersion: next,
                updatedBy: input.author.id ? toObjectId(input.author.id) : null,
              },
            },
            { returnDocument: 'after', runValidators: true, session },
          ).lean<WorkflowDoc>();
          if (!updated) {
            const current = await Workflow.findOne({ ...scope(ctx), _id: workflowId }, null, {
              session,
            }).lean<WorkflowDoc>();
            if (!current) throw new Error('not found');
            if (current.archivedAt) throw new ArchivedError();
            throw new VersionConflictError(current.latestVersion);
          }
          await writeVersion(ctx, session, workflowId, next, input.snapshot, input.note, input.author);
          return updated;
        });
      } catch (err) {
        if (isDuplicateKey(err)) {
          if (String((err as Error).message).includes('nameKey')) throw new DuplicateNameError('workflow');
          const current = await Workflow.findOne({ ...scope(ctx), _id: workflowId }).lean<WorkflowDoc>();
          throw new VersionConflictError(current?.latestVersion ?? input.baseVersion + 1);
        }
        throw err;
      }
    },

    listVersions: (ctx: WorkspaceContext, workflowId: string) =>
      WorkflowVersion.find({ ...scope(ctx), workflowId: toObjectId(workflowId) })
        .select('-snapshot')
        .sort({ version: -1 })
        .lean<Array<Omit<WorkflowVersionDoc, 'snapshot'>>>(),

    getVersion: (ctx: WorkspaceContext, workflowId: string, version: number) =>
      WorkflowVersion.findOne({
        ...scope(ctx),
        workflowId: toObjectId(workflowId),
        version,
      }).lean<WorkflowVersionDoc>(),

    setArchived: (ctx: WorkspaceContext, id: string, archived: boolean, by: string | null) =>
      Workflow.findOneAndUpdate(
        { ...scope(ctx), _id: toObjectId(id) },
        { $set: { archivedAt: archived ? new Date() : null, updatedBy: by ? toObjectId(by) : null } },
        { returnDocument: 'after' },
      ).lean<WorkflowDoc>(),

    setLastRunStatus: (ctx: WorkspaceContext, id: Types.ObjectId, status: string) =>
      Workflow.updateOne(
        { ...scope(ctx), _id: id },
        { $set: { lastRunStatus: status } },
        { timestamps: false },
      ),

    // ── Run steps of workflow runs (P10-05, P10-09) ──

    steps: (ctx: WorkspaceContext, runId: Types.ObjectId | string) =>
      RunStep.find({ ...scope(ctx), kind: 'workflow', runId: toObjectId(runId) })
        .sort({ startedAt: 1, key: 1 })
        .lean<RunStepDoc[]>(),

    /**
     * Upsert one node step. Refused (false) unless `leaseToken` still holds the run: a worker
     * that lost the run (its lease expired and another worker took over) cannot overwrite steps.
     */
    async saveStep(
      ctx: WorkspaceContext,
      runId: string,
      leaseToken: string,
      step: WorkflowStepRecord,
      retentionDays: number,
      at: Date,
    ): Promise<boolean> {
      const held = await Run.exists({ ...scope(ctx), _id: toObjectId(runId), status: 'running', leaseToken });
      if (!held) return false;
      const durationMs =
        step.startedAt && step.finishedAt ? step.finishedAt.getTime() - step.startedAt.getTime() : 0;
      await RunStep.updateOne(
        { ...scope(ctx), kind: 'workflow', runId: toObjectId(runId), key: step.key },
        {
          $set: {
            ...step,
            durationMs,
            expiresAt: new Date(at.getTime() + retentionDays * 86_400_000),
          },
          $setOnInsert: { workspaceId: toObjectId(ctx.workspaceId), kind: 'workflow', index: null },
        },
        { upsert: true, runValidators: true },
      );
      return true;
    },

    /** Running time used by earlier segments of a parked workflow run (P10-06, P10-07). */
    async activeMs(ctx: WorkspaceContext, runId: string): Promise<number> {
      const run = await Run.findOne({ ...scope(ctx), _id: toObjectId(runId) })
        .select('workflowActiveMs')
        .lean<{ workflowActiveMs?: number }>();
      return run?.workflowActiveMs ?? 0;
    },

    addActiveMs: (ctx: WorkspaceContext, runId: string, ms: number) =>
      Run.updateOne(
        { ...scope(ctx), _id: toObjectId(runId) },
        { $inc: { workflowActiveMs: Math.max(0, Math.round(ms)) } },
        { timestamps: false },
      ),
  };
}

export type WorkflowRepository = ReturnType<typeof createWorkflowRepository>;
