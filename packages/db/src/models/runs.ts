// Runs (Phase 6): the domain record of each firing. Every run has an idempotency key with a unique
// index, so repeated deliveries of the same firing find the existing run (CLAUDE.md §2.6). Runs are
// created `queued`; the execution engine (Phase 8) picks them up.
import { Schema, type Types } from 'mongoose';
import { TARGET_TYPES, TRIGGER_TYPES, type TriggerRetryDoc } from './triggers';
import { workspaceScoped } from './workspace-scope';

export const RUN_STATUSES = [
  'queued',
  'running',
  'retry_scheduled',
  'succeeded',
  'failed',
  'timed_out',
  'cancelled',
] as const;
export type RunStatusName = (typeof RUN_STATUSES)[number];

export interface RunDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  /** Unique per workspace: e.g. "webhook:<triggerId>:<Idempotency-Key>". */
  idempotencyKey: string;
  triggerId: Types.ObjectId | null;
  /** Snapshot, so the run stays readable if the trigger is renamed or deleted. */
  triggerName: string | null;
  source: (typeof TRIGGER_TYPES)[number];
  target: { type: (typeof TARGET_TYPES)[number]; id: Types.ObjectId; name: string; version: number | null };
  status: RunStatusName;
  attempt: number;
  maxAttempts: number;
  chainDepth: number;
  parentRunId: Types.ObjectId | null;
  /** Resolved input values for the target's variables. */
  input: Record<string, unknown>;
  /** The firing context the input was resolved from (webhook payload, upstream run, overrides). */
  context: Record<string, unknown>;
  scheduledFor: Date | null;
  retry: TriggerRetryDoc;
  timeoutSeconds: number;
  concurrencyPolicy: string;
  outputActions: Array<Record<string, unknown>>;
  createdBy: Types.ObjectId | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  durationMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costMicroUsd: number | null;
  error: { category: string; message: string } | null;
  createdAt: Date;
  updatedAt: Date;
}

export const runSchema = new Schema<RunDoc>(
  {
    idempotencyKey: { type: String, required: true, maxlength: 400, immutable: true },
    triggerId: { type: Schema.Types.ObjectId, ref: 'Trigger', default: null },
    triggerName: { type: String, default: null, maxlength: 100 },
    source: { type: String, enum: TRIGGER_TYPES, required: true },
    target: {
      type: new Schema(
        {
          type: { type: String, enum: TARGET_TYPES, required: true },
          id: { type: Schema.Types.ObjectId, required: true },
          name: { type: String, required: true, maxlength: 100 },
          version: { type: Number, default: null },
        },
        { _id: false },
      ),
      required: true,
    },
    status: { type: String, enum: RUN_STATUSES, required: true, default: 'queued' },
    attempt: { type: Number, required: true, default: 0, min: 0 },
    maxAttempts: { type: Number, required: true, min: 1, max: 10 },
    chainDepth: { type: Number, required: true, default: 0, min: 0 },
    parentRunId: { type: Schema.Types.ObjectId, ref: 'Run', default: null },
    input: { type: Schema.Types.Mixed, default: {} },
    context: { type: Schema.Types.Mixed, default: {} },
    scheduledFor: { type: Date, default: null },
    retry: { type: Schema.Types.Mixed, required: true },
    timeoutSeconds: { type: Number, required: true, min: 1 },
    concurrencyPolicy: { type: String, required: true },
    outputActions: { type: Schema.Types.Mixed, default: () => [] },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
    durationMs: { type: Number, default: null },
    inputTokens: { type: Number, default: null },
    outputTokens: { type: Number, default: null },
    costMicroUsd: { type: Number, default: null },
    error: { type: Schema.Types.Mixed, default: null },
  },
  { collection: 'runs', timestamps: true, minimize: false },
);
runSchema.plugin(workspaceScoped);
runSchema.index({ workspaceId: 1, idempotencyKey: 1 }, { unique: true });
runSchema.index({ workspaceId: 1, createdAt: -1, _id: -1 });
runSchema.index({ workspaceId: 1, status: 1, createdAt: -1 });
runSchema.index({ workspaceId: 1, triggerId: 1, createdAt: -1 });
// At most one run per schedule slot (P7-03), whatever the idempotency key says.
runSchema.index(
  { workspaceId: 1, triggerId: 1, scheduledFor: 1 },
  { unique: true, partialFilterExpression: { scheduledFor: { $type: 'date' } } },
);
