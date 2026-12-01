import { z } from 'zod';
import { idSchema, isoDateTimeSchema, listQuerySchema, paginatedSchema, tagsSchema } from './common';
import { outputFormatSchema, providerTypeSchema } from './enums';
import { providerCallErrorSchema } from './providers';

// ── Variables ────────────────────────────────────────────────────────────────────────────────

export const promptVariableTypeSchema = z.enum(['string', 'number', 'boolean', 'json', 'enum']);
export type PromptVariableType = z.infer<typeof promptVariableTypeSchema>;

export const promptVariableSchema = z.object({
  name: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Use letters, digits and _ (not starting with a digit)')
    .max(64),
  type: promptVariableTypeSchema,
  required: z.boolean(),
  /** Text form of the default; parsed by type (JSON for json). */
  defaultValue: z.string().max(10_000).nullable(),
  description: z.string().max(500),
  /** Allowed values for enum variables. */
  options: z.array(z.string().min(1).max(200)).max(100).default([]),
});
export type PromptVariable = z.infer<typeof promptVariableSchema>;

// ── Model settings and content ───────────────────────────────────────────────────────────────

export const promptSettingsSchema = z.object({
  connectionId: idSchema.nullable(),
  /** Model ID; null uses the connection's default model. */
  model: z.string().trim().max(200).nullable(),
  temperature: z.number().min(0).max(2).nullable(),
  maxTokens: z.number().int().min(1).max(1_000_000).nullable(),
  topP: z.number().min(0).max(1).nullable(),
  outputFormat: outputFormatSchema,
  /** JSON Schema the output must match (JSON output only). */
  jsonSchema: z.record(z.string(), z.unknown()).nullable(),
});
export type PromptSettings = z.infer<typeof promptSettingsSchema>;

export const DEFAULT_PROMPT_SETTINGS: PromptSettings = {
  connectionId: null,
  model: null,
  temperature: null,
  maxTokens: null,
  topP: null,
  outputFormat: 'text',
  jsonSchema: null,
};

/** The versioned part of a prompt. */
export const promptContentSchema = z.object({
  systemPrompt: z.string().max(50_000),
  template: z.string().max(50_000),
  variables: z
    .array(promptVariableSchema)
    .max(100)
    .refine((vars) => new Set(vars.map((v) => v.name)).size === vars.length, 'Variable names must be unique'),
  settings: promptSettingsSchema,
});
export type PromptContent = z.infer<typeof promptContentSchema>;

const nameSchema = z
  .string()
  .trim()
  .min(1, 'Name is required')
  .max(100, 'Name must be at most 100 characters');

/** Name, description and tags are versioned too, so restoring a version restores everything. */
export const promptSnapshotSchema = promptContentSchema.extend({
  name: nameSchema,
  description: z.string().trim().max(500),
  tags: tagsSchema,
});
export type PromptSnapshot = z.infer<typeof promptSnapshotSchema>;

// ── Read models ──────────────────────────────────────────────────────────────────────────────

export const promptConnectionRefSchema = z.object({
  id: idSchema,
  name: z.string(),
  type: providerTypeSchema,
});

export const promptSummarySchema = z.object({
  id: idSchema,
  name: z.string(),
  description: z.string(),
  tags: tagsSchema,
  latestVersion: z.number().int().min(1),
  connection: promptConnectionRefSchema.nullable(),
  model: z.string().nullable(),
  outputFormat: outputFormatSchema,
  archived: z.boolean(),
  updatedAt: isoDateTimeSchema,
});
export type PromptSummary = z.infer<typeof promptSummarySchema>;

export const promptVersionSummarySchema = z.object({
  version: z.number().int().min(1),
  author: z.string(),
  note: z.string(),
  /** Set when this version was created by restoring an older one. */
  restoredFrom: z.number().int().min(1).nullable(),
  createdAt: isoDateTimeSchema,
});
export type PromptVersionSummary = z.infer<typeof promptVersionSummarySchema>;

export const promptVersionSchema = promptVersionSummarySchema.extend({ snapshot: promptSnapshotSchema });
export type PromptVersion = z.infer<typeof promptVersionSchema>;

export const promptDetailSchema = promptSummarySchema.extend({
  systemPrompt: z.string(),
  template: z.string(),
  variables: z.array(promptVariableSchema),
  settings: promptSettingsSchema,
  versions: z.array(promptVersionSummarySchema),
  createdAt: isoDateTimeSchema,
});
export type PromptDetail = z.infer<typeof promptDetailSchema>;

export const promptListSchema = paginatedSchema(promptSummarySchema);

export const promptSortSchema = z.enum(['updated', 'name']);
export const promptListQuerySchema = listQuerySchema.extend({
  tag: z.string().trim().min(1).max(40).optional(),
  archived: z.enum(['false', 'true', 'all']).default('false'),
  sort: promptSortSchema.default('updated'),
});
export type PromptListQuery = z.infer<typeof promptListQuerySchema>;

export const promptTagsSchema = z.object({ tags: z.array(z.string()) });

// ── Writes ───────────────────────────────────────────────────────────────────────────────────

const noteSchema = z.string().trim().max(500);

