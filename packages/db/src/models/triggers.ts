// Triggers (Phase 6): when something runs (manual, schedule, webhook, event) and what runs (a
// target plus input mapping and policies). Triggers are soft-deleted so their runs keep a name.
import { Schema, type Types } from 'mongoose';
import { workspaceScoped } from './workspace-scope';

export const TRIGGER_TYPES = ['manual', 'schedule', 'webhook', 'event'] as const;
export type TriggerTypeName = (typeof TRIGGER_TYPES)[number];
/** `social_post` and `agent_task` targets belong to an automation (ADR-042). */
export const TARGET_TYPES = ['prompt', 'browser_task', 'workflow', 'social_post', 'agent_task'] as const;
export const CONCURRENCY_POLICIES = ['allow', 'skip_if_running', 'queue'] as const;

export interface TriggerWeeklySlotDoc {
  /** ISO weekdays: 1 = Monday … 7 = Sunday. */
  weekdays: number[];
  /** "HH:mm" in the schedule's timezone. */
  time: string;
  enabled: boolean;
}

export interface TriggerScheduleDoc {
  kind: 'cron' | 'interval' | 'once' | 'weekly';
  cron: string | null;
  /** Weekly schedules only: the days and times that fire. */
  slots?: TriggerWeeklySlotDoc[];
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
  /** When the last run fired (its schedule slot, or when it was created). */
  lastFiredAt: Date | null;
  /** The current status of the last run, kept in step by `syncLastRun`. */
  lastRunStatus: string | null;
  /** The run the three last-run fields describe (the newest by firing time). */
  lastRunId?: Types.ObjectId | null;
  /** That run's `statusVersion` when its status was copied: only a higher one replaces it. */
  lastRunVersion?: number;
  /** Slots that got a run (counted against `maxRuns`). */
  firedCount: number;
  misfireCount: number;
  lastMisfireAt: Date | null;
  /** Set when a schedule has no slots left (one-time done, end date passed, max runs reached). */
  scheduleCompletedAt: Date | null;
  lastScheduleError: TriggerScheduleErrorDoc | null;
  /** Fencing token of the scheduler leader that last advanced this trigger. */
  schedulerFence: number;
  /**
   * The trigger belongs to an automation (ADR-042): it is created, changed and deleted through
   * that automation. Missing on documents written before ADR-042 (read as false).
   */
  managed?: boolean;
  deletedAt: Date | null;
  createdBy: Types.ObjectId | null;
  updatedBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const scheduleSchema = new Schema<TriggerScheduleDoc>(
  {
    kind: { type: String, enum: ['cron', 'interval', 'once', 'weekly'], required: true },
    cron: { type: String, default: null, maxlength: 120 },
    slots: {
      type: [
        new Schema<TriggerWeeklySlotDoc>(
          {
            weekdays: { type: [{ type: Number, min: 1, max: 7 }], required: true },
            time: { type: String, required: true, match: /^([01]\d|2[0-3]):[0-5]\d$/ },
            enabled: { type: Boolean, required: true, default: true },
          },
          { _id: false },
        ),
      ],
      default: undefined,
    },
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
    lastRunId: { type: Schema.Types.ObjectId, default: null },
    lastRunVersion: { type: Number, default: 0, min: 0 },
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
    managed: { type: Boolean, default: false },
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
// The worker's reconciler re-checks triggers whose last run is shown as unfinished, across
// workspaces, so this is a single-field index too.
triggerSchema.index({ lastRunStatus: 1 });
// Inbound webhooks are matched by token alone (the request has no workspace yet), like sessions.
triggerSchema.index(
  { 'webhook.tokenHash': 1 },
  { unique: true, partialFilterExpression: { 'webhook.tokenHash': { $type: 'string' } } },
);
