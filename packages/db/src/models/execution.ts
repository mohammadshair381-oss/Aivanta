// Execution records (Phase 8): one document per attempt, the run's log lines, outbound webhook
// deliveries, registered workers, and shared concurrency limiters.
import { Schema, type Types } from 'mongoose';
import { workspaceScoped } from './workspace-scope';

export interface RunErrorDoc {
  category: string;
  message: string;
}

/** One execution of a run. A re-execution after a lost worker is a new attempt (`recovered`). */
export interface RunAttemptDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  runId: Types.ObjectId;
  number: number;
  workerId: string;
  /** The queue lease this attempt ran under. */
  leaseToken: string;
  status: 'running' | 'succeeded' | 'failed' | 'timed_out' | 'cancelled' | 'retry_scheduled';
  /** This attempt started after an earlier one was lost (worker crash or stall). */
  recovered: boolean;
  startedAt: Date;
  finishedAt: Date | null;
  durationMs: number | null;
  error: RunErrorDoc | null;
}

export const runAttemptSchema = new Schema<RunAttemptDoc>(
  {
    runId: { type: Schema.Types.ObjectId, ref: 'Run', required: true },
    number: { type: Number, required: true, min: 1 },
    workerId: { type: String, required: true, maxlength: 100 },
    leaseToken: { type: String, required: true, maxlength: 100 },
    status: {
      type: String,
      enum: ['running', 'succeeded', 'failed', 'timed_out', 'cancelled', 'retry_scheduled'],
      required: true,
    },
    recovered: { type: Boolean, required: true, default: false },
    startedAt: { type: Date, required: true },
    finishedAt: { type: Date, default: null },
    durationMs: { type: Number, default: null },
    error: { type: Schema.Types.Mixed, default: null },
  },
  { collection: 'runAttempts', versionKey: false },
);
runAttemptSchema.plugin(workspaceScoped);
runAttemptSchema.index({ workspaceId: 1, runId: 1, number: 1 }, { unique: true });
// Re-execution counts on the monitoring page (P11-01).
runAttemptSchema.index(
  { workspaceId: 1, startedAt: -1 },
  { partialFilterExpression: { recovered: true }, name: 'recovered_attempts' },
);

export interface RunLogDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  runId: Types.ObjectId;
  attempt: number;
  at: Date;
  level: 'debug' | 'info' | 'warn' | 'error';
  message: string;
  data: Record<string, unknown> | null;
  /** Removed by a TTL index after the retention period (P8-13). */
  expiresAt: Date;
}

export const runLogSchema = new Schema<RunLogDoc>(
  {
    runId: { type: Schema.Types.ObjectId, ref: 'Run', required: true },
    attempt: { type: Number, required: true, min: 0 },
    at: { type: Date, required: true },
    level: { type: String, enum: ['debug', 'info', 'warn', 'error'], required: true },
    message: { type: String, required: true, maxlength: 2_000 },
    data: { type: Schema.Types.Mixed, default: null },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'runLogs', versionKey: false },
);
runLogSchema.plugin(workspaceScoped);
runLogSchema.index({ workspaceId: 1, runId: 1, at: 1 });
runLogSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export interface DeliveryAttemptDoc {
  at: Date;
  httpStatus: number | null;
  error: string | null;
  durationMs: number;
}

/** An outbound webhook for a finished run (P8-10). */
export interface DeliveryDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  runId: Types.ObjectId;
  actionIndex: number;
  url: string;
  /** Sent as the Idempotency-Key header on every attempt. */
  idempotencyKey: string;
  status: 'pending' | 'succeeded' | 'failed';
  attempts: DeliveryAttemptDoc[];
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
}

export const deliverySchema = new Schema<DeliveryDoc>(
  {
    runId: { type: Schema.Types.ObjectId, ref: 'Run', required: true },
    actionIndex: { type: Number, required: true, min: 0 },
    url: { type: String, required: true, maxlength: 2_000 },
    idempotencyKey: { type: String, required: true, maxlength: 200 },
    status: { type: String, enum: ['pending', 'succeeded', 'failed'], required: true },
    attempts: { type: Schema.Types.Mixed, default: () => [] },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'deliveries', timestamps: true, versionKey: false },
);
deliverySchema.plugin(workspaceScoped);
deliverySchema.index({ workspaceId: 1, runId: 1, actionIndex: 1 }, { unique: true });
deliverySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
// The reconciler's scan for pending webhooks across workspaces; partial, so it only holds those.
deliverySchema.index(
  { updatedAt: 1 },
  { name: 'pending_deliveries', partialFilterExpression: { status: 'pending' } },
);

/** A worker process, registered at start and kept alive by heartbeats (P8-07). */
export interface WorkerDoc {
  _id: string;
  hostname: string;
  pid: number;
  version: string;
  startedAt: Date;
  lastHeartbeatAt: Date;
  activeJobs: number;
  rssMb: number;
  status: 'running' | 'stopping';
  /**
   * What this worker can run besides ordinary jobs (ADR-042): `agent` when it has the OpenCode
   * agent executor. Agent runs are claimed only by such a worker (the `agent_run` lane).
   */
  capabilities?: string[];
  /** Removed by TTL when heartbeats stop. */
  expiresAt: Date;
}

export const workerSchema = new Schema<WorkerDoc>(
  {
    _id: { type: String, required: true, maxlength: 100 },
    hostname: { type: String, required: true, maxlength: 200 },
    pid: { type: Number, required: true },
    version: { type: String, required: true, maxlength: 50 },
    startedAt: { type: Date, required: true },
    lastHeartbeatAt: { type: Date, required: true },
    activeJobs: { type: Number, required: true, min: 0 },
    rssMb: { type: Number, required: true, min: 0 },
    status: { type: String, enum: ['running', 'stopping'], required: true },
    capabilities: { type: [{ type: String, maxlength: 40 }], default: [] },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'workers', versionKey: false },
);
workerSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

/**
 * A concurrency limiter shared by all workers (P8-06), e.g. "connection:<id>". A slot is taken by
 * pushing into `slots` only while it holds fewer entries than the limit (one atomic update).
 */
export interface LimiterDoc {
  _id: string;
  slots: Array<{ token: string; expiresAt: Date }>;
}

export const limiterSchema = new Schema<LimiterDoc>(
  {
    _id: { type: String, required: true, maxlength: 200 },
    slots: { type: Schema.Types.Mixed, default: () => [] },
  },
  { collection: 'limiters', versionKey: false },
);