export const createPromptSchema = promptSnapshotSchema.extend({ note: noteSchema.default('') });
export type CreatePrompt = z.input<typeof createPromptSchema>;

/** Saving always creates a new version; `baseVersion` rejects saves over someone else's newer one. */
export const savePromptVersionSchema = promptSnapshotSchema.extend({
  note: noteSchema.default(''),
  baseVersion: z.number().int().min(1),
});
export type SavePromptVersion = z.input<typeof savePromptVersionSchema>;

export const restorePromptVersionSchema = z.object({
  baseVersion: z.number().int().min(1),
  note: noteSchema.optional(),
});
export type RestorePromptVersion = z.infer<typeof restorePromptVersionSchema>;

export const promptVersionParamsSchema = z.object({
  id: idSchema,
  version: z.coerce.number().int().min(1),
});

// ── Render preview and playground ────────────────────────────────────────────────────────────

export const promptValuesSchema = z.record(z.string(), z.unknown());

export const templateIssueSchema = z.object({
  message: z.string(),
  line: z.number().int(),
  column: z.number().int(),
  variable: z.string().optional(),
});
export type TemplateIssue = z.infer<typeof templateIssueSchema>;

export const renderPreviewRequestSchema = z.object({
  content: promptContentSchema.pick({ systemPrompt: true, template: true, variables: true }),
  values: promptValuesSchema.default({}),
});
export type RenderPreviewRequest = z.input<typeof renderPreviewRequestSchema>;

export const renderPreviewSchema = z.object({
  system: z.string(),
  user: z.string(),
  errors: z.array(templateIssueSchema),
  warnings: z.array(templateIssueSchema),
});
export type RenderPreview = z.infer<typeof renderPreviewSchema>;

/** Runs the editor's current (possibly unsaved) content; `baseVersion` records what it started from. */
export const playgroundRequestSchema = z.object({
  content: promptContentSchema,
  values: promptValuesSchema.default({}),
  baseVersion: z.number().int().min(1).nullable(),
});
export type PlaygroundRequest = z.input<typeof playgroundRequestSchema>;

export const jsonValidationSchema = z.object({
  valid: z.boolean(),
  errors: z.array(z.object({ path: z.string(), message: z.string() })),
});
export type JsonValidation = z.infer<typeof jsonValidationSchema>;

export const playgroundRunSchema = z.object({
  id: idSchema,
  baseVersion: z.number().int().nullable(),
  author: z.string(),
  connection: promptConnectionRefSchema.nullable(),
  model: z.string(),
  values: promptValuesSchema,
  renderedSystem: z.string(),
  renderedUser: z.string(),
  output: z.string(),
  finishReason: z.string().nullable(),
  usage: z.object({ inputTokens: z.number().int().nullable(), outputTokens: z.number().int().nullable() }),
  /** Estimate in integer micro-USD; null when no price is known. */
  costMicroUsd: z.number().int().nullable(),
  latencyMs: z.number().int().nullable(),
  jsonValidation: jsonValidationSchema.nullable(),
  error: providerCallErrorSchema.nullable(),
  createdAt: isoDateTimeSchema,
});
export type PlaygroundRun = z.infer<typeof playgroundRunSchema>;

export const playgroundRunListSchema = z.object({ items: z.array(playgroundRunSchema) });

/** How many playground runs are kept per prompt (P5-07). */
export const PLAYGROUND_HISTORY_LIMIT = 20;

// ── Import / export ──────────────────────────────────────────────────────────────────────────

/** The file format name keeps the TriggerX name for compatibility (docs/REBRAND.md): exported files must keep importing. */
export const PROMPT_EXPORT_FORMAT = 'triggerx.prompts';
export const PROMPT_EXPORT_SCHEMA_VERSION = 1;

/** Connections are matched by name and type on import; IDs do not carry over between installations. */
export const exportedPromptSchema = promptSnapshotSchema.extend({
  settings: promptSettingsSchema.omit({ connectionId: true }).extend({
    connection: z.object({ name: z.string(), type: providerTypeSchema }).nullable(),
  }),
});
export type ExportedPrompt = z.infer<typeof exportedPromptSchema>;

export const promptExportFileSchema = z.object({
  format: z.literal(PROMPT_EXPORT_FORMAT),
  schemaVersion: z.literal(PROMPT_EXPORT_SCHEMA_VERSION),
  exportedAt: isoDateTimeSchema,
  prompts: z.array(exportedPromptSchema).min(1).max(200),
});
export type PromptExportFile = z.infer<typeof promptExportFileSchema>;

export const promptExportQuerySchema = z.object({
  /** Comma-separated prompt IDs; omitted exports every non-archived prompt. */
  ids: z
    .string()
    .optional()
    .transform((value) =>
      value
        ? value
            .split(',')
            .map((id) => id.trim())
            .filter(Boolean)
        : undefined,
    )
    .pipe(z.array(idSchema).max(200).optional()),
});

export const promptImportResultSchema = z.object({
  created: z.array(z.object({ id: idSchema, name: z.string(), renamedFrom: z.string().nullable() })),
  /** Connections referenced by the file that do not exist here (the prompt keeps no connection). */
  unmatchedConnections: z.array(z.string()),
});
export type PromptImportResult = z.infer<typeof promptImportResultSchema>;
