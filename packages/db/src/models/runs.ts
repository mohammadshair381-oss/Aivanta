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

/**
 * What a run executes: any trigger target. `agent_task` (ADR-039) runs can also be submitted
 * directly, with no trigger; since ADR-042 a trigger owned by an automation can start them too.
 */
export const RUN_TARGET_TYPES = TARGET_TYPES;

export interface RunDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  /** Unique per workspace: e.g. "webhook:<triggerId>:<Idempotency-Key>". */
  idempotencyKey: string;
  triggerId: Types.ObjectId | null;
  /** Snapshot, so the run stays readable if the trigger is renamed or deleted. */
  triggerName: string | null;
  source: (typeof TRIGGER_TYPES)[number];
  target: {
    type: (typeof RUN_TARGET_TYPES)[number];
    id: Types.ObjectId;
    name: string;
    version: number | null;
  };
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
  // ── Execution (Phase 8) ──
  /** Lease token of the attempt currently allowed to write the result. */
  leaseToken: string | null;
  workerId: string | null;
  /** When the next attempt is due (status retry_scheduled). */
  nextAttemptAt: Date | null;
  cancelRequestedAt: Date | null;
  /** All attempts failed with retryable errors: the job went to the dead-letter state. */
  deadLettered: boolean;
  renderedPrompt: { system: string; user: string } | null;
  output: { format: 'text' | 'markdown' | 'json'; text: string | null; json?: unknown } | null;
  provider: { connectionId: Types.ObjectId; name: string; type: string } | null;
  model: string | null;
  /** Every status change, for the run timeline. */
  history: Array<{ status: RunStatusName; at: Date; attempt: number; note: string | null }>;
  /**
   * Incremented by every status change (absent on runs from before it existed: read as 0). Lets
   * copies of the status, such as a trigger's last run, ignore writes that arrive out of order.
   */
  statusVersion?: number;
  /** Post-run actions (deliveries, chained runs) were created. */
  postProcessedAt: Date | null;
  /** Input, output and context were removed by retention (summary kept). */
  payloadsPurgedAt: Date | null;
  /** Workflow runs (P10-06): running time used so far; time parked on delays does not count. */
  workflowActiveMs?: number;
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
          type: { type: String, enum: RUN_TARGET_TYPES, required: true },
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
    leaseToken: { type: String, default: null, maxlength: 100 },
    workerId: { type: String, default: null, maxlength: 100 },
    nextAttemptAt: { type: Date, default: null },
    cancelRequestedAt: { type: Date, default: null },
    deadLettered: { type: Boolean, required: true, default: false },
    renderedPrompt: { type: Schema.Types.Mixed, default: null },
    output: { type: Schema.Types.Mixed, default: null },
    provider: { type: Schema.Types.Mixed, default: null },
    model: { type: String, default: null, maxlength: 200 },
    history: { type: Schema.Types.Mixed, default: () => [] },
    statusVersion: { type: Number, default: 0, min: 0 },
    postProcessedAt: { type: Date, default: null },
    payloadsPurgedAt: { type: Date, default: null },
    workflowActiveMs: { type: Number, default: 0, min: 0 },
  },
  { collection: 'runs', timestamps: true, minimize: false },
);
runSchema.plugin(workspaceScoped);
runSchema.index({ workspaceId: 1, idempotencyKey: 1 }, { unique: true });
runSchema.index({ workspaceId: 1, createdAt: -1, _id: -1 });
runSchema.index({ workspaceId: 1, status: 1, createdAt: -1 });
runSchema.index({ workspaceId: 1, triggerId: 1, createdAt: -1 });
// The run list filtered by what runs (e.g. the Agent tasks page).
runSchema.index({ workspaceId: 1, 'target.type': 1, createdAt: -1, _id: -1 });
// Live updates without change streams poll each workspace by update time (P8-11).
runSchema.index({ workspaceId: 1, updatedAt: -1 });
// The reconciler and retention scan runs across workspaces (one worker pool serves them all).
// Single-field indexes, so compound indexes keep `workspaceId` first; the partial ones only hold
// runs that still need post-processing or purging, which keeps every scan small.
runSchema.index({ status: 1 });
runSchema.index(
  { finishedAt: 1 },
  { name: 'post_processing_due', partialFilterExpression: { postProcessedAt: { $type: 'null' } } },
);
runSchema.index(
  { finishedAt: 1 },
  { name: 'payloads_to_purge', partialFilterExpression: { payloadsPurgedAt: { $type: 'null' } } },
);
// At most one run per schedule slot (P7-03), whatever the idempotency key says.
runSchema.index(
  { workspaceId: 1, triggerId: 1, scheduledFor: 1 },
  { unique: true, partialFilterExpression: { scheduledFor: { $type: 'date' } } },
);
