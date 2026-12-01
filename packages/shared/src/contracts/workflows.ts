// Workflows (Phase 10): graph, versions, test runs and per-node run steps.
import { z } from 'zod';
import { idSchema, isoDateTimeSchema, paginatedSchema, tagsSchema } from './common';
import { promptVariableSchema } from './prompts';

export const WORKFLOW_NODE_TYPES = [
  'start',
  'prompt',
  'browser_task',
  'http',
  'transform',
  'condition',
  'switch',
  'for_each',
  'parallel',
  'join',
  'delay',
  'set_variable',
  'notify',
  'end',
] as const;
export const workflowNodeTypeSchema = z.enum(WORKFLOW_NODE_TYPES);
export type WorkflowNodeType = z.infer<typeof workflowNodeTypeSchema>;

/** Node types whose effects leave Aivanta; they may repeat after a crash (P10-05). */
export const SIDE_EFFECT_NODE_TYPES: readonly WorkflowNodeType[] = [
  'prompt',
  'browser_task',
  'http',
  'notify',
];

const nodeId = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lowercase letters, digits and _ (start with a letter)');

export const workflowNodeSchema = z.object({
  id: nodeId,
  type: workflowNodeTypeSchema,
  label: z.string().trim().max(80),
  /** Type-specific settings; checked by the graph validator (P10-04). */
  config: z.record(z.string(), z.unknown()),
  retries: z.number().int().min(0).max(10).default(0),
  timeoutSeconds: z.number().int().min(1).max(3_600).nullable().default(null),
  continueOnError: z.boolean().default(false),
  position: z.object({ x: z.number().finite(), y: z.number().finite() }),
});
export type WorkflowNodeInput = z.input<typeof workflowNodeSchema>;

export const workflowEdgeSchema = z.object({
  id: z.string().min(1).max(120),
  source: nodeId,
  target: nodeId,
  /** next · true/false · case:<value>/default · body/done · branch · error */
  handle: z.string().min(1).max(120),
});

export const workflowContentSchema = z.object({
  nodes: z.array(workflowNodeSchema).min(1).max(200, 'At most 200 nodes'),
  edges: z.array(workflowEdgeSchema).max(400),
  variables: z
    .array(promptVariableSchema.extend({ options: z.array(z.string().min(1).max(200)).max(100) }))
    .max(50),
  /** Whole-workflow limit (P10-06); delays do not count while parked. */
  timeoutSeconds: z.number().int().min(10).max(86_400),
});
export type WorkflowContent = z.infer<typeof workflowContentSchema>;

export const saveWorkflowSchema = workflowContentSchema.extend({
  name: z.string().trim().min(1, 'Name is required').max(100),
  description: z.string().trim().max(500).default(''),
  tags: tagsSchema.default([]),
  baseVersion: z.number().int().min(0),
  note: z.string().trim().max(200).default(''),
});
export type SaveWorkflow = z.input<typeof saveWorkflowSchema>;

export const graphIssueSchema = z.object({ nodeId: z.string().nullable(), message: z.string() });
export type GraphIssueDto = z.infer<typeof graphIssueSchema>;

export const workflowVersionSummarySchema = z.object({
  version: z.number().int().min(1),
  author: z.string(),
  note: z.string(),
  createdAt: isoDateTimeSchema,
});

export const workflowSummarySchema = z.object({
  id: idSchema,
  name: z.string(),
  description: z.string(),
  tags: tagsSchema,
  nodeCount: z.number().int().nonnegative(),
  latestVersion: z.number().int().min(1),
  lastRunStatus: z.string().nullable(),
  archived: z.boolean(),
  updatedAt: isoDateTimeSchema,
});
export type WorkflowSummary = z.infer<typeof workflowSummarySchema>;

export const workflowDetailSchema = workflowSummarySchema.extend({
  ...workflowContentSchema.shape,
  versions: z.array(workflowVersionSummarySchema),
  createdAt: isoDateTimeSchema,
});
export type WorkflowDetail = z.infer<typeof workflowDetailSchema>;
export const workflowListSchema = paginatedSchema(workflowSummarySchema);

export const workflowVersionSchema = workflowContentSchema.extend({
  version: z.number().int().min(1),
  author: z.string(),
  note: z.string(),
  createdAt: isoDateTimeSchema,
});
export type WorkflowVersion = z.infer<typeof workflowVersionSchema>;

/**
 * P10-10: the portable JSON form (export, import, templates). The `kind` value keeps the TriggerX name for compatibility (docs/REBRAND.md):
 * exported files must keep importing.
 */
export const workflowExportSchema = workflowContentSchema.extend({
  kind: z.literal('triggerx.workflow'),
  schemaVersion: z.literal(1),
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).default(''),
  tags: tagsSchema.default([]),
});
export type WorkflowExport = z.infer<typeof workflowExportSchema>;

export const workflowTemplateSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  workflow: workflowExportSchema,
});
export type WorkflowTemplate = z.infer<typeof workflowTemplateSchema>;
export const workflowTemplateListSchema = z.object({ items: z.array(workflowTemplateSchema) });

export const workflowTestRunSchema = z.object({
  input: z.record(z.string(), z.unknown()).default({}),
});

/** Per-node step of a workflow run (P10-09 overlay). */
export const workflowRunStepSchema = z.object({
  /** `<node>` or, inside loops, `<loop>#<index>/<node>`. */
  key: z.string(),
  nodeId: z.string(),
  type: z.string(),
  label: z.string(),
  status: z.enum(['running', 'waiting', 'succeeded', 'failed', 'skipped']),
  exit: z.string().nullable(),
  attempt: z.number().int().min(0),
  startedAt: isoDateTimeSchema.nullable(),
  finishedAt: isoDateTimeSchema.nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  resumeAt: isoDateTimeSchema.nullable(),
  input: z.unknown().nullable(),
  output: z.unknown().nullable(),
  error: z.string().nullable(),
});
export type WorkflowRunStep = z.infer<typeof workflowRunStepSchema>;

/** P10-04: save-time validation result (also used by the builder while editing). */
export const workflowValidationSchema = z.object({ issues: z.array(graphIssueSchema) });
export const validateWorkflowRequestSchema = workflowContentSchema.pick({ nodes: true, edges: true });

/**
 * Admin setting (P10-02): the SMTP server notify nodes send email through. The password is a
 * vault secret referenced by name, so it is stored encrypted and never returned.
 */
export const emailSettingsSchema = z.object({
  host: z.string().trim().max(253),
  port: z.number().int().min(1).max(65_535),
  /** TLS from the start (port 465); otherwise STARTTLS when the server offers it. */
  secure: z.boolean(),
  username: z.string().trim().max(200),
  passwordSecret: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]{1,63}$/, 'Use the name of a secret (Settings → Secrets)')
    .nullable(),
  from: z.string().trim().max(200),
});
export type EmailSettings = z.infer<typeof emailSettingsSchema>;
export const EMAIL_SETTINGS_KEY = 'email';
export const DEFAULT_EMAIL_SETTINGS: EmailSettings = {
  host: '',
  port: 587,
  secure: false,
  username: '',
  passwordSecret: null,
  from: '',
};
