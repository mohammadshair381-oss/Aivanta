// The editor's form model: text-friendly fields (numbers and the JSON Schema as strings) converted
// to and from the API's prompt snapshot.
import {
  type PromptDetail,
  type PromptSnapshot,
  type PromptVariable,
  outputFormatSchema,
  promptVariableSchema,
} from '@triggerx/shared';
import { z } from 'zod';

const optionalNumber = (label: string, max: number, integer = false) =>
  z
    .string()
    .trim()
    .refine(
      (v) => {
        if (v === '') return true;
        const n = Number(v);
        return Number.isFinite(n) && n >= (integer ? 1 : 0) && n <= max && (!integer || Number.isInteger(n));
      },
      `${label}: ${integer ? 'a whole number from 1' : 'a number from 0'} to ${max.toLocaleString('en')}`,
    );

export const promptFormSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(100, 'At most 100 characters'),
    description: z.string().max(500, 'At most 500 characters'),
    tagsText: z.string().max(1000),
    systemPrompt: z.string().max(50_000),
    template: z.string().trim().min(1, 'The template cannot be empty').max(50_000),
    // options is required here (the API schema defaults it), so form input and output types match.
    variables: z.array(
      promptVariableSchema.extend({ options: z.array(z.string().min(1).max(200)).max(100) }),
    ),
    connectionId: z.string(),
    model: z.string().trim().max(200),
    temperature: optionalNumber('Temperature', 2),
    maxTokens: optionalNumber('Max tokens', 1_000_000, true),
    topP: optionalNumber('Top P', 1),
    outputFormat: outputFormatSchema,
    jsonSchemaText: z.string().max(100_000),
  })
  .superRefine((values, ctx) => {
    const tags = parseTags(values.tagsText);
    if (tags.length > 20) ctx.addIssue({ code: 'custom', path: ['tagsText'], message: 'At most 20 tags' });
    if (tags.some((t) => t.length > 40))
      ctx.addIssue({ code: 'custom', path: ['tagsText'], message: 'Tags are at most 40 characters' });
    if (values.outputFormat === 'json' && values.jsonSchemaText.trim()) {
      const parsed = parseJsonObject(values.jsonSchemaText);
      if (parsed === null)
        ctx.addIssue({
          code: 'custom',
          path: ['jsonSchemaText'],
          message: 'Enter a JSON object (or leave empty)',
        });
    }
    values.variables.forEach((v, index) => {
      if (v.type === 'enum' && v.options.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['variables', index, 'options'],
          message: `${v.name}: add at least one option`,
        });
      }
    });
  });

export type PromptFormValues = z.infer<typeof promptFormSchema>;

export const parseTags = (text: string) => [
  ...new Set(
    text
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean),
  ),
];

export function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text) as unknown;
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Select value for "no connection" (Radix Select items cannot use an empty value). */
export const NO_CONNECTION = '__none__';

const num = (v: string) => (v.trim() === '' ? null : Number(v));
const str = (v: number | null) => (v === null ? '' : String(v));

export const EMPTY_PROMPT_FORM: PromptFormValues = {
  name: '',
  description: '',
  tagsText: '',
  systemPrompt: '',
  template: 'Summarise the following for {{ audience }}:\n\n{{ input }}',
  variables: [
    {
      name: 'audience',
      type: 'string',
      required: false,
      defaultValue: 'the team',
      description: 'Who reads it',
      options: [],
    },
    {
      name: 'input',
      type: 'string',
      required: true,
      defaultValue: null,
      description: 'Text to summarise',
      options: [],
    },
  ],
  connectionId: '',
  model: '',
  temperature: '',
  maxTokens: '',
  topP: '',
  outputFormat: 'markdown',
  jsonSchemaText: '',
};

export function formFromSnapshot(snapshot: PromptSnapshot): PromptFormValues {
  const { settings } = snapshot;
  return {
    name: snapshot.name,
    description: snapshot.description,
    tagsText: snapshot.tags.join(', '),
    systemPrompt: snapshot.systemPrompt,
    template: snapshot.template,
    variables: snapshot.variables,
    connectionId: settings.connectionId ?? '',
    model: settings.model ?? '',
    temperature: str(settings.temperature),
    maxTokens: str(settings.maxTokens),
    topP: str(settings.topP),
    outputFormat: settings.outputFormat,
    jsonSchemaText: settings.jsonSchema ? JSON.stringify(settings.jsonSchema, null, 2) : '',
  };
}

export const formFromDetail = (detail: PromptDetail): PromptFormValues => formFromSnapshot(detail);

export function snapshotFromForm(values: PromptFormValues): PromptSnapshot {
  const json =
    values.outputFormat === 'json' && values.jsonSchemaText.trim()
      ? parseJsonObject(values.jsonSchemaText)
      : null;
  return {
    name: values.name.trim(),
    description: values.description.trim(),
    tags: parseTags(values.tagsText),
    systemPrompt: values.systemPrompt,
    template: values.template,
    variables: values.variables.map((v): PromptVariable => ({
      ...v,
      options: v.type === 'enum' ? v.options : [],
    })),
    settings: {
      connectionId: values.connectionId && values.connectionId !== NO_CONNECTION ? values.connectionId : null,
      model: values.model.trim() || null,
      temperature: num(values.temperature),
      maxTokens: num(values.maxTokens),
      topP: num(values.topP),
      outputFormat: values.outputFormat,
      jsonSchema: json,
    },
  };
}
