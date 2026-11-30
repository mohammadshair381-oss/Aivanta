// Monitoring and access repositories (Phase 11): API tokens, alert rules, notification channels,
// notifications, and audit log queries.
import type { Types } from 'mongoose';
import type { Database } from '../connection';
import type {
  AlertRuleDoc,
  ApiTokenDoc,
  AuditEventDoc,
  NotificationChannelDoc,
  NotificationDoc,
} from '../models';
import { type WorkspaceContext, toObjectId } from './ids';

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function createApiTokenRepository(db: Database) {
  const { ApiToken } = db.models;
  const scope = (ctx: WorkspaceContext) => ({ workspaceId: toObjectId(ctx.workspaceId) });
  return {
    async create(
      ctx: WorkspaceContext,
      input: Pick<ApiTokenDoc, 'name' | 'prefix' | 'tokenHash' | 'scopes' | 'expiresAt'> & { userId: string },
    ) {
      const doc = await ApiToken.create({
        ...input,
        userId: toObjectId(input.userId),
        workspaceId: toObjectId(ctx.workspaceId),
      });
      const { tokenHash: _hash, ...rest } = doc.toObject();
      return rest as Omit<ApiTokenDoc, 'tokenHash'>;
    },
    listForUser: (ctx: WorkspaceContext, userId: string) =>
      ApiToken.find({ ...scope(ctx), userId: toObjectId(userId) })
        .sort({ createdAt: -1 })
        .lean<ApiTokenDoc[]>(),
    /** Authentication: the token names its workspace only through its hash. */
    findByHash: (tokenHash: string) =>
      ApiToken.findOne({ tokenHash }).setOptions({ crossWorkspace: true }).lean<ApiTokenDoc>(),
    revoke: async (ctx: WorkspaceContext, userId: string, id: string, at: Date) =>
      (
        await ApiToken.updateOne(
          { ...scope(ctx), _id: toObjectId(id), userId: toObjectId(userId), revokedAt: null },
          { $set: { revokedAt: at } },
        )
      ).modifiedCount === 1,
    /** Records use at most once a minute (no write per request). */
    touch: (id: Types.ObjectId, at: Date) =>
      ApiToken.updateOne(
        { _id: id, lastUsedAt: db.mongoose.trusted({ $not: { $gt: new Date(at.getTime() - 60_000) } }) },
        { $set: { lastUsedAt: at } },
        { timestamps: false },
      ).setOptions({ crossWorkspace: true }),
  };
}

export type AlertRuleInput = Pick<AlertRuleDoc, 'name' | 'type' | 'params' | 'enabled'> & {
  channelIds: string[];
};
export type ChannelInput = Pick<NotificationChannelDoc, 'name' | 'type' | 'config' | 'enabled'>;

