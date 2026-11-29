// Workflows (Phase 10) — list/detail shapes used by the dashboard. Browser tasks: ./browser.ts.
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
