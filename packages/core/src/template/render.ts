// Safe rendering (P5-02). Values are read only through own properties of plain objects and arrays
// (never prototypes, getters on class instances or functions), and the output is plain text.
import {
  type ExpressionNode,
  type FilterCall,
  type ParsedTemplate,
  type TemplateIssue,
  parseTemplate,
} from './parse';
import { type VariableDefinition, resolveValues } from './variables';

export const MAX_RENDERED_LENGTH = 1_000_000;

const MISSING = Symbol('missing');

function isPlainContainer(value: unknown): value is Record<string, unknown> | unknown[] {
  if (Array.isArray(value)) return true;
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function lookup(values: Record<string, unknown>, path: ReadonlyArray<string | number>): unknown {
  let current: unknown = values;
  for (const segment of path) {
    if (!isPlainContainer(current)) return MISSING;
    if (Array.isArray(current)) {
      if (typeof segment !== 'number' || segment >= current.length) return MISSING;
      current = current[segment];
    } else {
      const key = String(segment);
      if (!Object.hasOwn(current, key)) return MISSING;
      current = current[key];
    }
  }
  return current;
}

function stringify(value: unknown): string {
  if (value === MISSING || value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value) ?? '';
}

function applyFilter(value: unknown, filter: FilterCall): unknown {
  switch (filter.name) {
    case 'default':
      return value === MISSING || value === undefined || value === null || value === '' ? filter.arg : value;
    case 'json':
      return JSON.stringify(value === MISSING ? null : value) ?? 'null';
    case 'upper':
      return stringify(value).toUpperCase();
    case 'lower':
      return stringify(value).toLowerCase();
    case 'trim':
      return stringify(value).trim();
  }
}

export interface RenderResult {
  text: string;
  errors: TemplateIssue[];
}

export interface RenderOptions {
  /**
   * Declared variables. When given, input is coerced to the declared types, defaults apply,
   * missing required values are errors, and any template variable without a definition is an
   * error ("unknown variable").
   */
  definitions?: readonly VariableDefinition[];
}

function renderNodes(
  parsed: ParsedTemplate,
  values: Record<string, unknown>,
  known: ReadonlySet<string> | null,
): RenderResult {
  const errors: TemplateIssue[] = [...parsed.errors];
  let text = '';
  for (const node of parsed.nodes) {
    if (node.kind === 'text') {
      text += node.value;
      continue;
    }
    const expr: ExpressionNode = node;
    const root = String(expr.path[0]);
    if (known && !known.has(root)) {
      errors.push({
        message: `Unknown variable "${root}"`,
        line: expr.line,
        column: expr.column,
        variable: root,
      });
      continue;
    }
    let value = lookup(values, expr.path);
    for (const filter of expr.filters) value = applyFilter(value, filter);
    text += stringify(value);
    if (text.length > MAX_RENDERED_LENGTH) {
      errors.push({ message: 'The rendered prompt is too large', line: expr.line, column: expr.column });
      return { text: text.slice(0, MAX_RENDERED_LENGTH), errors };
    }
  }
  return { text, errors };
}

/** Render a template with input values. Errors are returned, never thrown. */
export function renderTemplate(
  source: string,
  input: Record<string, unknown>,
  options: RenderOptions = {},
): RenderResult {
  const parsed = parseTemplate(source);
  if (!options.definitions) {
    // Copy own properties only into a prototype-free object.
    const values = Object.assign(Object.create(null) as Record<string, unknown>, input);
    return renderNodes(parsed, values, null);
  }
  const resolved = resolveValues(options.definitions, input);
  const known = new Set(options.definitions.map((d) => d.name));
  const rendered = renderNodes(parsed, resolved.values, known);
  return { text: rendered.text, errors: [...rendered.errors, ...resolved.errors] };
}

export interface PromptRender {
  system: string;
  user: string;
  errors: TemplateIssue[];
}

/** Render the system prompt and the template together; value errors are reported once. */
export function renderPrompt(
  content: { systemPrompt: string; template: string; variables: readonly VariableDefinition[] },
  input: Record<string, unknown>,
): PromptRender {
  const resolved = resolveValues(content.variables, input);
  const known = new Set(content.variables.map((d) => d.name));
  const system = renderNodes(parseTemplate(content.systemPrompt), resolved.values, known);
  const user = renderNodes(parseTemplate(content.template), resolved.values, known);
  const tag = (issues: TemplateIssue[], where: string) =>
    issues.map((issue) => ({ ...issue, message: `${where}: ${issue.message}` }));
  return {
    system: system.text,
    user: user.text,
    errors: [...tag(system.errors, 'System prompt'), ...tag(user.errors, 'Template'), ...resolved.errors],
  };
}
