import { describe, expect, it } from 'vitest';
import { diffLines } from './diff';

const render = (before: string, after: string) =>
  diffLines(before, after)
    .map((l) => `${l.type === 'add' ? '+' : l.type === 'remove' ? '-' : ' '}${l.text}`)
    .join('\n');

describe('diffLines', () => {
  it('marks added, removed and unchanged lines', () => {
    expect(render('a\nb\nc', 'a\nB\nc\nd')).toBe(' a\n-b\n+B\n c\n+d');
  });

  it('handles empty inputs and identical texts', () => {
    expect(diffLines('', 'x')).toEqual([{ type: 'add', text: 'x' }]);
    expect(diffLines('x', '')).toEqual([{ type: 'remove', text: 'x' }]);
    expect(diffLines('same\ntext', 'same\ntext').every((l) => l.type === 'equal')).toBe(true);
  });

  it('keeps the longest common subsequence', () => {
    expect(render('1\n2\n3\n4', '0\n2\n4\n5')).toBe('-1\n+0\n 2\n-3\n 4\n+5');
  });

  it('falls back to replacement for huge inputs', () => {
    const a = Array.from({ length: 3000 }, (_, i) => `a${i}`).join('\n');
    const b = Array.from({ length: 3000 }, (_, i) => `b${i}`).join('\n');
    const result = diffLines(a, b);
    expect(result).toHaveLength(6000);
    expect(result[0]?.type).toBe('remove');
  });
});
