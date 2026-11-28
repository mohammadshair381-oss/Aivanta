// Phase 1 scaffold. The JobQueue interface, the MongoDB implementation and the contract
// test suite are delivered in Phase 8 (criteria P8-01, P8-07, P8-17). Only this package
// may access the `jobs` collection (CLAUDE.md §2.3 rule 8, enforced by the boundary check).

/** Name of the MongoDB collection owned by this package. */
export const JOBS_COLLECTION = 'jobs';

/** Lifecycle states of a queued job (see CLAUDE.md §2.6 for delivery guarantees). */
export const JOB_STATUSES = [
  'queued',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'dead_lettered',
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

const TERMINAL_STATUSES: ReadonlySet<JobStatus> = new Set([
  'succeeded',
  'failed',
  'cancelled',
  'dead_lettered',
]);

/** A terminal job will never be claimed again. */
export function isTerminalJobStatus(status: JobStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

export function isJobStatus(value: unknown): value is JobStatus {
  return typeof value === 'string' && (JOB_STATUSES as readonly string[]).includes(value);
}