export function createAlertRepository(db: Database) {
  const { AlertRule, NotificationChannel, Notification } = db.models;
  const scope = (ctx: WorkspaceContext) => ({ workspaceId: toObjectId(ctx.workspaceId) });
  return {
    // ── Rules ──
    rules: (ctx: WorkspaceContext) => AlertRule.find(scope(ctx)).sort({ name: 1 }).lean<AlertRuleDoc[]>(),
    rule: (ctx: WorkspaceContext, id: string) =>
      AlertRule.findOne({ ...scope(ctx), _id: toObjectId(id) }).lean<AlertRuleDoc>(),
    async createRule(ctx: WorkspaceContext, input: AlertRuleInput) {
      const doc = await AlertRule.create({
        ...input,
        channelIds: input.channelIds.map((id) => toObjectId(id)),
        workspaceId: toObjectId(ctx.workspaceId),
      });
      return doc.toObject() as AlertRuleDoc;
    },
    updateRule: (ctx: WorkspaceContext, id: string, input: AlertRuleInput) =>
      AlertRule.findOneAndUpdate(
        { ...scope(ctx), _id: toObjectId(id) },
        { $set: { ...input, channelIds: input.channelIds.map((c) => toObjectId(c)) } },
        { returnDocument: 'after', runValidators: true },
      ).lean<AlertRuleDoc>(),
    deleteRule: async (ctx: WorkspaceContext, id: string) =>
      (await AlertRule.deleteOne({ ...scope(ctx), _id: toObjectId(id) })).deletedCount === 1,
    /** Every enabled rule (the evaluator serves all workspaces). */
    enabledRules: () =>
      AlertRule.find({ enabled: true }).setOptions({ crossWorkspace: true }).lean<AlertRuleDoc[]>(),
    /**
     * Record an evaluation. The state change is a compare-and-set on the previous state, so two
     * evaluators can never both announce the same alert.
     */
    async recordEvaluation(
      rule: Pick<AlertRuleDoc, '_id' | 'workspaceId' | 'state'>,
      next: { state: 'ok' | 'firing'; value: string },
      at: Date,
    ): Promise<boolean> {
      const changed = next.state !== rule.state;
      const result = await AlertRule.updateOne(
        { _id: rule._id, workspaceId: rule.workspaceId, state: rule.state },
        {
          $set: {
            lastValue: next.value.slice(0, 300),
            lastEvaluatedAt: at,
            ...(changed
              ? { state: next.state, ...(next.state === 'firing' ? { firedAt: at } : { resolvedAt: at }) }
              : {}),
          },
        },
        { timestamps: false },
      );
      return changed && result.modifiedCount === 1;
    },

    // ── Channels ──
    channels: (ctx: WorkspaceContext) =>
      NotificationChannel.find(scope(ctx)).sort({ name: 1 }).lean<NotificationChannelDoc[]>(),
    channel: (ctx: WorkspaceContext, id: string) =>
      NotificationChannel.findOne({ ...scope(ctx), _id: toObjectId(id) }).lean<NotificationChannelDoc>(),
    channelsByIds: (ctx: WorkspaceContext, ids: Types.ObjectId[]) =>
      NotificationChannel.find({ ...scope(ctx), _id: db.mongoose.trusted({ $in: ids }), enabled: true }).lean<
        NotificationChannelDoc[]
      >(),
    async createChannel(ctx: WorkspaceContext, input: ChannelInput) {
      const doc = await NotificationChannel.create({ ...input, workspaceId: toObjectId(ctx.workspaceId) });
      return doc.toObject() as NotificationChannelDoc;
    },
    updateChannel: (ctx: WorkspaceContext, id: string, input: ChannelInput) =>
      NotificationChannel.findOneAndUpdate(
        { ...scope(ctx), _id: toObjectId(id) },
        { $set: input },
        { returnDocument: 'after', runValidators: true },
      ).lean<NotificationChannelDoc>(),
    async deleteChannel(ctx: WorkspaceContext, id: string) {
      const deleted =
        (await NotificationChannel.deleteOne({ ...scope(ctx), _id: toObjectId(id) })).deletedCount === 1;
      if (deleted) {
        await AlertRule.updateMany(scope(ctx), { $pull: { channelIds: toObjectId(id) } });
      }
      return deleted;
    },
    setChannelTest: (
      ctx: WorkspaceContext,
      id: Types.ObjectId,
      test: NonNullable<NotificationChannelDoc['lastTest']>,
    ) => NotificationChannel.updateOne({ ...scope(ctx), _id: id }, { $set: { lastTest: test } }),

    // ── Notifications ──
    async createNotification(
      ctx: WorkspaceContext,
      input: Pick<NotificationDoc, 'channelType' | 'kind' | 'title' | 'message'> & {
        ruleId: Types.ObjectId | null;
        channelId: Types.ObjectId | null;
      },
      at: Date,
      retentionDays = 90,
    ) {
      const doc = await Notification.create({
        ...input,
        workspaceId: toObjectId(ctx.workspaceId),
        delivery: { status: input.channelType === 'in_app' ? 'sent' : 'pending', attempts: 0, error: null },
        expiresAt: new Date(at.getTime() + retentionDays * 86_400_000),
      });
      return doc.toObject() as NotificationDoc;
    },
    notification: (ctx: WorkspaceContext, id: string) =>
      Notification.findOne({ ...scope(ctx), _id: toObjectId(id) }).lean<NotificationDoc>(),
    recordDelivery: (
      ctx: WorkspaceContext,
      id: Types.ObjectId,
      status: 'sent' | 'failed' | 'pending',
      error: string | null,
    ) =>
      Notification.updateOne(
        { ...scope(ctx), _id: id },
        { $set: { 'delivery.status': status, 'delivery.error': error }, $inc: { 'delivery.attempts': 1 } },
      ),
    /** The in-app notification center: newest first. */
    inbox: (ctx: WorkspaceContext, limit = 50) =>
      Notification.find({ ...scope(ctx), channelType: 'in_app' })
        .sort({ createdAt: -1 })
        .limit(limit)
        .lean<NotificationDoc[]>(),
    unreadCount: (ctx: WorkspaceContext) =>
      Notification.countDocuments({ ...scope(ctx), channelType: 'in_app', readAt: null }),
    markRead: (ctx: WorkspaceContext, ids: string[] | 'all', at: Date) =>
      Notification.updateMany(
        {
          ...scope(ctx),
          channelType: 'in_app',
          readAt: null,
          ...(ids === 'all' ? {} : { _id: db.mongoose.trusted({ $in: ids.map((id) => toObjectId(id)) }) }),
        },
        { $set: { readAt: at } },
      ),
  };
}

export interface AuditQuery {
  actorUserId?: string;
  action?: string;
  targetType?: string;
  targetId?: string;
  from?: Date;
  to?: Date;
}

/** P11-05: filtered audit log pages and the full export. */
export function createAuditQueryRepository(db: Database) {
  const { AuditEvent } = db.models;
  const filterOf = (ctx: WorkspaceContext, q: AuditQuery) => {
    const createdAt: Record<string, Date> = {};
    if (q.from) createdAt.$gte = q.from;
    if (q.to) createdAt.$lt = q.to;
    return {
      workspaceId: toObjectId(ctx.workspaceId),
      ...(q.actorUserId ? { actorUserId: toObjectId(q.actorUserId) } : {}),
      // Action filters match a prefix ("secret." finds every secret action).
      ...(q.action ? { action: new RegExp(`^${escapeRegex(q.action)}`) } : {}),
      ...(q.targetType ? { targetType: q.targetType } : {}),
      ...(q.targetId ? { targetId: q.targetId } : {}),
      ...(Object.keys(createdAt).length ? { createdAt: db.mongoose.trusted(createdAt) } : {}),
    };
  };
  return {
    async page(ctx: WorkspaceContext, q: AuditQuery, page: number, pageSize: number) {
      const filter = filterOf(ctx, q);
      const [items, total] = await Promise.all([
        AuditEvent.find(filter)
          .sort({ createdAt: -1 })
          .skip((page - 1) * pageSize)
          .limit(pageSize)
          .lean<AuditEventDoc[]>(),
        AuditEvent.countDocuments(filter),
      ]);
      return { items, total };
    },
    /** Every matching event, oldest first, for CSV export (streamed, capped). */
    stream: (ctx: WorkspaceContext, q: AuditQuery, limit = 100_000) =>
      AuditEvent.find(filterOf(ctx, q)).sort({ createdAt: 1 }).limit(limit).lean<AuditEventDoc[]>().cursor(),
  };
}

export type ApiTokenRepository = ReturnType<typeof createApiTokenRepository>;
export type AlertRepository = ReturnType<typeof createAlertRepository>;
