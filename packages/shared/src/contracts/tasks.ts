// Tasks: the one creation experience (design 2026-12-05-simplified-automations, increment 1).
// A user gives three things — Name, Instruction, Target — and Aivanta plans the rest with the AI
// connection assigned to the workspace, then checks the plan with fixed rules (packages/core).
import { z } from 'zod';
import { isoDateTimeSchema } from './common';
import { runStatusSchema } from './enums';
/** A MongoDB ObjectId as 24 hex characters. */
const objectIdSchema = z.string().regex(/^[a-f0-9]{24}$/i, 'Not a valid ID');

const httpUrl = z
  .string()
  .trim()
  .max(2_000)
  .url()
  .refine((value) => /^https?:\/\//i.test(value), 'Must be an http(s) address');

/** Where the task acts, or where its result goes. The only technical choice the form asks for. */
export const taskTargetSchema = z.discriminatedUnion('kind', [
  /** A folder on the owner's PC, worked on by the OpenCode agent (admins only). */
  z.object({ kind: z.literal('folder'), path: z.string().trim().min(3).max(1_000) }),
  /** A website, operated by the agent in a real browser (admins only). */
  z.object({ kind: z.literal('website'), url: httpUrl, sessionId: objectIdSchema.nullish() }),
  /** A connected Facebook Page. */
  z.object({ kind: z.literal('facebook_page'), accountId: objectIdSchema }),
  /** A web address (API) that receives the result. */
  z.object({ kind: z.literal('webhook'), url: httpUrl }),
  /** An email with the result (the SMTP server in Settings). */
  z.object({ kind: z.literal('email'), to: z.string().trim().email().max(320) }),
  /** Just show the result in Aivanta. */
  z.object({ kind: z.literal('show_me') }),
]);
export type TaskTarget = z.infer<typeof taskTargetSchema>;
export type TaskTargetKind = TaskTarget['kind'];

/** The three inputs. */
export const taskDraftSchema = z.object({
  name: z.string().trim().min(1, 'Give the task a name').max(100),
  instruction: z.string().trim().min(1, 'Describe what Aivanta should do').max(4_000),
  target: taskTargetSchema,
});
export type TaskDraft = z.infer<typeof taskDraftSchema>;

export const TASK_ENGINES = ['agent_folder', 'agent_website', 'answer', 'social_post'] as const;
export const taskEngineSchema = z.enum(TASK_ENGINES);
export type TaskEngine = z.infer<typeof taskEngineSchema>;

export const TIMING_KINDS = ['none', 'once', 'weekly', 'interval', 'cron'] as const;
export const VERIFICATION_TYPES = [
  'file_changed',
  'file_exists',
  'file_contains',
  'page_contains',
  'agent_report',
] as const;

/**
 * What the AI returns. Deliberately flat (no unions), so every provider's JSON-schema dialect
 * accepts it (design §5.2); empty strings and 0 mean "not set".
 */
export const taskPlanSchema = z.object({
  summary: z.string().trim().min(1).max(300),
  engine: taskEngineSchema,
  steps: z.array(z.string().trim().max(200)).max(10),
  constraints: z.array(z.string().trim().max(200)).max(10),
  timing_kind: z.enum(TIMING_KINDS),
  timing_phrase: z.string().max(200),
  timing_weekdays: z.array(z.number().int().min(1).max(7)).max(7),
  timing_time: z.string().max(5),
  timing_interval_seconds: z.number().int().min(0),
  timing_cron: z.string().max(120),
  timing_run_at: z.string().max(40),
  verification: z
    .array(
      z.object({
        type: z.enum(VERIFICATION_TYPES),
        path: z.string().max(300),
        text: z.string().max(2_000),
        url: z.string().max(2_000),
      }),
    )
    .max(3),
  clarification: z.string().max(300),
});
export type TaskPlan = z.infer<typeof taskPlanSchema>;

/** What the planner answers: a checked plan, or one question when the input is not enough. */
export const taskPlanResultSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('planned'),
    plan: taskPlanSchema,
    /** When it runs, rendered from the checked schedule (never from the AI's own words). */
    timing: z.object({
      kind: z.enum(['now', 'schedule']),
      description: z.string(),
      next: z.array(z.string()),
      /** Set when the AI's timing was dropped, e.g. "No timing found: it runs once, now". */
      note: z.string().nullable(),
    }),
    connection: z.object({ id: z.string(), name: z.string(), model: z.string() }),
    usage: z.object({
      inputTokens: z.number().nullable(),
      outputTokens: z.number().nullable(),
      costMicroUsd: z.number().nullable(),
    }),
  }),
  z.object({
    status: z.literal('clarify'),
    question: z.string(),
    connection: z.object({ id: z.string(), name: z.string(), model: z.string() }),
  }),
]);
export type TaskPlanResult = z.infer<typeof taskPlanResultSchema>;

/** Workspace setting: the AI connection new tasks use (admins; by ID, never by name). */
export const taskSettingsSchema = z.object({ defaultConnectionId: objectIdSchema.nullable() });
export type TaskSettings = z.infer<typeof taskSettingsSchema>;

// ── Saved tasks (increment 2) ─────────────────────────────────────────────────────────────────

/**
 * Save a planned task: the three inputs and the plan the owner confirmed. The server checks the
 * plan again with the same fixed rules (no second AI call), so an edited plan cannot pass them by.
 */
export const taskCreateSchema = taskDraftSchema.extend({ plan: taskPlanSchema });
export type TaskCreate = z.infer<typeof taskCreateSchema>;

export const TASK_STATUSES = ['draft', 'active', 'paused', 'stopped'] as const;
export const taskStatusSchema = z.enum(TASK_STATUSES);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

/** `legacy`: an older trigger, prompt, browser task or workflow, listed so nothing disappears. */
export const taskListEngineSchema = z.enum([...TASK_ENGINES, 'legacy']);

export const taskSummarySchema = z.object({
  id: objectIdSchema,
  name: z.string(),
  engine: taskListEngineSchema,
  /** Whether Aivanta planned it (only planned tasks are run and changed through these routes). */
  planned: z.boolean(),
  status: taskStatusSchema,
  /** "Sends the result to hooks.example.com", "Works in D:\Reports", … */
  targetLabel: z.string(),
  timing: z.object({ kind: z.enum(['now', 'schedule', 'manual']), description: z.string() }),
  nextRunAt: isoDateTimeSchema.nullable(),
  lastRun: z
    .object({ id: objectIdSchema.nullable(), status: runStatusSchema, at: isoDateTimeSchema.nullable() })
    .nullable(),
  updatedAt: isoDateTimeSchema,
});
export type TaskSummary = z.infer<typeof taskSummarySchema>;

export const taskRecentRunSchema = z.object({
  id: objectIdSchema,
  status: runStatusSchema,
  createdAt: isoDateTimeSchema,
  finishedAt: isoDateTimeSchema.nullable(),
  error: z.string().nullable(),
});

export const taskDetailSchema = taskSummarySchema.extend({
  instruction: z.string(),
  target: taskTargetSchema.nullable(),
  plan: taskPlanSchema.nullable(),
  connection: z.object({ id: z.string(), name: z.string(), model: z.string().nullable() }).nullable(),
  recentRuns: z.array(taskRecentRunSchema),
});
export type TaskDetail = z.infer<typeof taskDetailSchema>;

export const taskActionSchema = z.enum(['run', 'pause', 'resume']);
export type TaskAction = z.infer<typeof taskActionSchema>;
