import type { Types } from 'mongoose';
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
>;

export interface RunListFilter {
  status?: RunDoc['status'];
  triggerId?: string;
  page: number;
  pageSize: number;
}

export function createRunRepository(db: Database) {
  const { Run } = db.models;
  const scope = (ctx: WorkspaceContext) => ({ workspaceId: toObjectId(ctx.workspaceId) });

  return {
    /**
     * Insert a queued run. A second insert with the same idempotency key returns the existing run
     * instead (deduplicated run creation, CLAUDE.md §2.6).
     */
    async createQueued(ctx: WorkspaceContext, run: NewRun): Promise<{ run: RunDoc; duplicate: boolean }> {
      try {
        const [doc] = await Run.create([
          { ...run, workspaceId: toObjectId(ctx.workspaceId), status: 'queued', attempt: 0 },
        ]);
        if (!doc) throw new Error('run insert failed');
        return { run: doc.toObject(), duplicate: false };
      } catch (err) {
        if (!isDuplicateKey(err)) throw err;
        const existing = await Run.findOne({
          ...scope(ctx),
          idempotencyKey: run.idempotencyKey,
        }).lean<RunDoc>();
        if (!existing) throw err;
        return { run: existing, duplicate: true };
      }
    },

    async list(ctx: WorkspaceContext, filter: RunListFilter): Promise<{ items: RunDoc[]; total: number }> {
      const query: Record<string, unknown> = { ...scope(ctx) };
      if (filter.status) query.status = filter.status;
      if (filter.triggerId) query.triggerId = toObjectId(filter.triggerId);
      const [items, total] = await Promise.all([
        Run.find(query)
          .sort({ createdAt: -1, _id: -1 })
          .skip((filter.page - 1) * filter.pageSize)
          .limit(filter.pageSize)
          .lean<RunDoc[]>(),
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
