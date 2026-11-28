// Audit events, workspace settings and abuse-protection counters (Phase 3).
import { Schema, type Types } from 'mongoose';
import { workspaceScoped } from './workspace-scope';

export interface AuditEventDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  /** Null for anonymous actions (e.g. a failed sign-in for an unknown email). */
  actorUserId: Types.ObjectId | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  outcome: 'success' | 'failure';
  ip: string | null;
  userAgent: string | null;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

export const auditEventSchema = new Schema<AuditEventDoc>(
  {
    actorUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    action: { type: String, required: true, match: /^[a-z][a-z0-9_.]{2,80}$/ },
    targetType: { type: String, default: null, maxlength: 40 },
    targetId: { type: String, default: null, maxlength: 64 },
    outcome: { type: String, enum: ['success', 'failure'], required: true },
    ip: { type: String, default: null, maxlength: 64 },
    userAgent: { type: String, default: null, maxlength: 512 },
    metadata: { type: Schema.Types.Mixed, default: {} },
  },
  { collection: 'auditEvents', timestamps: { createdAt: true, updatedAt: false }, minimize: false },
);
auditEventSchema.plugin(workspaceScoped);
auditEventSchema.index({ workspaceId: 1, createdAt: -1 });
auditEventSchema.index({ workspaceId: 1, action: 1, createdAt: -1 });
auditEventSchema.index({ workspaceId: 1, actorUserId: 1, createdAt: -1 });

export interface SettingDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  key: string;
  value: unknown;
  updatedBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

export const settingSchema = new Schema<SettingDoc>(
  {
    key: { type: String, required: true, match: /^[a-zA-Z][a-zA-Z0-9_.]{1,80}$/ },
    value: { type: Schema.Types.Mixed, required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { collection: 'settings', timestamps: true, minimize: false },
);
settingSchema.plugin(workspaceScoped);
settingSchema.index({ workspaceId: 1, key: 1 }, { unique: true });

/**
 * Fixed-window counters shared by every API instance: per-IP rate limits and per-account
 * sign-in throttling. `_id` is the (hashed) key; a TTL index removes expired windows.
 */
export interface CounterDoc {
  _id: string;
  count: number;
  /** End of the current window. */
  resetAt: Date;
  /** Set when a lockout is active. */
  lockedUntil: Date | null;
  /** When the document may be deleted. */
  expiresAt: Date;
}

export const counterSchema = new Schema<CounterDoc>(
  {
    _id: { type: String, required: true },
    count: { type: Number, required: true, min: 0 },
    resetAt: { type: Date, required: true },
    lockedUntil: { type: Date, default: null },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'counters', versionKey: false },
);
counterSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
