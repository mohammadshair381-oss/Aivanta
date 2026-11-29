// Triggers (Phase 6): when something runs (manual, schedule, webhook, event) and what runs (a
// target plus input mapping and policies). Triggers are soft-deleted so their runs keep a name.
import { Schema, type Types } from 'mongoose';
import { workspaceScoped } from './workspace-scope';

export const TRIGGER_TYPES = ['manual', 'schedule', 'webhook', 'event'] as const;
export type TriggerTypeName = (typeof TRIGGER_TYPES)[number];
export const TARGET_TYPES = ['prompt', 'browser_task', 'workflow'] as const;
export const CONCURRENCY_POLICIES = ['allow', 'skip_if_running', 'queue'] as const;

export interface TriggerScheduleDoc {
  kind: 'cron' | 'interval' | 'once';
  cron: string | null;
  intervalSeconds: number | null;
  runAt: Date | null;
  timezone: string;
  startAt: Date | null;
  endAt: Date | null;
  maxRuns: number | null;
  /** What happens to slots missed during downtime (Phase 7). */
  misfirePolicy: 'skip' | 'fire_once' | 'catch_up';
  catchUpLimit: number;
  /** Each slot becomes due 0–N seconds late, to spread load. */
  jitterSeconds: number;
}

/** Why the scheduler could not create a run for a slot (e.g. the target prompt was archived). */
export interface TriggerScheduleErrorDoc {
  message: string;
  at: Date;
  slot: Date;
}

export interface TriggerWebhookDoc {
  /** SHA-256 of the URL token: inbound requests are matched without storing the token in clear. */
  tokenHash: string;
  /** The token and signing secret, encrypted (AES-256-GCM) so the UI can show them to editors. */
  encryptedToken: string;
  encryptedSecret: string;
  requireSignature: boolean;
}

export interface TriggerTargetDoc {
  type: (typeof TARGET_TYPES)[number];
  id: Types.ObjectId;
  versionPolicy: 'latest' | 'pinned';
  version: number | null;
}

export interface TriggerRetryDoc {
  maxAttempts: number;
  backoff: 'fixed' | 'exponential';
  initialDelaySeconds: number;
  maxDelaySeconds: number;
}

export interface TriggerDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  name: string;
  description: string;
  tags: string[];
  enabled: boolean;
  type: TriggerTypeName;
  schedule: TriggerScheduleDoc | null;
  event: { sourceTriggerId: Types.ObjectId; on: 'success' | 'failure' | 'completion' } | null;
  webhook: TriggerWebhookDoc | null;
  target: TriggerTargetDoc;
  /** Validated by the API contract (static values or templates per variable). */
  inputMapping: Record<string, unknown>;
  retry: TriggerRetryDoc;
  timeoutSeconds: number;
  concurrencyPolicy: (typeof CONCURRENCY_POLICIES)[number];
  /** Validated by the API contract (store / webhook / chain). */
  outputActions: Array<Record<string, unknown>>;
  /** Next schedule slot (the run's `scheduledFor`); null when nothing is scheduled. */
  nextFireAt: Date | null;
  /** When that slot becomes due: `nextFireAt` plus jitter. The scheduler scans on this field. */
  nextDueAt: Date | null;
  lastFiredAt: Date | null;
  lastRunStatus: string | null;
  /** Slots that got a run (counted against `maxRuns`). */
  firedCount: number;
  misfireCount: number;
  lastMisfireAt: Date | null;
  /** Set when a schedule has no slots left (one-time done, end date passed, max runs reached). */
  scheduleCompletedAt: Date | null;
  lastScheduleError: TriggerScheduleErrorDoc | null;
  /** Fencing token of the scheduler leader that last advanced this trigger. */
  schedulerFence: number;
  deletedAt: Date | null;
  createdBy: Types.ObjectId | null;
  updatedBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const scheduleSchema = new Schema<TriggerScheduleDoc>(
  {
    kind: { type: String, enum: ['cron', 'interval', 'once'], required: true },
    cron: { type: String, default: null, maxlength: 120 },
    intervalSeconds: { type: Number, default: null, min: 1 },
    runAt: { type: Date, default: null },
    timezone: { type: String, required: true, maxlength: 64 },
    startAt: { type: Date, default: null },
    endAt: { type: Date, default: null },
    maxRuns: { type: Number, default: null, min: 1 },
    misfirePolicy: { type: String, enum: ['skip', 'fire_once', 'catch_up'], default: 'fire_once' },
    catchUpLimit: { type: Number, default: 10, min: 1, max: 100 },
    jitterSeconds: { type: Number, default: 0, min: 0, max: 3_600 },
  },
  { _id: false },
);

