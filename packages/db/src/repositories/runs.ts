import type { ClientSession, Types } from 'mongoose';
import type { Database } from '../connection';
import type { RunDoc } from '../models';
import { type WorkspaceContext, toObjectId } from './ids';

const isDuplicateKey = (err: unknown) => (err as { code?: number }).code === 11000;

export type NewRun = Omit<
  RunDoc,
  | '_id'
  | 'workspaceId'
  | 'createdAt'
  | 'updatedAt'
  | 'status'
  | 'attempt'
  | 'startedAt'
  | 'finishedAt'
  | 'durationMs'
  | 'inputTokens'
  | 'outputTokens'
  | 'costMicroUsd'
  | 'error'
  | 'leaseToken'
  | 'workerId'
  | 'nextAttemptAt'
  | 'cancelRequestedAt'
  | 'deadLettered'
  | 'renderedPrompt'
  | 'output'
  | 'provider'
  | 'model'
  | 'history'
  | 'postProcessedAt'
  | 'payloadsPurgedAt'
>;

export interface RunListFilter {
  status?: RunDoc['status'];
  triggerId?: string;
  deadLettered?: boolean;
  targetType?: RunDoc['target']['type'];
  page: number;
  pageSize: number;
}

/** The run fields a run summary (lists, recent runs) shows. */
export const RUN_SUMMARY_FIELDS = [
  'workspaceId',
  'status',
  'triggerId',
  'triggerName',
  'source',
  'target',
  'chainDepth',
  'attempt',
  'maxAttempts',
  'createdAt',
  'startedAt',
  'finishedAt',
  'durationMs',
  'inputTokens',
  'outputTokens',
  'costMicroUsd',
  'error',
  'deadLettered',
  'cancelRequestedAt',
  'nextAttemptAt',
] as const;
export type RunSummaryDoc = Pick<RunDoc, '_id' | (typeof RUN_SUMMARY_FIELDS)[number]>;

export function createRunRepository(db: Database) {
  const { Run } = db.models;
  const scope = (ctx: WorkspaceContext) => ({ workspaceId: toObjectId(ctx.workspaceId) });

  return {
    /**
     * Insert a queued run. A second insert with the same idempotency key returns the existing run
     * instead (deduplicated run creation, CLAUDE.md §2.6).
     */
    async createQueued(
      ctx: WorkspaceContext,
      run: NewRun,
      session?: ClientSession,
    ): Promise<{ run: RunDoc; duplicate: boolean }> {
      try {
        const [doc] = await Run.create(
          [
            {
              ...run,
              workspaceId: toObjectId(ctx.workspaceId),
              status: 'queued',
              attempt: 0,
              history: [{ status: 'queued', at: new Date(), attempt: 0, note: null }],
            },
          ],
          session ? { session } : {},
        );
        if (!doc) throw new Error('run insert failed');
        return { run: doc.toObject(), duplicate: false };
      } catch (err) {
        // Inside a transaction the error aborts it; the caller retries from scratch.
        if (session || !isDuplicateKey(err)) throw err;
        const existing = await Run.findOne({
          ...scope(ctx),
          ...(run.scheduledFor && run.triggerId
            ? { triggerId: run.triggerId, scheduledFor: run.scheduledFor }
            : { idempotencyKey: run.idempotencyKey }),
        }).lean<RunDoc>();
        if (!existing) throw err;
        return { run: existing, duplicate: true };
      }
    },

    /** Which of these schedule slots already have a run (served by the unique slot index). */
    async existingSlots(
      ctx: WorkspaceContext,
      triggerId: Types.ObjectId,
      slots: Date[],
    ): Promise<Set<number>> {
      if (slots.length === 0) return new Set();
      const docs = await Run.find({
        ...scope(ctx),
        triggerId,
        scheduledFor: db.mongoose.trusted({ $in: slots }),
      })
        .select('scheduledFor')
        .lean<Array<Pick<RunDoc, 'scheduledFor'>>>();
      return new Set(docs.map((d) => (d.scheduledFor as Date).getTime()));
    },

    async list(
      ctx: WorkspaceContext,
      filter: RunListFilter,
    ): Promise<{ items: RunSummaryDoc[]; total: number }> {
      const query: Record<string, unknown> = { ...scope(ctx) };
      if (filter.status) query.status = filter.status;
      if (filter.triggerId) query.triggerId = toObjectId(filter.triggerId);
      if (filter.deadLettered !== undefined) query.deadLettered = filter.deadLettered;
      if (filter.targetType) query['target.type'] = filter.targetType;
      const [items, total] = await Promise.all([
        // Lists read only the summary fields: inputs, outputs, prompts and history stay in MongoDB.
        Run.find(query)
          .select(RUN_SUMMARY_FIELDS)
          .sort({ createdAt: -1, _id: -1 })
          .skip((filter.page - 1) * filter.pageSize)
          .limit(filter.pageSize)
          .lean<RunSummaryDoc[]>(),
        Run.countDocuments(query),
      ]);
      return { items, total };
    },

    get: (ctx: WorkspaceContext, id: string) =>
      Run.findOne({ ...scope(ctx), _id: toObjectId(id) }).lean<RunDoc>(),

    recentForTrigger: (ctx: WorkspaceContext, triggerId: Types.ObjectId, limit: number) =>
      Run.find({ ...scope(ctx), triggerId })
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit)
        .lean<RunDoc[]>(),
  };
}

export type RunRepository = ReturnType<typeof createRunRepository>;
