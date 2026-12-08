import { describe, expect, it } from 'vitest';
import {
  InvalidRunTransitionError,
  RUN_STATUSES,
  assertTransition,
  canTransition,
  isTerminalRunState,
  retryDelayMs,
  statesBefore,
} from './state';

describe('run state machine (P8-02)', () => {
  it('allows the documented transitions', () => {
    for (const [from, to] of [
      ['queued', 'running'],
      ['queued', 'cancelled'],
      ['running', 'succeeded'],
      ['running', 'failed'],
      ['running', 'timed_out'],
      ['running', 'cancelled'],
      ['running', 'retry_scheduled'],
      ['retry_scheduled', 'queued'],
      ['retry_scheduled', 'cancelled'],
      // A run whose job ended for good before the run could start (P8-07).
      ['queued', 'failed'],
      ['retry_scheduled', 'failed'],
    ] as const) {
      expect(canTransition(from, to), `${from} → ${to}`).toBe(true);
    }
  });

  it('rejects everything else', () => {
    expect(() => assertTransition('succeeded', 'running')).toThrow(InvalidRunTransitionError);
    expect(() => assertTransition('queued', 'succeeded')).toThrow('A run cannot go from queued to succeeded');
    expect(canTransition('retry_scheduled', 'running')).toBe(false);
    expect(canTransition('failed', 'queued')).toBe(false);
    for (const terminal of RUN_STATUSES.filter(isTerminalRunState)) {
      for (const to of RUN_STATUSES) expect(canTransition(terminal, to)).toBe(false);
    }
  });

  it('lists the states a transition may start from', () => {
    expect(statesBefore('cancelled')).toEqual(['queued', 'running', 'retry_scheduled']);
    expect(statesBefore('running')).toEqual(['queued']);
  });
});

describe('retry delays (P8-04)', () => {
  const policy = {
    maxAttempts: 5,
    backoff: 'exponential' as const,
    initialDelaySeconds: 10,
    maxDelaySeconds: 60,
  };
  const middle = () => 0.5;

  it('doubles from the initial delay up to the maximum', () => {
    expect([1, 2, 3, 4].map((a) => retryDelayMs(policy, a, { random: middle }))).toEqual([
      10_000, 20_000, 40_000, 60_000,
    ]);
    expect(retryDelayMs({ ...policy, backoff: 'fixed' }, 4, { random: middle })).toBe(10_000);
  });

  it('adds ±20 % jitter and honours the provider’s retry-after', () => {
    expect(retryDelayMs(policy, 1, { random: () => 0 })).toBe(8_000);
    expect(retryDelayMs(policy, 1, { random: () => 1 })).toBe(12_000);
    expect(retryDelayMs(policy, 1, { random: middle, retryAfterMs: 45_000 })).toBe(45_000);
  });
});
