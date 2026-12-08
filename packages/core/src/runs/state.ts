// The run state machine (P8-02) and retry timing (P8-04), shared by the worker and the API.
//
//   queued ──► running ──► succeeded | failed | timed_out | cancelled
//     │           └──► retry_scheduled ──► queued
//     └──► cancelled | failed   (a queued or retry_scheduled run can be cancelled directly)
//
// Recovery after a lost worker moves running → retry_scheduled (attempts left) or → failed.
// A queued or waiting run whose job ended for good before the run could start (its last attempt
// was used by a worker that stopped or failed before starting it) goes straight to failed.

export const RUN_STATUSES = [
  'queued',
  'running',
  'retry_scheduled',
  'succeeded',
  'failed',
  'timed_out',
  'cancelled',
] as const;
export type RunState = (typeof RUN_STATUSES)[number];

export const TERMINAL_RUN_STATES: readonly RunState[] = ['succeeded', 'failed', 'timed_out', 'cancelled'];

const TRANSITIONS: Record<RunState, readonly RunState[]> = {
  queued: ['running', 'cancelled', 'failed'],
  running: ['succeeded', 'failed', 'timed_out', 'cancelled', 'retry_scheduled'],
  retry_scheduled: ['queued', 'cancelled', 'failed'],
  succeeded: [],
  failed: [],
  timed_out: [],
  cancelled: [],
};

export class InvalidRunTransitionError extends Error {
  constructor(
    readonly from: RunState,
    readonly to: RunState,
  ) {
    super(`A run cannot go from ${from} to ${to}`);
    this.name = 'InvalidRunTransitionError';
  }
}

export const isTerminalRunState = (state: RunState) => TERMINAL_RUN_STATES.includes(state);
export const canTransition = (from: RunState, to: RunState) => TRANSITIONS[from].includes(to);

export function assertTransition(from: RunState, to: RunState): void {
  if (!canTransition(from, to)) throw new InvalidRunTransitionError(from, to);
}

/** The states a run may be in for a transition to `to` (for compare-and-set updates). */
export const statesBefore = (to: RunState): RunState[] =>
  RUN_STATUSES.filter((from) => TRANSITIONS[from].includes(to));

export interface RetryPolicyLike {
  maxAttempts: number;
  backoff: 'fixed' | 'exponential';
  initialDelaySeconds: number;
  maxDelaySeconds: number;
}

/**
 * Delay before attempt `attempt + 1` (attempt is the one that just failed, 1-based): fixed or
 * doubling from the initial delay, capped, with ±20 % jitter, and never sooner than the
 * provider's `retryAfterMs` (P8-04).
 */
export function retryDelayMs(
  policy: RetryPolicyLike,
  attempt: number,
  options: { retryAfterMs?: number | null; random?: () => number } = {},
): number {
  const random = options.random ?? Math.random;
  const base =
    policy.backoff === 'fixed'
      ? policy.initialDelaySeconds
      : policy.initialDelaySeconds * 2 ** Math.max(0, attempt - 1);
  const capped = Math.min(base, policy.maxDelaySeconds) * 1000;
  const jittered = Math.round(capped * (0.8 + random() * 0.4));
  return Math.max(jittered, options.retryAfterMs ?? 0);
}
