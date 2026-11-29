// Template values that keep their type: a template that is exactly one plain expression yields the
// raw value (objects stay objects, numbers stay numbers); anything else renders to text. Used by
// input mapping (Phase 6) and workflow nodes (Phase 10).
import { type ExpressionNode, parseTemplate } from './parse';
import { renderTemplate } from './render';

/** A template that is exactly one plain expression (no filters, no surrounding text). */
export function singleExpression(template: string): ExpressionNode | null {
  const parsed = parseTemplate(template.trim());
  const [only] = parsed.nodes;
  return parsed.errors.length === 0 &&
    parsed.nodes.length === 1 &&
    only?.kind === 'expr' &&
    only.filters.length === 0
    ? only
    : null;
}

/** Same rules as the template renderer: own properties of plain objects, numeric indexes of arrays. */
export function lookupPath(context: Record<string, unknown>, path: ReadonlyArray<string | number>): unknown {
  let current: unknown = context;
  for (const segment of path) {
    if (Array.isArray(current)) {
      if (typeof segment !== 'number' || segment >= current.length) return undefined;
      current = current[segment];
      continue;
    }
    if (current === null || typeof current !== 'object') return undefined;
    const proto = Object.getPrototypeOf(current) as unknown;
    if (proto !== Object.prototype && proto !== null) return undefined;
    const container = current as Record<string, unknown>;
    if (!Object.hasOwn(container, String(segment))) return undefined;
    current = container[String(segment)];
  }
  return current;
}

export type ValueResult = { ok: true; value: unknown } | { ok: false; error: string };

/** The typed value of a template over `scope` (see the file comment). */
export function resolveTemplateValue(template: string, scope: Record<string, unknown>): ValueResult {
  const single = singleExpression(template);
  if (single) return { ok: true, value: lookupPath(scope, single.path) };
  const rendered = renderTemplate(template, scope);
  return rendered.errors.length
    ? { ok: false, error: rendered.errors.map((e) => e.message).join('; ') }
    : { ok: true, value: rendered.text };
}
