// Input mapping (P6-05): each target variable gets either a static value or a template over the
// firing context — {{ payload.* }} (webhook body or manual input), {{ trigger.* }} (the trigger that
// fired) and {{ upstream.* }} (the run that fired an event trigger).
import { type ExpressionNode, parseTemplate } from '../template/parse';
import { renderTemplate } from '../template/render';
import { type VariableDefinition, coerceValue } from '../template/variables';

export type MappingEntry = { source: 'static'; value: unknown } | { source: 'template'; template: string };
export type InputMapping = Record<string, MappingEntry>;

export type FiringKind = 'manual' | 'schedule' | 'webhook' | 'event';

export const CONTEXT_ROOTS: Record<FiringKind, readonly string[]> = {
  manual: ['payload', 'trigger'],
  schedule: ['trigger'],
  webhook: ['payload', 'trigger'],
  event: ['upstream', 'trigger'],
};

export interface FiringContext {
  payload?: unknown;
  trigger: { id: string; name: string; type: FiringKind; firedAt: string };
  upstream?: { runId: string; status: string; output: unknown };
}

export interface MappingIssue {
  variable: string;
  message: string;
}

/**
 * Save-time validation against the target's variable definitions: unknown variables, template
 * syntax, context roots this trigger type cannot provide, static values of the wrong type, and
 * required variables that nothing fills. Manual triggers may leave required variables to the
 * "Run now" input.
 */
export function validateInputMapping(
  mapping: InputMapping,
  definitions: readonly VariableDefinition[],
  kind: FiringKind,
): MappingIssue[] {
  const issues: MappingIssue[] = [];
  const byName = new Map(definitions.map((d) => [d.name, d]));
  const roots = CONTEXT_ROOTS[kind];
  for (const [name, entry] of Object.entries(mapping)) {
    const definition = byName.get(name);
    if (!definition) {
      issues.push({ variable: name, message: `"${name}" is not a variable of the target` });
      continue;
    }
    if (entry.source === 'static') {
      const coerced = coerceValue(definition, entry.value);
      if (!coerced.ok) issues.push({ variable: name, message: `${name} ${coerced.message}` });
      continue;
    }
    const parsed = parseTemplate(entry.template);
    for (const error of parsed.errors) issues.push({ variable: name, message: `${name}: ${error.message}` });
    for (const node of parsed.nodes) {
      if (node.kind !== 'expr') continue;
      const root = String(node.path[0]);
      if (!roots.includes(root)) {
        issues.push({
          variable: name,
          message: `${name}: {{ ${node.source} }} is not available for ${kind} triggers (use ${roots.map((r) => `${r}.*`).join(' or ')})`,
        });
      }
    }
  }
  if (kind !== 'manual') {
    for (const definition of definitions) {
      if (definition.required && definition.defaultValue === null && !(definition.name in mapping)) {
        issues.push({
          variable: definition.name,
          message: `${definition.name} is required: map it to a value`,
        });
      }
    }
  }
  return issues;
}

/** A template that is exactly one plain expression passes the raw value through (objects stay objects). */
function singleExpression(template: string): ExpressionNode | null {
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
function lookup(context: Record<string, unknown>, path: ReadonlyArray<string | number>): unknown {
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

/** Resolve a mapping at firing time; overrides (e.g. "Run now" input) win over mapped values. */
export function resolveInputMapping(
  mapping: InputMapping,
  context: FiringContext,
  overrides: Record<string, unknown> = {},
): { values: Record<string, unknown>; errors: MappingIssue[] } {
  const scope: Record<string, unknown> = { trigger: context.trigger };
  if (context.payload !== undefined) scope.payload = context.payload;
  if (context.upstream !== undefined) scope.upstream = context.upstream;
  const values: Record<string, unknown> = {};
  const errors: MappingIssue[] = [];
  for (const [name, entry] of Object.entries(mapping)) {
    if (entry.source === 'static') {
      values[name] = entry.value;
      continue;
    }
    const single = singleExpression(entry.template);
    if (single) {
      const value = lookup(scope, single.path);
      if (value !== undefined) values[name] = value;
      continue;
    }
    const rendered = renderTemplate(entry.template, scope);
    if (rendered.errors.length)
      errors.push(...rendered.errors.map((e) => ({ variable: name, message: e.message })));
    else values[name] = rendered.text;
  }
  for (const [name, value] of Object.entries(overrides)) {
    if (!Object.hasOwn(overrides, name)) continue;
    values[name] = value;
  }
  return { values, errors };
}
