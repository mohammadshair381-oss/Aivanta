// JSON output validation (P5-08). Model output that should be JSON is parsed and checked against
// the prompt's JSON Schema; the result lists every problem with its location.
import { Ajv, type ErrorObject, type ValidateFunction } from 'ajv';

export interface JsonValidationIssue {
  /** JSON Pointer to the offending value ("" is the whole document). */
  path: string;
  message: string;
}

export interface JsonValidationResult {
  valid: boolean;
  /** The parsed value, when the text was valid JSON. */
  value?: unknown;
  errors: JsonValidationIssue[];
}

const MAX_SCHEMA_BYTES = 100_000;
const MAX_CACHED = 200;

// One instance: compiled validators are cached by schema text. `strict: false` accepts the schema
// dialects providers use (e.g. extra keywords such as "title" or "examples").
const ajv = new Ajv({ allErrors: true, strict: false });
const cache = new Map<string, ValidateFunction>();

function toIssues(errors: ErrorObject[] | null | undefined): JsonValidationIssue[] {
  return (errors ?? []).slice(0, 50).map((error) => ({
    path: error.instancePath,
    message:
      error.keyword === 'additionalProperties'
        ? `unexpected property "${String((error.params as { additionalProperty?: unknown }).additionalProperty)}"`
        : (error.message ?? 'is invalid'),
  }));
}

function compile(schema: Record<string, unknown>): ValidateFunction | JsonValidationIssue[] {
  const key = JSON.stringify(schema);
  if (key.length > MAX_SCHEMA_BYTES) return [{ path: '', message: 'The JSON Schema is too large' }];
  const cached = cache.get(key);
  if (cached) return cached;
  try {
    const validate = ajv.compile(schema);
    if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value as string);
    cache.set(key, validate);
    return validate;
  } catch (error) {
    return [
      { path: '', message: `Invalid JSON Schema: ${error instanceof Error ? error.message : String(error)}` },
    ];
  }
}

/** Check that a schema itself is usable (called when a prompt is saved). */
export function checkJsonSchema(schema: Record<string, unknown>): JsonValidationIssue[] {
  const compiled = compile(schema);
  return Array.isArray(compiled) ? compiled : [];
}

/** Strip a Markdown code fence some models wrap around JSON. */
export function extractJsonText(text: string): string {
  const fenced = /^\s*```(?:json)?\s*\n([\s\S]*?)\n?```\s*$/i.exec(text);
  return (fenced?.[1] ?? text).trim();
}

/** Parse model output as JSON and validate it against the schema (when one is given). */
export function validateJsonOutput(
  text: string,
  schema: Record<string, unknown> | null,
): JsonValidationResult {
  let value: unknown;
  try {
    value = JSON.parse(extractJsonText(text)) as unknown;
  } catch (error) {
    return {
      valid: false,
      errors: [
        {
          path: '',
          message: `Output is not valid JSON (${error instanceof Error ? error.message : 'parse error'})`,
        },
      ],
    };
  }
  if (!schema) return { valid: true, value, errors: [] };
  const compiled = compile(schema);
  if (Array.isArray(compiled)) return { valid: false, value, errors: compiled };
  const valid = compiled(value);
  return { valid, value, errors: valid ? [] : toIssues(compiled.errors) };
}
