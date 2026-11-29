// Typed variable definitions (P5-03): coercion of input values, validation, and inference of
// definitions from how a template uses its variables.
import { type ExpressionNode, type ParsedTemplate, type TemplateIssue, parseTemplate } from './parse';

export const VARIABLE_TYPES = ['string', 'number', 'boolean', 'json', 'enum'] as const;
export type VariableType = (typeof VARIABLE_TYPES)[number];

export interface VariableDefinition {
  name: string;
  type: VariableType;
  required: boolean;
  /** Stored as text; parsed according to `type` (JSON for json). */
  defaultValue: string | null;
  description: string;
  /** Allowed values for `enum`. */
  options: string[];
}

export type CoercionResult = { ok: true; value: unknown } | { ok: false; message: string };

/** Convert an input value (from a form, trigger payload or JSON) to the declared type. */
export function coerceValue(
  definition: Pick<VariableDefinition, 'type' | 'options'>,
  value: unknown,
): CoercionResult {
  switch (definition.type) {
    case 'string':
      if (typeof value === 'string') return { ok: true, value };
      if (typeof value === 'number' || typeof value === 'boolean') return { ok: true, value: String(value) };
      return { ok: false, message: 'must be text' };
    case 'number': {
      const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
      return typeof n === 'number' && Number.isFinite(n)
        ? { ok: true, value: n }
        : { ok: false, message: 'must be a number' };
    }
    case 'boolean':
      if (typeof value === 'boolean') return { ok: true, value };
      if (value === 'true' || value === 'false') return { ok: true, value: value === 'true' };
      return { ok: false, message: 'must be true or false' };
    case 'enum':
      return typeof value === 'string' && definition.options.includes(value)
        ? { ok: true, value }
        : {
            ok: false,
            message: `must be one of: ${definition.options.join(', ') || '(no options defined)'}`,
          };
    case 'json':
      return { ok: true, value };
  }
}

/** Parse a stored default (text) into a typed value. */
export function parseDefault(definition: VariableDefinition): CoercionResult | null {
  if (definition.defaultValue === null) return null;
  if (definition.type === 'json') {
    try {
      return { ok: true, value: JSON.parse(definition.defaultValue) as unknown };
    } catch {
      return { ok: false, message: 'default is not valid JSON' };
    }
  }
  return coerceValue(definition, definition.defaultValue);
}

export interface ResolvedValues {
  values: Record<string, unknown>;
  errors: TemplateIssue[];
}

/**
 * Apply definitions to raw input: coerce types, fill defaults, report missing required values.
 * Input keys without a definition are ignored (they cannot reach the template).
 */
export function resolveValues(
  definitions: readonly VariableDefinition[],
  input: Record<string, unknown>,
): ResolvedValues {
  const values: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  const errors: TemplateIssue[] = [];
  for (const definition of definitions) {
    const raw = Object.hasOwn(input, definition.name) ? input[definition.name] : undefined;
    const missing = raw === undefined || raw === null || raw === '';
    if (missing) {
      const fallback = parseDefault(definition);
      if (fallback?.ok) values[definition.name] = fallback.value;
      else if (fallback && !fallback.ok)
        errors.push({
          message: `${definition.name}: ${fallback.message}`,
          line: 0,
          column: 0,
          variable: definition.name,
        });
      else if (definition.required)
        errors.push({
          message: `${definition.name} is required`,
          line: 0,
          column: 0,
          variable: definition.name,
        });
      continue;
    }
    const coerced = coerceValue(definition, raw);
    if (coerced.ok) values[definition.name] = coerced.value;
    else
      errors.push({
        message: `${definition.name} ${coerced.message}`,
        line: 0,
        column: 0,
        variable: definition.name,
      });
  }
  return { values, errors };
}

export interface VariableAnalysis {
  /** Definitions for every variable the templates use: existing ones kept, new ones inferred. */
  definitions: VariableDefinition[];
  /** Mismatches between the templates and the definitions. */
  warnings: TemplateIssue[];
  errors: TemplateIssue[];
}

function inferType(uses: ExpressionNode[]): VariableType {
  if (uses.some((use) => use.path.length > 1 || use.filters.some((f) => f.name === 'json'))) return 'json';
  const defaults = uses.flatMap((use) => use.filters.filter((f) => f.name === 'default').map((f) => f.arg));
  if (defaults.length > 0 && defaults.every((d) => typeof d === 'number')) return 'number';
  if (defaults.length > 0 && defaults.every((d) => typeof d === 'boolean')) return 'boolean';
  return 'string';
}

/** Expressions grouped by root variable, in order of first use. */
export function variableUses(parsed: readonly ParsedTemplate[]): Map<string, ExpressionNode[]> {
  const uses = new Map<string, ExpressionNode[]>();
  for (const template of parsed) {
    for (const node of template.nodes) {
      if (node.kind !== 'expr') continue;
      const root = String(node.path[0]);
      uses.set(root, [...(uses.get(root) ?? []), node]);
    }
  }
  return uses;
}

/**
 * Auto-detect variables (P5-03): keep the user's definitions for variables still in use, infer
 * definitions for new ones, and warn about definitions the templates no longer use or use in a way
 * that does not fit the declared type.
 */
export function analyzeVariables(
  templates: readonly string[],
  existing: readonly VariableDefinition[],
): VariableAnalysis {
  const parsed = templates.map((t) => parseTemplate(t));
  const errors = parsed.flatMap((p) => p.errors);
  const uses = variableUses(parsed);
  const byName = new Map(existing.map((d) => [d.name, d]));
  const warnings: TemplateIssue[] = [];
  const definitions: VariableDefinition[] = [];

  for (const [name, nodes] of uses) {
    const first = nodes[0] as ExpressionNode;
    const current = byName.get(name);
    if (!current) {
      const hasDefault = nodes.some((n) => n.filters.some((f) => f.name === 'default'));
      definitions.push({
        name,
        type: inferType(nodes),
        required: !hasDefault,
        defaultValue: null,
        description: '',
        options: [],
      });
      continue;
    }
    definitions.push(current);
    const nested = nodes.find((n) => n.path.length > 1);
    if (nested && current.type !== 'json') {
      warnings.push({
        message: `${name} is used as an object (${nested.source}) but is declared as ${current.type}; declare it as json`,
        line: nested.line,
        column: nested.column,
        variable: name,
      });
    }
    if (current.type === 'enum' && current.options.length === 0) {
      warnings.push({
        message: `${name} is an enum without options`,
        line: first.line,
        column: first.column,
        variable: name,
      });
    }
    if (current.defaultValue !== null) {
      const parsedDefault = parseDefault(current);
      if (parsedDefault && !parsedDefault.ok) {
        warnings.push({
          message: `${name}: ${parsedDefault.message}`,
          line: first.line,
          column: first.column,
          variable: name,
        });
      }
    }
  }
  for (const definition of existing) {
    if (!uses.has(definition.name)) {
      warnings.push({
        message: `${definition.name} is defined but not used in the template`,
        line: 0,
        column: 0,
        variable: definition.name,
      });
    }
  }
  return { definitions, warnings, errors };
}
