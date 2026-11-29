// Parser for TriggerX prompt templates (P5-02). The language is deliberately tiny and data-only:
//
//   text {{ path }} text {{ path | filter | filter("arg") }}   \{{ is a literal "{{"
//
//   path    := ident ( "." ident | "[" digits "]" )*
//   filter  := name ( "(" literal ")" )?          name ∈ upper, lower, trim, json, default
//   literal := "string" | 'string' | number | true | false | null
//
// There are no expressions, calls, loops or code: a template can only read the variables it is
// given, through own properties of plain objects and arrays.

export const TEMPLATE_FILTERS = ['upper', 'lower', 'trim', 'json', 'default'] as const;
export type TemplateFilterName = (typeof TEMPLATE_FILTERS)[number];

/** Path segments that could reach prototypes are rejected outright. */
export const FORBIDDEN_SEGMENTS: ReadonlySet<string> = new Set(['__proto__', 'prototype', 'constructor']);

export const MAX_TEMPLATE_LENGTH = 50_000;

export type Literal = string | number | boolean | null;

export interface FilterCall {
  name: TemplateFilterName;
  arg?: Literal;
}

export interface TextNode {
  kind: 'text';
  value: string;
}

export interface ExpressionNode {
  kind: 'expr';
  /** Path segments: strings for properties, numbers for array indexes. */
  path: Array<string | number>;
  filters: FilterCall[];
  /** Source text between the braces, for messages. */
  source: string;
  line: number;
  column: number;
}

export type TemplateNode = TextNode | ExpressionNode;

export interface TemplateIssue {
  message: string;
  line: number;
  column: number;
  /** Root variable name, when the issue concerns one. */
  variable?: string;
}

export interface ParsedTemplate {
  nodes: TemplateNode[];
  errors: TemplateIssue[];
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

function position(source: string, offset: number): { line: number; column: number } {
  const before = source.slice(0, offset);
  const lines = before.split('\n');
  return { line: lines.length, column: (lines.at(-1)?.length ?? 0) + 1 };
}

/** Split on `|` outside of quotes. */
function splitPipes(input: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quote: string | null = null;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i] as string;
    if (quote) {
      current += ch;
      if (ch === '\\' && i + 1 < input.length) {
        current += input[i + 1];
        i += 1;
      } else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === '|') {
      parts.push(current);
      current = '';
    } else current += ch;
  }
  parts.push(current);
  return parts;
}

function parseLiteral(raw: string): Literal | Error {
  const text = raw.trim();
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (text === 'null') return null;
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  const quote = text[0];
  if ((quote === '"' || quote === "'") && text.length >= 2 && text.at(-1) === quote) {
    let out = '';
    for (let i = 1; i < text.length - 1; i += 1) {
      const ch = text[i] as string;
      if (ch === '\\') {
        const next = text[i + 1];
        if (next === undefined) return new Error('Unfinished escape in string');
        out += next === 'n' ? '\n' : next === 't' ? '\t' : next;
        i += 1;
      } else if (ch === quote) return new Error('Unexpected quote inside string');
      else out += ch;
    }
    return out;
  }
  return new Error(`"${text}" is not a string, number, true, false or null`);
}

function parsePath(raw: string): Array<string | number> | Error {
  const text = raw.trim();
  if (!text) return new Error('Missing variable name');
  const segments: Array<string | number> = [];
  const re = /\.?([A-Za-z_][A-Za-z0-9_]*)|\[(\d+)\]/y;
  let offset = 0;
  while (offset < text.length) {
    re.lastIndex = offset;
    const match = re.exec(text);
    if (
      !match ||
      (offset === 0 && text.startsWith('.')) ||
      (offset > 0 && match[1] && !text.startsWith('.', offset))
    ) {
      return new Error(`"${text}" is not a valid variable path (use names like customer.name or items[0])`);
    }
    if (match[1] !== undefined) segments.push(match[1]);
    else segments.push(Number(match[2]));
    offset = re.lastIndex;
  }
  if (typeof segments[0] !== 'string') return new Error('A variable path must start with a name');
  for (const segment of segments) {
    if (typeof segment === 'string' && FORBIDDEN_SEGMENTS.has(segment)) {
      return new Error(`"${segment}" cannot be used in a variable path`);
    }
  }
  return segments;
}

function parseFilter(raw: string): FilterCall | Error {
  const text = raw.trim();
  const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*(?:\(([\s\S]*)\))?$/.exec(text);
  if (!match?.[1]) return new Error(`"${text}" is not a valid filter`);
  const name = match[1];
  if (!(TEMPLATE_FILTERS as readonly string[]).includes(name)) {
    return new Error(`Unknown filter "${name}" (available: ${TEMPLATE_FILTERS.join(', ')})`);
  }
  const argText = match[2];
  if (name === 'default') {
    if (argText === undefined || !argText.trim())
      return new Error('The default filter needs a value, e.g. default("none")');
    const arg = parseLiteral(argText);
    return arg instanceof Error ? arg : { name, arg };
  }
  if (argText !== undefined) return new Error(`The ${name} filter takes no arguments`);
  return { name: name as TemplateFilterName };
}

export function parseTemplate(source: string): ParsedTemplate {
  const nodes: TemplateNode[] = [];
  const errors: TemplateIssue[] = [];
  if (source.length > MAX_TEMPLATE_LENGTH) {
    return {
      nodes: [],
      errors: [
        {
          message: `Templates are limited to ${MAX_TEMPLATE_LENGTH.toLocaleString('en')} characters`,
          line: 1,
          column: 1,
        },
      ],
    };
  }
  let text = '';
  let i = 0;
  while (i < source.length) {
    if (source.startsWith('\\{{', i)) {
      text += '{{';
      i += 3;
      continue;
    }
    if (!source.startsWith('{{', i)) {
      text += source[i];
      i += 1;
      continue;
    }
    const close = source.indexOf('}}', i + 2);
    const { line, column } = position(source, i);
    if (close === -1) {
      errors.push({ message: 'Unclosed "{{" (missing "}}")', line, column });
      text += source.slice(i);
      break;
    }
    if (text) nodes.push({ kind: 'text', value: text });
    text = '';
    const inner = source.slice(i + 2, close);
    i = close + 2;
    const [pathPart = '', ...filterParts] = splitPipes(inner);
    const path = parsePath(pathPart);
    if (path instanceof Error) {
      errors.push({ message: path.message, line, column });
      continue;
    }
    const filters: FilterCall[] = [];
    let failed = false;
    for (const part of filterParts) {
      const filter = parseFilter(part);
      if (filter instanceof Error) {
        errors.push({ message: filter.message, line, column, variable: String(path[0]) });
        failed = true;
        break;
      }
      filters.push(filter);
    }
    if (!failed) nodes.push({ kind: 'expr', path, filters, source: inner.trim(), line, column });
  }
  if (text) nodes.push({ kind: 'text', value: text });
  return { nodes, errors };
}

export const isIdentifier = (value: string) => IDENT.test(value);
