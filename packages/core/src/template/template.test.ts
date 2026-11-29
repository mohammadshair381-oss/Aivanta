import { describe, expect, it } from 'vitest';
import { parseTemplate } from './parse';
import { renderPrompt, renderTemplate } from './render';
import { type VariableDefinition, analyzeVariables, coerceValue, resolveValues } from './variables';

const def = (name: string, overrides: Partial<VariableDefinition> = {}): VariableDefinition => ({
  name,
  type: 'string',
  required: true,
  defaultValue: null,
  description: '',
  options: [],
  ...overrides,
});

describe('template parsing', () => {
  it('parses text, paths and filters with positions', () => {
    const parsed = parseTemplate('Hi {{ user.name | upper }}!\n{{items[1]}}');
    expect(parsed.errors).toEqual([]);
    const exprs = parsed.nodes.filter((n) => n.kind === 'expr');
    expect(exprs.map((n) => n.kind === 'expr' && n.path)).toEqual([
      ['user', 'name'],
      ['items', 1],
    ]);
    expect(exprs[1]).toMatchObject({ line: 2, column: 1 });
  });

  it('reports syntax errors with line and column', () => {
    expect(parseTemplate('a\n  {{ name ').errors[0]).toMatchObject({
      line: 2,
      column: 3,
      message: expect.stringMatching(/Unclosed/),
    });
    expect(parseTemplate('{{ }}').errors[0]?.message).toMatch(/Missing variable name/);
    expect(parseTemplate('{{ 1abc }}').errors[0]?.message).toMatch(/not a valid variable path/);
    expect(parseTemplate('{{ a..b }}').errors[0]?.message).toMatch(/not a valid variable path/);
    expect(parseTemplate('{{ a | shout }}').errors[0]?.message).toMatch(/Unknown filter "shout"/);
    expect(parseTemplate('{{ a | upper("x") }}').errors[0]?.message).toMatch(/takes no arguments/);
    expect(parseTemplate('{{ a | default }}').errors[0]?.message).toMatch(/needs a value/);
    expect(parseTemplate('{{ a | default(nope) }}').errors[0]?.message).toMatch(/not a string, number/);
  });

  it('supports escaping and literal pipes inside quoted defaults', () => {
    expect(renderTemplate('\\{{ not a var }}', {}).text).toBe('{{ not a var }}');
    expect(renderTemplate('{{ x | default("a|b") }}', {}).text).toBe('a|b');
    expect(renderTemplate('{{ x | default(\'say "hi"\\n\') }}', {}).text).toBe('say "hi"\n');
  });
});

describe('rendering', () => {
  it('interpolates values, dotted paths and indexes', () => {
    const out = renderTemplate('{{ a }} {{ o.b.c }} {{ list[0].name }} {{ n }} {{ flag }}', {
      a: 'x',
      o: { b: { c: 'deep' } },
      list: [{ name: 'first' }],
      n: 3,
      flag: false,
    });
    expect(out).toEqual({ text: 'x deep first 3 false', errors: [] });
  });

  it('applies the fixed filter set', () => {
    const out = renderTemplate(
      '{{ s | trim | upper }}|{{ s | lower }}|{{ o | json }}|{{ missing | default(42) }}|{{ empty | default("none") }}',
      {
        s: '  MiXed ',
        o: { a: [1, 2] },
        empty: '',
      },
    );
    expect(out.text).toBe('MIXED|  mixed |{"a":[1,2]}|42|none');
  });

  it('serializes objects as JSON and renders missing values as empty text', () => {
    expect(renderTemplate('[{{ o }}][{{ nothing }}][{{ o.nope }}]', { o: { a: 1 } }).text).toBe(
      '[{"a":1}][][]',
    );
  });

  it('treats undeclared variables as errors when definitions are given', () => {
    const out = renderTemplate(
      '{{ known }} {{ stranger }}',
      { known: 'k', stranger: 's' },
      { definitions: [def('known')] },
    );
    expect(out.text).toBe('k ');
    expect(out.errors).toEqual([
      expect.objectContaining({ message: 'Unknown variable "stranger"', variable: 'stranger' }),
    ]);
  });

  it('reports missing required values and type errors', () => {
    const definitions = [
      def('name'),
      def('count', { type: 'number' }),
      def('mode', { type: 'enum', options: ['a', 'b'] }),
    ];
    const out = renderTemplate('{{name}} {{count}} {{mode}}', { count: 'many', mode: 'c' }, { definitions });
    expect(out.errors.map((e) => e.message)).toEqual([
      'name is required',
      'count must be a number',
      'mode must be one of: a, b',
    ]);
  });

  it('renders system prompt and template together', () => {
    const result = renderPrompt(
      {
        systemPrompt: 'You write for {{ audience }}.',
        template: 'Summarise: {{ text }}',
        variables: [def('audience', { required: false, defaultValue: 'everyone' }), def('text')],
      },
      { text: 'News' },
    );
    expect(result).toEqual({ system: 'You write for everyone.', user: 'Summarise: News', errors: [] });
  });
});

