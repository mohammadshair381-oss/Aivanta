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

export const targetTypeSchema = z.enum(['prompt', 'browser_task', 'workflow']);
export type TargetType = z.infer<typeof targetTypeSchema>;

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
