// The executor interface (P8-03): one implementation per target type. Prompt runs arrive in this
// phase; browser tasks (Phase 9) and workflows (Phase 10) plug into the same interface.
import type { RunDoc } from '@triggerx/db';

export type ErrorCategory =
  | 'auth'
  | 'permission'
  | 'rate_limited'
  | 'quota_exceeded'
  | 'invalid_request'
  | 'content_filtered'
  | 'timeout'
  | 'provider_unavailable'
  | 'network'
  | 'worker_lost'
  | 'validation'
  | 'unknown';

/** A failure with what the engine needs to decide on a retry. */
export class ExecutionError extends Error {
  constructor(
    readonly category: ErrorCategory,
    message: string,
    readonly retryable: boolean,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = 'ExecutionError';
  }
}

/** Not a failure: a shared limit is full. The job goes back to the queue without using an attempt. */
export class RetryLaterError extends Error {
  constructor(
    readonly delayMs: number,
    reason: string,
  ) {
    super(reason);
    this.name = 'RetryLaterError';
  }
}

export interface ExecutionLog {
  (level: 'debug' | 'info' | 'warn' | 'error', message: string, data?: Record<string, unknown>): void;
}

export interface ExecutionContext {
  run: RunDoc;
  attempt: number;
  /** Aborted on timeout, cancellation or a lost lease; executors must pass it to I/O. */
  signal: AbortSignal;
  log: ExecutionLog;
  /** Unique per attempt; used for shared limiter slots. */
  leaseToken: string;
}

export interface ExecutionResult {
  output: NonNullable<RunDoc['output']>;
  renderedPrompt: RunDoc['renderedPrompt'];
  provider: RunDoc['provider'];
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costMicroUsd: number | null;
}

export interface Executor {
  execute(context: ExecutionContext): Promise<ExecutionResult>;
}