describe('template safety (P5-02)', () => {
  it('rejects prototype paths at parse time', () => {
    for (const source of [
      '{{ __proto__ }}',
      '{{ a.__proto__.x }}',
      '{{ a.constructor.name }}',
      '{{ a.prototype }}',
    ]) {
      expect(parseTemplate(source).errors[0]?.message, source).toMatch(/cannot be used in a variable path/);
    }
  });

  it('never reads inherited or non-plain properties', () => {
    class Secretive {
      secret = 'own field on a class instance';
      get computed() {
        return 'getter';
      }
    }
    const values = { obj: {}, arr: [1], inst: new Secretive(), fn: () => 'called', date: new Date(0) };
    const out = renderTemplate(
      '[{{ obj.toString }}][{{ obj.hasOwnProperty }}][{{ arr.length }}][{{ inst.secret }}][{{ inst.computed }}][{{ fn }}][{{ date.getTime }}]',
      values,
    );
    expect(out.text).toBe('[][][][][][][]');
  });

  it('does not pollute prototypes through input', () => {
    const payload = JSON.parse(
      '{"__proto__": {"polluted": "yes"}, "constructor": {"prototype": {"polluted": "yes"}}}',
    ) as Record<string, unknown>;
    renderTemplate('{{ polluted | default("clean") }}', payload);
    resolveValues([def('x', { type: 'json' })], { x: payload });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(renderTemplate('{{ polluted | default("clean") }}', payload).text).toBe('clean');
  });

  it('does not execute code-like input', () => {
    const out = renderTemplate('{{ x }}', { x: '{{ y }} ${process.exit(1)} <script>alert(1)</script>' });
    expect(out.text).toBe('{{ y }} ${process.exit(1)} <script>alert(1)</script>');
    expect(parseTemplate('{{ process.exit(1) }}').errors[0]?.message).toMatch(/not a valid variable path/);
    expect(parseTemplate('{{ a; b }}').errors).toHaveLength(1);
  });

  it('limits template size', () => {
    expect(parseTemplate('x'.repeat(50_001)).errors[0]?.message).toMatch(/limited to 50,000/);
  });
});

describe('variable analysis (P5-03)', () => {
  it('infers definitions from usage', () => {
    const { definitions, warnings } = analyzeVariables(
      [
        '{{ topic }} {{ customer.name }} {{ limit | default(5) }} {{ verbose | default(false) }} {{ data | json }}',
      ],
      [],
    );
    expect(definitions.map((d) => [d.name, d.type, d.required])).toEqual([
      ['topic', 'string', true],
      ['customer', 'json', true],
      ['limit', 'number', false],
      ['verbose', 'boolean', false],
      ['data', 'json', true],
    ]);
    expect(warnings).toEqual([]);
  });

  it('keeps existing definitions and warns about mismatches', () => {
    const { definitions, warnings } = analyzeVariables(
      ['{{ customer.name }} {{ mode }}', 'System {{ tone }}'],
      [
        def('customer'),
        def('mode', { type: 'enum' }),
        def('unused'),
        def('tone', { type: 'number', defaultValue: 'loud' }),
      ],
    );
    expect(definitions.map((d) => d.name)).toEqual(['customer', 'mode', 'tone']);
    expect(warnings.map((w) => w.message)).toEqual([
      'customer is used as an object (customer.name) but is declared as string; declare it as json',
      'mode is an enum without options',
      'tone: must be a number',
      'unused is defined but not used in the template',
    ]);
  });

  it('coerces form input to declared types', () => {
    expect(coerceValue({ type: 'number', options: [] }, '2.5')).toEqual({ ok: true, value: 2.5 });
    expect(coerceValue({ type: 'boolean', options: [] }, 'true')).toEqual({ ok: true, value: true });
    expect(coerceValue({ type: 'string', options: [] }, { a: 1 }).ok).toBe(false);
    expect(
      resolveValues([def('j', { type: 'json', defaultValue: '{"a":1}', required: false })], {}).values.j,
    ).toEqual({ a: 1 });
    expect(
      resolveValues([def('j', { type: 'json', defaultValue: '{bad', required: false })], {}).errors[0]
        ?.message,
    ).toMatch(/not valid JSON/);
  });
});
