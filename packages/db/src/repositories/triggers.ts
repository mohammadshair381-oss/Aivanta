import type { Types } from 'mongoose';
import type { Database } from '../connection';
import type { TriggerDoc } from '../models';
import { type WorkspaceContext, toObjectId } from './ids';
import { createLastRunSync } from './last-run';

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export type TriggerWrite = Omit<
  TriggerDoc,
  | '_id'
  | 'workspaceId'
  | 'createdAt'
  | 'updatedAt'
  | 'deletedAt'
  | 'lastFiredAt'
  | 'lastRunStatus'
  | 'lastRunId'
  | 'lastRunVersion'
  | 'firedCount'
  | 'misfireCount'
  | 'lastMisfireAt'
  | 'scheduleCompletedAt'
  | 'lastScheduleError'
  | 'schedulerFence'
  | 'createdBy'
>;

export interface TriggerListFilter {
  search?: string;
  type?: TriggerDoc['type'];
  enabled?: boolean;
  page: number;
  pageSize: number;
}

/** Associated data binding an encrypted webhook token or signing secret to its trigger (P6-06). */
export const triggerWebhookAad = (
  workspaceId: string | Types.ObjectId,
  id: string | Types.ObjectId,
  part: 'token' | 'secret',
) => `triggers:${String(workspaceId)}:${String(id)}:${part}`;

