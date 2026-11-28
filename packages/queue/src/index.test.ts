import { describe, expect, it } from 'vitest';
import { JOB_STATUSES, JOBS_COLLECTION, isJobStatus, isTerminalJobStatus } from './index';

describe('job status model', () => {
  it('owns the jobs collection name', () => {
    expect(JOBS_COLLECTION).toBe('jobs');
  });

  it('classifies terminal and non-terminal statuses', () => {
    expect(JOB_STATUSES.filter(isTerminalJobStatus)).toEqual([
      'succeeded',
      'failed',
      'cancelled',
      'dead_lettered',
    ]);
    expect(isTerminalJobStatus('queued')).toBe(false);
    expect(isTerminalJobStatus('running')).toBe(false);
  });

  it('guards unknown values', () => {
    expect(isJobStatus('queued')).toBe(true);
    expect(isJobStatus('done')).toBe(false);
    expect(isJobStatus(42)).toBe(false);
  });
});
