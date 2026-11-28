// Workflows (Phase 10) and browser tasks (Phase 9) — list/detail shapes used by the dashboard.
import { z } from 'zod';
import { idSchema, isoDateTimeSchema, paginatedSchema, tagsSchema } from './common';
import { runStatusSchema } from './enums';

export const workflowNodeTypeSchema = z.enum([
  'start',
  'prompt',
  'browser_task',
  'http_request',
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
]);
export type WorkflowNodeType = z.infer<typeof workflowNodeTypeSchema>;

export const workflowSummarySchema = z.object({
  id: idSchema,
  name: z.string(),
  description: z.string(),
  enabled: z.boolean(),
  version: z.number().int().min(1),
  nodeCount: z.number().int().nonnegative(),
  lastRunStatus: runStatusSchema.nullable(),
  tags: tagsSchema,
  updatedAt: isoDateTimeSchema,
});
export type WorkflowSummary = z.infer<typeof workflowSummarySchema>;

export const workflowDetailSchema = workflowSummarySchema.extend({
  nodes: z.array(z.object({ id: idSchema, type: workflowNodeTypeSchema, label: z.string() })),
  edges: z.array(z.object({ from: idSchema, to: idSchema, label: z.string().nullable() })),
});
export type WorkflowDetail = z.infer<typeof workflowDetailSchema>;

export const workflowListSchema = paginatedSchema(workflowSummarySchema);

export const browserStepTypeSchema = z.enum([
  'goto',
  'click',
  'fill',
  'select',
  'check',
  'press',
  'hover',
  'wait_for',
  'scroll',
  'extract',
  'screenshot',
  'assert',
  'set_variable',
  'for_each_element',
  'ai_extract',
]);
export type BrowserStepType = z.infer<typeof browserStepTypeSchema>;

export const browserStepSchema = z.object({
  id: idSchema,
  type: browserStepTypeSchema,
  label: z.string(),
  selector: z.string().nullable(),
  value: z.string().nullable(),
});
export type BrowserStep = z.infer<typeof browserStepSchema>;

export const browserTaskSummarySchema = z.object({
  id: idSchema,
  name: z.string(),
  description: z.string(),
  startUrl: z.string(),
  stepCount: z.number().int().nonnegative(),
  version: z.number().int().min(1),
  lastRunStatus: runStatusSchema.nullable(),
  tags: tagsSchema,
  updatedAt: isoDateTimeSchema,
});
export type BrowserTaskSummary = z.infer<typeof browserTaskSummarySchema>;

export const browserTaskDetailSchema = browserTaskSummarySchema.extend({
  steps: z.array(browserStepSchema),
  viewport: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }),
  timeoutSeconds: z.number().int().positive(),
  allowedDomains: z.array(z.string()),
});
export type BrowserTaskDetail = z.infer<typeof browserTaskDetailSchema>;

export const browserTaskListSchema = paginatedSchema(browserTaskSummarySchema);
