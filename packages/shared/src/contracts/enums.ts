import { z } from 'zod';

export const roleSchema = z.enum(['admin', 'editor', 'viewer']);
export type Role = z.infer<typeof roleSchema>;

export const runStatusSchema = z.enum([
  'queued',
  'running',
  'retry_scheduled',
  'succeeded',
  'failed',
  'timed_out',
  'cancelled',
]);
export type RunStatus = z.infer<typeof runStatusSchema>;

export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = ['succeeded', 'failed', 'timed_out', 'cancelled'];

export const triggerTypeSchema = z.enum(['manual', 'schedule', 'webhook', 'event']);
export type TriggerType = z.infer<typeof triggerTypeSchema>;

/**
 * What a trigger starts. `social_post`: a publishing automation (generate a post, then publish it).
 * `agent_task`: an instruction carried out by the OpenCode agent runtime (ADR-039). Triggers with
 * these two targets belong to an automation; the Triggers API cannot create them (ADR-042).
 */
export const targetTypeSchema = z.enum(['prompt', 'browser_task', 'workflow', 'social_post', 'agent_task']);
export type TargetType = z.infer<typeof targetTypeSchema>;

/** What a run executes: the same list as trigger targets (agent tasks can also be submitted directly). */
export const runTargetTypeSchema = targetTypeSchema;
export type RunTargetType = z.infer<typeof runTargetTypeSchema>;

export const providerTypeSchema = z.enum([
  'openai',
  'anthropic',
  'gemini',
  'openrouter',
  'openai_compatible',
  'mock',
]);
export type ProviderType = z.infer<typeof providerTypeSchema>;

export const outputFormatSchema = z.enum(['text', 'markdown', 'json']);
export type OutputFormat = z.infer<typeof outputFormatSchema>;

export const errorCategorySchema = z.enum([
  'auth',
  'permission',
  'rate_limited',
  'quota_exceeded',
  'invalid_request',
  'content_filtered',
  'timeout',
  'provider_unavailable',
  'network',
  'worker_lost',
  'validation',
  'unknown',
]);
export type ErrorCategory = z.infer<typeof errorCategorySchema>;