export function createTriggerRepository(db: Database) {
  const { Trigger } = db.models;
  const scope = (ctx: WorkspaceContext) => ({ workspaceId: toObjectId(ctx.workspaceId), deletedAt: null });
  const trusted = <T>(value: T) => db.mongoose.trusted(value) as T;

  return {
    async list(
      ctx: WorkspaceContext,
      filter: TriggerListFilter,
    ): Promise<{ items: TriggerDoc[]; total: number }> {
      const query: Record<string, unknown> = { ...scope(ctx) };
      if (filter.type) query.type = filter.type;
      if (filter.enabled !== undefined) query.enabled = filter.enabled;
      if (filter.search) {
        const pattern = new RegExp(escapeRegex(filter.search), 'i');
        query.$or = trusted([{ name: pattern }, { description: pattern }, { tags: pattern }]);
      }
      const [items, total] = await Promise.all([
        Trigger.find(query)
          .sort({ updatedAt: -1, _id: -1 })
          .skip((filter.page - 1) * filter.pageSize)
          .limit(filter.pageSize)
          .lean<TriggerDoc[]>(),
        Trigger.countDocuments(query),
      ]);
      return { items, total };
    },

    /** Names and types of the given triggers (all when `ids` is omitted), for run summaries. */
    names: (ctx: WorkspaceContext, ids?: Array<Types.ObjectId | string>) =>
      Trigger.find({
        ...scope(ctx),
        ...(ids ? { _id: db.mongoose.trusted({ $in: ids.map((id) => toObjectId(id)) }) } : {}),
      })
        .select({ name: 1, type: 1 })
        .lean<Array<Pick<TriggerDoc, '_id' | 'name' | 'type'>>>(),

    /** All live triggers (small per workspace): used to build the chain graph and name lookups. */
    all: (ctx: WorkspaceContext) => Trigger.find(scope(ctx)).lean<TriggerDoc[]>(),

    get: (ctx: WorkspaceContext, id: string) =>
      Trigger.findOne({ ...scope(ctx), _id: toObjectId(id) }).lean<TriggerDoc>(),

    /** The trigger an inbound webhook token belongs to. A deliberate cross-workspace lookup. */
    findByWebhookTokenHash: (tokenHash: string) =>
      Trigger.findOne({ 'webhook.tokenHash': tokenHash, deletedAt: null })
        .setOptions({ crossWorkspace: true })
        .lean<TriggerDoc>(),

    async create(
      ctx: WorkspaceContext,
      id: Types.ObjectId,
      input: TriggerWrite,
      by: string | null,
    ): Promise<TriggerDoc> {
      const [doc] = await Trigger.create([
        {
          _id: id,
          workspaceId: toObjectId(ctx.workspaceId),
          ...input,
          createdBy: by ? toObjectId(by) : null,
          updatedBy: by ? toObjectId(by) : null,
        },
      ]);
      if (!doc) throw new Error('trigger insert failed');
      return doc.toObject();
    },

    update: (ctx: WorkspaceContext, id: string, patch: Partial<TriggerWrite>, by: string | null) =>
      Trigger.findOneAndUpdate(
        { ...scope(ctx), _id: toObjectId(id) },
        { $set: { ...patch, updatedBy: by ? toObjectId(by) : null } },
        { returnDocument: 'after', runValidators: true },
      ).lean<TriggerDoc>(),

    /** Soft delete: runs keep pointing at it, the webhook URL stops working. */
    softDelete: async (ctx: WorkspaceContext, id: string, by: string | null) =>
      (
        await Trigger.updateOne(
          { ...scope(ctx), _id: toObjectId(id) },
          {
            $set: {
              deletedAt: new Date(),
              enabled: false,
              // The scheduler's compare-and-set on nextDueAt fails from here on (P7-09).
              nextFireAt: null,
              nextDueAt: null,
              updatedBy: by ? toObjectId(by) : null,
            },
          },
        )
      ).modifiedCount === 1,

    /** Triggers that listen to, or chain into, the given trigger. */
    dependents: (ctx: WorkspaceContext, id: string) =>
      Trigger.find({
        ...scope(ctx),
        $or: trusted([{ 'event.sourceTriggerId': toObjectId(id) }, { 'outputActions.triggerId': id }]),
      })
        .select('_id name')
        .lean<Array<Pick<TriggerDoc, '_id' | 'name'>>>(),

    /** Point the trigger's last-run fields at `run`, unless a newer run or status is already there. */
    syncLastRun: createLastRunSync(db),

    /** Marks a trigger as owned by an automation (ADR-042). */
    setManaged: async (ctx: WorkspaceContext, id: string | Types.ObjectId, managed: boolean) =>
      (await Trigger.updateOne({ ...scope(ctx), _id: toObjectId(id) }, { $set: { managed } }))
        .modifiedCount === 1,

    /**
     * Managed triggers (all workspaces) that no live automation points at: left over by a crash
     * between steps of an automation change (ADR-042 reconciler).
     */
    managedWithoutOwner: (limit: number) =>
      Trigger.aggregate<Pick<TriggerDoc, '_id' | 'workspaceId' | 'name' | 'enabled'>>([
        { $match: { managed: true, deletedAt: null } },
        {
          $lookup: {
            from: 'automations',
            let: { ws: '$workspaceId', id: '$_id' },
            pipeline: [
              {
                $match: {
                  $expr: { $and: [{ $eq: ['$workspaceId', '$$ws'] }, { $eq: ['$triggerId', '$$id'] }] },
                  archivedAt: null,
                },
              },
              { $limit: 1 },
              { $project: { _id: 1 } },
            ],
            as: 'owner',
          },
        },
        { $match: { owner: { $size: 0 } } },
        { $project: { _id: 1, workspaceId: 1, name: 1, enabled: 1 } },
        { $limit: limit },
      ]).option({ crossWorkspace: true } as Record<string, unknown>),

    /** Triggers (all workspaces) whose last run is shown as queued, running or waiting to retry. */
    withUnfinishedLastRun: (limit: number) =>
      Trigger.find({
        lastRunStatus: trusted({ $in: ['queued', 'running', 'retry_scheduled'] }),
        lastRunId: trusted({ $ne: null }),
      })
        .setOptions({ crossWorkspace: true })
        .select('_id workspaceId lastRunId lastRunStatus')
        .limit(limit)
        .lean<Array<Pick<TriggerDoc, '_id' | 'workspaceId' | 'lastRunId' | 'lastRunStatus'>>>(),
  };
}

export type TriggerRepository = ReturnType<typeof createTriggerRepository>;
