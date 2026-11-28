import { describe, expect, it } from 'vitest';
import { formatCost, formatDuration, formatPercent, formatRelative, initials } from './format';

describe('format helpers', () => {
  it('formats durations', () => {
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(850)).toBe('850 ms');
    expect(formatDuration(4_200)).toBe('4.2 s');
    expect(formatDuration(192_000)).toBe('3 m 12 s');
  });

  it('formats micro-USD costs and keeps unknown pricing distinct from zero', () => {
    expect(formatCost(null)).toBe('—');
    expect(formatCost(0)).toBe('$0.00');
    expect(formatCost(4_200)).toBe('$0.0042');
    expect(formatCost(1_234_567)).toBe('$1.23');
  });

  it('formats percentages and relative times', () => {
    expect(formatPercent(null)).toBe('—');
    expect(formatPercent(1)).toBe('100%');
    expect(formatPercent(0.9234)).toBe('92.3%');
    const now = new Date();
    expect(formatRelative(now.toISOString(), now)).toBe('just now');
    expect(formatRelative(new Date(now.getTime() - 3 * 3_600_000).toISOString())).toBe('3 hours ago');
  });

  it('derives initials', () => {
    expect(initials('Avery Admin')).toBe('AA');
    expect(initials('Cher')).toBe('C');
    expect(initials('  ')).toBe('?');
  });
});
