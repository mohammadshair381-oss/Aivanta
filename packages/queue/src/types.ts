// The backend-agnostic job queue (P8-17). Apps depend on this interface only; the MongoDB
// implementation (and any future one, e.g. BullMQ) must pass the contract suite in ./contract.
//
// Delivery: at-least-once. A job is never lost (it ends succeeded, failed, cancelled or
// dead-lettered) but may be claimed more than once when a worker crashes, stalls or loses its
// lease. Only the holder of the current lease token can complete, fail or extend a job, so a
// stale worker's late result is rejected.

export const JOB_STATUSES = [
  'queued',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'dead_lettered',
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export interface EnqueueInput {
  /** Caller-chosen ID; enqueueing the same ID again is a no-op (idempotency key). */
  id: string;
  workspaceId: string;
  type: string;
  payload?: Record<string, unknown>;
  /** Higher runs first. Default 0. */
  priority?: number;
  /** Not claimable before this time (delayed jobs). Default: now. */
  availableAt?: Date;
  maxAttempts: number;
}

export interface Job {
  id: string;
  workspaceId: string;
  type: string;
  payload: Record<string, unknown>;
  status: JobStatus;
  priority: number;
  availableAt: Date;
  /** Number of claims so far (the current attempt while running). */
  attempt: number;
  maxAttempts: number;
  workerId: string | null;
  leaseToken: string | null;
  leaseExpiresAt: Date | null;
  cancelRequested: boolean;
  lastError: string | null;
  /** Times this job was put back after it had ended for good (`revive`); 0 for most jobs. */
  revivals: number;
  createdAt: Date;
  updatedAt: Date;
}

/** A job held under a lease. Pass `leaseToken` back on every call about it. */
export type ClaimedJob = Job & {
  status: 'running';
  leaseToken: string;
  leaseExpiresAt: Date;
  workerId: string;
};

export interface ClaimOptions {
  workerId: string;
  leaseMs: number;
  /** Only these job types (default: any). */
  types?: string[];
}

export type FailOutcome = 'retry_scheduled' | 'failed' | 'dead_lettered';

export interface FailOptions {
  error: string;
  /** Retry at this time if attempts remain; null = do not retry (fail now). */
  retryAt: Date | null;
}

/** A job whose lease expired, and what recovery did with it. */
export interface RecoveredJob {
  job: Job;
  outcome: 'requeued' | 'dead_lettered';
}

export interface QueueStats {
  byStatus: Record<JobStatus, number>;
  /** Queued jobs whose availableAt has passed. */
  ready: number;
  /** When the longest-waiting ready job became ready (queue age); null when none is waiting. */
  oldestReadyAt: Date | null;
}

export interface JobQueue {
  /** Idempotent: returns false when a job with this ID already exists. */
  enqueue(input: EnqueueInput): Promise<boolean>;
  /** Atomically take the next ready job (priority, then oldest availableAt) under a new lease. */
  claim(options: ClaimOptions): Promise<ClaimedJob | null>;
  /** Heartbeat. Returns null when the lease is no longer ours; otherwise whether cancel was requested. */
  extendLease(id: string, leaseToken: string, leaseMs: number): Promise<{ cancelRequested: boolean } | null>;
  /** Finish successfully. False when the lease is no longer ours (the result must be discarded). */
  complete(id: string, leaseToken: string): Promise<boolean>;
  /** Finish with an error: retry later, fail, or dead-letter when attempts are exhausted. */
  fail(id: string, leaseToken: string, options: FailOptions): Promise<FailOutcome | null>;
  /** Give the job back without counting the attempt (concurrency limit hit, shutting down). */
  release(id: string, leaseToken: string, availableAt: Date): Promise<boolean>;
  /** Mark cancelled after the holder stopped (lease required). */
  markCancelled(id: string, leaseToken: string): Promise<boolean>;
  /**
   * Cancel: a queued job is cancelled at once ("cancelled"); a running one gets a cancel request
   * its holder sees on the next heartbeat ("requested"). Null when the job is unknown or finished.
   */
  cancel(id: string): Promise<'cancelled' | 'requested' | null>;
  /** Requeue (or dead-letter, when no attempts remain) running jobs whose lease has expired. */
  recoverExpired(): Promise<RecoveredJob[]>;
  /**
   * Put a job that ended for good (`failed` or `dead_lettered`) back in the queue: the same job,
   * same ID, with its attempts reset, ready at `availableAt`, and `revivals` incremented. A
   * compare-and-set on its status, so concurrent callers revive it once; null for any other job
   * (queued, running, succeeded, cancelled or unknown). The caller decides which work is worth
   * another try: only work that is idempotent should be revived.
   */
  revive(id: string, availableAt: Date): Promise<Job | null>;
  get(id: string): Promise<Job | null>;
  stats(): Promise<QueueStats>;
  /** Called when jobs may have become ready (change stream). Returns an unsubscribe function. */
  onReady(listener: () => void): () => void;
}

export function isTerminalJobStatus(status: JobStatus): boolean {
  return (
    status === 'succeeded' || status === 'failed' || status === 'cancelled' || status === 'dead_lettered'
  );
}

export function isJobStatus(value: unknown): value is JobStatus {
  return typeof value === 'string' && (JOB_STATUSES as readonly string[]).includes(value);
}

/** Job types used by Aivanta (the queue itself accepts any string). */
export const JOB_TYPES = {
  run: 'run',
  /** Browser task runs: their own lane with its own concurrency (P9-05). */
  browserRun: 'browser_run',
  /**
   * Agent task runs (ADR-042): claimed only by a worker that has the OpenCode agent executor (the
   * owner's PC), so a hosted worker without OpenCode never takes them.
   */
  agentRun: 'agent_run',
  postRun: 'post_run',
  delivery: 'delivery',
  /** Alert and test notifications to webhook and email channels (P11-04). */
  notification: 'notification',
  /** Publish (or re-check) one social post after approval or at an owner's request. */
  socialPublish: 'social_publish',
} as const;

/** Sends one notification; its ID is the notification's, so it is enqueued at most once. */
export function notificationJob(notification: { id: string; workspaceId: string }): EnqueueInput {
  return {
    id: `notification:${notification.id}`,
    workspaceId: notification.workspaceId,
    type: JOB_TYPES.notification,
    payload: { notificationId: notification.id },
    maxAttempts: 3,
  };
}

/**
 * The job that executes a run: its ID is the run ID, so enqueueing twice is a no-op. Browser task
 * runs go to the browser lane, agent task runs to the agent lane.
 */
export function runJob(run: {
  id: string;
  workspaceId: string;
  maxAttempts: number;
  targetType: string;
  availableAt?: Date | null;
}): EnqueueInput {
  return {
    id: run.id,
    workspaceId: run.workspaceId,
    type:
      run.targetType === 'browser_task'
        ? JOB_TYPES.browserRun
        : run.targetType === 'agent_task'
          ? JOB_TYPES.agentRun
          : JOB_TYPES.run,
    maxAttempts: run.maxAttempts,
    ...(run.availableAt ? { availableAt: run.availableAt } : {}),
  };
}
