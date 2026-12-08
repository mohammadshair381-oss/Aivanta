// Agent tasks (ADR-039): a one-off instruction carried out by the OpenCode agent runtime, which runs
// in its own container with only its workspace folder mounted. Each task is a run (target type
// `agent_task`), so it uses the existing queue, worker, logs, cancel and run page.
import { z } from 'zod';

/** A path inside the agent's workspace: relative, no drive letter, no leading slash, no `..`. */
export const workspacePathSchema = z
  .string()
  .trim()
  .min(1, 'Enter a path, e.g. Aivanta-Test/hello.txt')
  .max(300)
  .refine(
    (p) => !/^([A-Za-z]:|[\\/])/.test(p),
    'Use a path inside the workspace, e.g. Aivanta-Test/hello.txt',
  )
  .refine((p) => !p.split(/[\\/]+/).includes('..'), 'The path cannot go up a folder (..)')
  .refine((p) => !p.includes('\u0000'), 'The path contains an invalid character')
  .transform((p) => p.replace(/\\/g, '/'));

/**
 * Checked by Aivanta itself, on the workspace folder, after the agent reports it is done: the task
 * only succeeds if this file exists and holds exactly this text (one trailing line break allowed).
 * The file must not exist before the task starts, so an existing file is never overwritten.
 */
export const agentTaskCheckSchema = z.object({
  path: workspacePathSchema,
  content: z.string().max(10_000),
});
export type AgentTaskCheck = z.infer<typeof agentTaskCheckSchema>;

export const createAgentTaskSchema = z.object({
  instruction: z.string().trim().min(1, 'Describe the task').max(4_000),
  check: agentTaskCheckSchema.nullable().default(null),
  timeoutSeconds: z.number().int().min(30).max(3_600).default(600),
});
export type CreateAgentTask = z.input<typeof createAgentTaskSchema>;

/** What Aivanta checks on the host after a folder task (paths relative to the task's folder). */
export const folderCheckSchema = z.object({
  type: z.enum(['file_changed', 'file_exists', 'file_contains']),
  path: workspacePathSchema,
  text: z.string().max(2_000),
});
export type FolderCheck = z.infer<typeof folderCheckSchema>;

/**
 * A folder task (ADR-044): the agent works in this folder, which must be inside the agent folder
 * the worker allows (OPENCODE_WORKSPACE_DIR). It may create and overwrite files there, never
 * delete or rename them; changed files are restored if the run fails.
 */
export const agentFolderRunSchema = z.object({
  path: z.string().min(3).max(1_000),
  steps: z.array(z.string().max(200)).max(10),
  constraints: z.array(z.string().max(200)).max(10),
  checks: z.array(folderCheckSchema).max(3),
});
export type AgentFolderRun = z.infer<typeof agentFolderRunSchema>;

/** What Aivanta checks after a website task: text on the final page, or the agent's report. */
export const websiteCheckSchema = z.object({
  type: z.enum(['page_contains', 'agent_report']),
  text: z.string().max(2_000),
});
export type WebsiteCheck = z.infer<typeof websiteCheckSchema>;

/**
 * A website task (ADR-046): the agent drives a real browser (Playwright MCP) that can reach only
 * this website (and the saved sign-in's domains) through a per-run proxy.
 */
export const agentWebsiteRunSchema = z.object({
  url: z
    .string()
    .max(2_000)
    .refine((u) => /^https?:\/\//i.test(u), 'Must be an http(s) address'),
  /** A saved sign-in (browser session) to start from. */
  sessionId: z
    .string()
    .regex(/^[a-f0-9]{24}$/i)
    .nullable(),
  steps: z.array(z.string().max(200)).max(10),
  constraints: z.array(z.string().max(200)).max(10),
  checks: z.array(websiteCheckSchema).max(3),
});
export type AgentWebsiteRun = z.infer<typeof agentWebsiteRunSchema>;

/** What an agent task run stores as its input. */
export const agentTaskInputSchema = z.object({
  instruction: z.string().min(1).max(4_000),
  check: agentTaskCheckSchema.nullable(),
  /** Set for folder tasks; absent for the older agent tasks (fixed workspace, never overwrite). */
  folder: agentFolderRunSchema.nullish(),
  /** Set for website tasks. */
  website: agentWebsiteRunSchema.nullish(),
});
export type AgentTaskInput = z.infer<typeof agentTaskInputSchema>;
