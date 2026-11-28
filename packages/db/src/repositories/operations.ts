import type { Types } from 'mongoose';
import type { Database } from '../connection';
import type { AuditEventDoc, CounterDoc } from '../models';
import { type WorkspaceContext, toObjectId } from './ids';

export interface AuditEventInput {
  actorUserId: string | Types.ObjectId | null;
  action: string;
  outcome: 'success' | 'failure';
  targetType?: string | null;
  targetId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  metadata?: Record<string, unknown>;
}

export function createAuditRepository(db: Database) {
  const { AuditEvent } = db.models;
  return {
    async record(ctx: WorkspaceContext, event: AuditEventInput): Promise<void> {
      await AuditEvent.create({
        workspaceId: toObjectId(ctx.workspaceId),
        actorUserId: event.actorUserId ? toObjectId(event.actorUserId) : null,
        action: event.action,
        outcome: event.outcome,
        targetType: event.targetType ?? null,
        targetId: event.targetId ?? null,
        ip: event.ip ?? null,
        userAgent: event.userAgent?.slice(0, 512) ?? null,
        metadata: event.metadata ?? {},
      });
    },
    list: (ctx: WorkspaceContext, filter: { action?: string; limit?: number } = {}) =>
      AuditEvent.find({
        workspaceId: toObjectId(ctx.workspaceId),
        ...(filter.action ? { action: filter.action } : {}),
      })
        .sort({ createdAt: -1 })
        .limit(filter.limit ?? 100)
        .lean<AuditEventDoc[]>(),
  };
}

export function createSettingsRepository(db: Database) {
  const { Setting } = db.models;
  return {
    async get<T>(ctx: WorkspaceContext, key: string, fallback: T): Promise<T> {
      const doc = await Setting.findOne({ workspaceId: toObjectId(ctx.workspaceId), key }).lean();
      return doc ? (doc.value as T) : fallback;
    },
    async set(ctx: WorkspaceContext, key: string, value: unknown, updatedBy: string | null): Promise<void> {
      await Setting.updateOne(
        { workspaceId: toObjectId(ctx.workspaceId), key },
        { $set: { value, updatedBy: updatedBy ? toObjectId(updatedBy) : null } },
        { upsert: true },
      );
    },
  };
}

export interface CounterState {
  count: number;
  resetAt: Date;
  lockedUntil: Date | null;
}

/**
 * Fixed-window counters stored in MongoDB so limits hold across all API instances.
 * Each operation is a single atomic update.
 */
export function createCounterRepository(db: Database) {
  const collection = () => db.connection.collection<CounterDoc>('counters');

  return {
    /** Increment the counter for `key`, starting a new window if the current one has ended. */
    async hit(key: string, windowMs: number, now: Date = new Date()): Promise<CounterState> {
      const windowEnd = new Date(now.getTime() + windowMs);
      const inWindow = { $gt: ['$resetAt', now] };
      const doc = await collection().findOneAndUpdate(
        { _id: key },
        [
          {
            $set: {
              count: { $cond: [inWindow, { $add: ['$count', 1] }, 1] },
              resetAt: { $cond: [inWindow, '$resetAt', windowEnd] },
              lockedUntil: { $ifNull: ['$lockedUntil', null] },
            },
          },
          { $set: { expiresAt: { $max: ['$resetAt', { $ifNull: ['$lockedUntil', '$resetAt'] }] } } },
        ],
        { upsert: true, returnDocument: 'after' },
      );
      if (!doc) throw new Error('counter update returned no document');
      return { count: doc.count, resetAt: doc.resetAt, lockedUntil: doc.lockedUntil };
    },

    async decrement(key: string): Promise<void> {
      await collection().updateOne({ _id: key, count: { $gt: 0 } }, { $inc: { count: -1 } });
    },

    async get(key: string): Promise<CounterState | null> {
      const doc = await collection().findOne({ _id: key });
      return doc ? { count: doc.count, resetAt: doc.resetAt, lockedUntil: doc.lockedUntil } : null;
    },

    async lock(key: string, until: Date): Promise<void> {
      await collection().updateOne({ _id: key }, [
        { $set: { lockedUntil: until, expiresAt: { $max: ['$expiresAt', until] } } },
      ]);
    },

    async reset(key: string): Promise<void> {
      await collection().deleteOne({ _id: key });
    },
  };
}

export type CounterRepository = ReturnType<typeof createCounterRepository>;
