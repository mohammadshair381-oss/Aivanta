// Monitoring and access (Phase 11): personal API tokens, alert rules, notification channels and
// the notifications they produce.
import { Schema, type Types } from 'mongoose';
import { workspaceScoped } from './workspace-scope';

/** A personal API token (P11-06). Only a SHA-256 hash of the token is stored. */
export interface ApiTokenDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  userId: Types.ObjectId;
  name: string;
  /** First characters of the secret part, shown to tell tokens apart. */
  prefix: string;
  tokenHash: string;
  scopes: Array<'read' | 'write'>;
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export const apiTokenSchema = new Schema<ApiTokenDoc>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    prefix: { type: String, required: true, maxlength: 20 },
    tokenHash: { type: String, required: true, select: false },
    scopes: { type: [{ type: String, enum: ['read', 'write'] }], required: true },
    expiresAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
    lastUsedAt: { type: Date, default: null },
  },
  { collection: 'apiTokens', timestamps: true },
);
apiTokenSchema.plugin(workspaceScoped);
// Authentication looks tokens up by hash across workspaces (the token says which one it is for).
apiTokenSchema.index({ tokenHash: 1 }, { unique: true });
apiTokenSchema.index({ workspaceId: 1, userId: 1, createdAt: -1 });

export const ALERT_TYPES = [
  'consecutive_failures',
  'failure_rate',
  'worker_offline',
  'scheduler_lag',
  'queue_backlog',
  'dead_letters',
  'provider_auth_errors',
  'daily_cost',
] as const;
export type AlertType = (typeof ALERT_TYPES)[number];

/** An alert rule (P11-03). The evaluator keeps its state here, so alerts fire and recover once. */
export interface AlertRuleDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  name: string;
  type: AlertType;
  /** Type-specific thresholds (validated by the API contract). */
  params: Record<string, unknown>;
  channelIds: Types.ObjectId[];
  enabled: boolean;
  state: 'ok' | 'firing';
  /** What the last evaluation measured, e.g. "4 failures in a row". */
  lastValue: string | null;
  lastEvaluatedAt: Date | null;
  firedAt: Date | null;
  resolvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export const alertRuleSchema = new Schema<AlertRuleDoc>(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    type: { type: String, enum: ALERT_TYPES, required: true },
    params: { type: Schema.Types.Mixed, default: {} },
    channelIds: { type: [Schema.Types.ObjectId], default: [] },
    enabled: { type: Boolean, required: true, default: true },
    state: { type: String, enum: ['ok', 'firing'], required: true, default: 'ok' },
    lastValue: { type: String, default: null, maxlength: 300 },
    lastEvaluatedAt: { type: Date, default: null },
    firedAt: { type: Date, default: null },
    resolvedAt: { type: Date, default: null },
  },
  { collection: 'alertRules', timestamps: true, minimize: false },
);
alertRuleSchema.plugin(workspaceScoped);
alertRuleSchema.index({ workspaceId: 1, name: 1 });
// The evaluator scans enabled rules of every workspace.
alertRuleSchema.index({ enabled: 1 });

/** Where alerts go (P11-04): the in-app center, a webhook (Slack/Discord-compatible) or email. */
export interface NotificationChannelDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  name: string;
  type: 'in_app' | 'webhook' | 'email';
  config: { url?: string; format?: 'slack' | 'discord' | 'generic'; to?: string[] };
  enabled: boolean;
  lastTest: { at: Date; ok: boolean; error: string | null } | null;
  createdAt: Date;
  updatedAt: Date;
}

export const notificationChannelSchema = new Schema<NotificationChannelDoc>(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    type: { type: String, enum: ['in_app', 'webhook', 'email'], required: true },
    config: { type: Schema.Types.Mixed, default: {} },
    enabled: { type: Boolean, required: true, default: true },
    lastTest: { type: Schema.Types.Mixed, default: null },
  },
  { collection: 'notificationChannels', timestamps: true, minimize: false },
);
notificationChannelSchema.plugin(workspaceScoped);
notificationChannelSchema.index({ workspaceId: 1, name: 1 });

/** One alert message for one channel; in-app ones are what the notification center lists. */
export interface NotificationDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  ruleId: Types.ObjectId | null;
  channelId: Types.ObjectId | null;
  channelType: 'in_app' | 'webhook' | 'email';
  kind: 'firing' | 'resolved' | 'test';
  title: string;
  message: string;
  delivery: { status: 'pending' | 'sent' | 'failed'; attempts: number; error: string | null };
  readAt: Date | null;
  expiresAt: Date;
  createdAt: Date;
}

export const notificationSchema = new Schema<NotificationDoc>(
  {
    ruleId: { type: Schema.Types.ObjectId, ref: 'AlertRule', default: null },
    channelId: { type: Schema.Types.ObjectId, ref: 'NotificationChannel', default: null },
    channelType: { type: String, enum: ['in_app', 'webhook', 'email'], required: true },
    kind: { type: String, enum: ['firing', 'resolved', 'test'], required: true },
    title: { type: String, required: true, maxlength: 200 },
    message: { type: String, required: true, maxlength: 2_000 },
    delivery: {
      type: new Schema(
        {
          status: { type: String, enum: ['pending', 'sent', 'failed'], required: true },
          attempts: { type: Number, required: true, min: 0 },
          error: { type: String, default: null, maxlength: 500 },
        },
        { _id: false },
      ),
      required: true,
    },
    readAt: { type: Date, default: null },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'notifications', timestamps: { createdAt: true, updatedAt: false } },
);
notificationSchema.plugin(workspaceScoped);
notificationSchema.index({ workspaceId: 1, channelType: 1, createdAt: -1 });
notificationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