const webhookSchema = new Schema<TriggerWebhookDoc>(
  {
    tokenHash: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
    encryptedToken: { type: String, required: true, maxlength: 1_000 },
    encryptedSecret: { type: String, required: true, maxlength: 1_000 },
    requireSignature: { type: Boolean, required: true, default: false },
  },
  { _id: false },
);

export const triggerSchema = new Schema<TriggerDoc>(
  {
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 100 },
    description: { type: String, default: '', maxlength: 500 },
    tags: { type: [{ type: String, maxlength: 40 }], default: [] },
    enabled: { type: Boolean, required: true, default: true },
    type: { type: String, enum: TRIGGER_TYPES, required: true, immutable: true },
    schedule: { type: scheduleSchema, default: null },
    event: {
      type: new Schema(
        {
          sourceTriggerId: { type: Schema.Types.ObjectId, ref: 'Trigger', required: true },
          on: { type: String, enum: ['success', 'failure', 'completion'], required: true },
        },
        { _id: false },
      ),
      default: null,
    },
    webhook: { type: webhookSchema, default: null },
    target: {
      type: new Schema<TriggerTargetDoc>(
        {
          type: { type: String, enum: TARGET_TYPES, required: true },
          id: { type: Schema.Types.ObjectId, required: true },
          versionPolicy: { type: String, enum: ['latest', 'pinned'], required: true },
          version: { type: Number, default: null, min: 1 },
        },
        { _id: false },
      ),
      required: true,
    },
    inputMapping: { type: Schema.Types.Mixed, default: {} },
    retry: {
      type: new Schema<TriggerRetryDoc>(
        {
          maxAttempts: { type: Number, required: true, min: 1, max: 10 },
          backoff: { type: String, enum: ['fixed', 'exponential'], required: true },
          initialDelaySeconds: { type: Number, required: true, min: 1 },
          maxDelaySeconds: { type: Number, required: true, min: 1 },
        },
        { _id: false },
      ),
      required: true,
    },
    timeoutSeconds: { type: Number, required: true, min: 10, max: 3_600 },
    concurrencyPolicy: { type: String, enum: CONCURRENCY_POLICIES, required: true },
    outputActions: { type: Schema.Types.Mixed, default: () => [] },
    nextFireAt: { type: Date, default: null },
    nextDueAt: { type: Date, default: null },
    lastFiredAt: { type: Date, default: null },
    lastRunStatus: { type: String, default: null },
    firedCount: { type: Number, required: true, default: 0, min: 0 },
    misfireCount: { type: Number, required: true, default: 0, min: 0 },
    lastMisfireAt: { type: Date, default: null },
    scheduleCompletedAt: { type: Date, default: null },
    lastScheduleError: {
      type: new Schema<TriggerScheduleErrorDoc>(
        {
          message: { type: String, required: true, maxlength: 1_000 },
          at: { type: Date, required: true },
          slot: { type: Date, required: true },
        },
        { _id: false },
      ),
      default: null,
    },
    schedulerFence: { type: Number, required: true, default: 0, min: 0 },
    deletedAt: { type: Date, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { collection: 'triggers', timestamps: true, minimize: false },
);
triggerSchema.plugin(workspaceScoped);
triggerSchema.index({ workspaceId: 1, deletedAt: 1, updatedAt: -1 });
triggerSchema.index({ workspaceId: 1, deletedAt: 1, type: 1, enabled: 1 });
triggerSchema.index({ workspaceId: 1, 'event.sourceTriggerId': 1 });
triggerSchema.index({ workspaceId: 1, 'target.id': 1 });
triggerSchema.index({ workspaceId: 1, 'outputActions.triggerId': 1 });
// The scheduler's due scan runs across workspaces (one scheduler serves all of them), so this is a
// single-field index (P7-02). A `$lte <date>` range never visits the many null entries.
triggerSchema.index({ nextDueAt: 1 });
// Inbound webhooks are matched by token alone (the request has no workspace yet), like sessions.
triggerSchema.index(
  { 'webhook.tokenHash': 1 },
  { unique: true, partialFilterExpression: { 'webhook.tokenHash': { $type: 'string' } } },
);
