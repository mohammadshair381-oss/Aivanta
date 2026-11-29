import { describe, expect, it } from 'vitest';
import { checkJsonSchema, extractJsonText, validateJsonOutput } from './json-schema';

const SCHEMA = {
  type: 'object',
  properties: { city: { type: 'string' }, population: { type: 'integer', minimum: 0 } },
  required: ['city'],
  additionalProperties: false,
};

describe('JSON output validation (P5-08)', () => {
  it('accepts valid output, including fenced JSON', () => {
    expect(validateJsonOutput('{"city":"Paris","population":2100000}', SCHEMA)).toMatchObject({
      valid: true,
      errors: [],
    });
    expect(extractJsonText('```json\n{"city":"Rome"}\n```')).toBe('{"city":"Rome"}');
    expect(validateJsonOutput('```json\n{"city":"Rome"}\n```', SCHEMA).value).toEqual({ city: 'Rome' });
  });

  it('lists every schema violation with its location', () => {
    const result = validateJsonOutput('{"population":-1,"mayor":"x"}', SCHEMA);
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        { path: '', message: "must have required property 'city'" },
        { path: '', message: 'unexpected property "mayor"' },
        { path: '/population', message: 'must be >= 0' },
      ]),
    );
  });

  it('reports invalid JSON and checks plain JSON without a schema', () => {
    expect(validateJsonOutput('Sure! Here you go', SCHEMA).errors[0]?.message).toMatch(/not valid JSON/);
    expect(validateJsonOutput('[1,2]', null)).toMatchObject({ valid: true, value: [1, 2] });
  });

  it('rejects unusable schemas', () => {
    expect(checkJsonSchema(SCHEMA)).toEqual([]);
    expect(checkJsonSchema({ type: 'not-a-type' })[0]?.message).toMatch(/Invalid JSON Schema/);
  });
});
