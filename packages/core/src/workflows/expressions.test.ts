import { describe, expect, it } from 'vitest';
import { resolveTemplateValue } from '../template/value';
import { compare, evaluateCondition, evaluateItems, evaluateSwitch } from './expressions';

const scope = {
  input: { rows: [1, 2, 3], text: 'a\nb\n\nc', json: '["x","y"]', count: 7 },
  steps: { classify: { output: { urgency: 'high', tags: ['billing', 'refund'] } } },
  vars: {},
};

describe('workflow expressions (P10-02)', () => {
  it('keeps the type of a single expression and renders anything else', () => {
    expect(resolveTemplateValue('{{ input.rows }}', scope)).toEqual({ ok: true, value: [1, 2, 3] });
    expect(resolveTemplateValue('n={{ input.count }}', scope)).toEqual({ ok: true, value: 'n=7' });
    expect(resolveTemplateValue('{{ input.missing.deep }}', scope)).toEqual({ ok: true, value: undefined });
    expect(resolveTemplateValue('{{ input.', scope).ok).toBe(false);
  });

  it('compares with a fixed set of operators', () => {
    expect(compare('high', 'equals', 'high')).toBe(true);
    expect(compare(7, 'equals', '7')).toBe(true);
    expect(compare(['billing'], 'contains', 'billing')).toBe(true);
    expect(compare('refund please', 'not_contains', 'cancel')).toBe(true);
    expect(compare('10', 'greater_than', 9)).toBe(true);
    expect(compare('abc', 'less_than', 3)).toBe(false);
    expect(compare([], 'is_empty', null)).toBe(true);
    expect(compare({ a: 1 }, 'is_not_empty', null)).toBe(true);
  });

  it('evaluates conditions over step outputs', () => {
    expect(
      evaluateCondition(
        { left: '{{ steps.classify.output.urgency }}', operator: 'equals', right: 'high' },
        scope,
      ),
    ).toEqual({
      ok: true,
      value: true,
    });
    expect(
      evaluateCondition(
        { left: '{{ steps.classify.output.tags }}', operator: 'contains', right: 'shipping' },
        scope,
      ),
    ).toEqual({
      ok: true,
      value: false,
    });
    expect(evaluateCondition({ left: 'x', operator: 'matches' }, scope)).toEqual({
      ok: false,
      error: 'Unknown comparison "matches"',
    });
  });

  it('picks a switch exit', () => {
    expect(evaluateSwitch({ value: '{{ steps.classify.output.urgency }}' }, ['low', 'high'], scope)).toEqual({
      ok: true,
      value: 'case:high',
    });
    expect(evaluateSwitch({ value: 'medium' }, ['low', 'high'], scope)).toEqual({
      ok: true,
      value: 'default',
    });
  });

  it('reads for-each items from lists, JSON text or lines, capped', () => {
    expect(evaluateItems({ items: '{{ input.rows }}', max: 2 }, scope)).toEqual({ ok: true, value: [1, 2] });
    expect(evaluateItems({ items: '{{ input.json }}' }, scope)).toEqual({ ok: true, value: ['x', 'y'] });
    expect(evaluateItems({ items: '{{ input.text }}' }, scope)).toEqual({ ok: true, value: ['a', 'b', 'c'] });
    expect(evaluateItems({ items: '{{ input.count }}' }, scope)).toEqual({
      ok: false,
      error: 'The items are not a list',
    });
  });
});
