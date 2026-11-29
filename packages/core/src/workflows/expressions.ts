// Condition, switch and for-each evaluation for workflow nodes (P10-02). No code is executed:
// values come from templates over the workflow scope, and comparisons are a fixed set.
import { resolveTemplateValue } from '../template/value';

export const CONDITION_OPERATORS = [
  'equals',
  'not_equals',
  'contains',
  'not_contains',
  'greater_than',
  'less_than',
  'is_empty',
  'is_not_empty',
] as const;
export type ConditionOperator = (typeof CONDITION_OPERATORS)[number];

const isEmpty = (v: unknown) =>
  v === undefined ||
  v === null ||
  v === '' ||
  (Array.isArray(v) && v.length === 0) ||
  (typeof v === 'object' && Object.keys(v as object).length === 0);
const asText = (v: unknown) =>
  typeof v === 'string' ? v : v === undefined || v === null ? '' : JSON.stringify(v);

export function compare(left: unknown, operator: ConditionOperator, right: unknown): boolean {
  switch (operator) {
    case 'equals':
      return asText(left) === asText(right);
    case 'not_equals':
      return asText(left) !== asText(right);
    case 'contains':
      return Array.isArray(left)
        ? left.some((item) => asText(item) === asText(right))
        : asText(left).includes(asText(right));
    case 'not_contains':
      return !compare(left, 'contains', right);
    case 'greater_than':
      return Number(left) > Number(right);
    case 'less_than':
      return Number(left) < Number(right);
    case 'is_empty':
      return isEmpty(left);
    case 'is_not_empty':
      return !isEmpty(left);
  }
}

export type Evaluation<T> = { ok: true; value: T } | { ok: false; error: string };

export function evaluateCondition(
  config: { left?: unknown; operator?: unknown; right?: unknown },
  scope: Record<string, unknown>,
): Evaluation<boolean> {
  const operator = config.operator as ConditionOperator;
  if (!CONDITION_OPERATORS.includes(operator))
    return { ok: false, error: `Unknown comparison "${String(config.operator)}"` };
  const left = resolveTemplateValue(String(config.left ?? ''), scope);
  if (!left.ok) return left;
  const right = resolveTemplateValue(String(config.right ?? ''), scope);
  if (!right.ok) return right;
  return { ok: true, value: compare(left.value, operator, right.value) };
}

/** The switch exit to take: `case:<value>` when a case matches the value, otherwise `default`. */
export function evaluateSwitch(
  config: { value?: unknown },
  cases: string[],
  scope: Record<string, unknown>,
): Evaluation<string> {
  const value = resolveTemplateValue(String(config.value ?? ''), scope);
  if (!value.ok) return value;
  const text = asText(value.value);
  return { ok: true, value: cases.includes(text) ? `case:${text}` : 'default' };
}

/** The items a for-each node iterates over, capped at `max`. */
export function evaluateItems(
  config: { items?: unknown; max?: unknown },
  scope: Record<string, unknown>,
): Evaluation<unknown[]> {
  const value = resolveTemplateValue(String(config.items ?? ''), scope);
  if (!value.ok) return value;
  let items = value.value;
  if (typeof items === 'string') {
    const text = items;
    try {
      items = JSON.parse(text) as unknown;
    } catch {
      items = text
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
    }
  }
  if (!Array.isArray(items)) return { ok: false, error: 'The items are not a list' };
  return { ok: true, value: items.slice(0, Math.max(1, Math.min(100, Number(config.max ?? 100)))) };
}
