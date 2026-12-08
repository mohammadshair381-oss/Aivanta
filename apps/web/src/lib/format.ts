import type { RunStatus, RunSummary, RunTargetType, TriggerType } from '@aivanta/shared';
import { formatDistanceToNowStrict } from 'date-fns';

export function formatDuration(ms: number | null | undefined): string {
  if (ms == null) return '—';
  if (ms < 1_000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1_000);
  return `${minutes} m ${seconds} s`;
}

/** Format an estimated cost given in micro-USD. Unknown pricing renders as an em dash. */
export function formatCost(microUsd: number | null | undefined): string {
  if (microUsd == null) return '—';
  const usd = microUsd / 1_000_000;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: usd > 0 && usd < 0.01 ? 4 : 2,
    maximumFractionDigits: usd > 0 && usd < 0.01 ? 4 : 2,
  }).format(usd);
}

export function formatNumber(value: number | null | undefined): string {
  return value == null ? '—' : new Intl.NumberFormat('en-US').format(value);
}

export function formatPercent(ratio: number | null | undefined): string {
  return ratio == null ? '—' : `${(ratio * 100).toFixed(ratio === 1 ? 0 : 1)}%`;
}

export function formatRelative(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Math.abs(now.getTime() - date.getTime()) < 5_000) return 'just now';
  return formatDistanceToNowStrict(date, { addSuffix: true });
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'medium',
    hourCycle: 'h23',
  }).format(new Date(iso));
}

export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
  queued: 'Queued',
  running: 'Running',
  retry_scheduled: 'Retry scheduled',
  succeeded: 'Succeeded',
  failed: 'Failed',
  timed_out: 'Timed out',
  cancelled: 'Cancelled',
};

export const TRIGGER_TYPE_LABELS: Record<TriggerType, string> = {
  manual: 'By hand',
  schedule: 'Schedule',
  webhook: 'Web address',
  event: 'After another trigger',
};

/** The kind of trigger in plain words; a schedule that runs a single time is "Once". */
export const triggerTypeLabel = (t: { type: TriggerType; scheduleKind?: string | null }) =>
  t.type === 'schedule' && t.scheduleKind === 'once' ? 'Once' : TRIGGER_TYPE_LABELS[t.type];

/** What started a run. */
export const RUN_SOURCE_LABELS: Record<RunSummary['source'], string> = {
  manual: 'Run now',
  schedule: 'Schedule',
  webhook: 'Web address',
  event: 'Previous run',
};

export const TARGET_TYPE_LABELS: Record<RunTargetType, string> = {
  prompt: 'Prompt',
  browser_task: 'Browser task',
  workflow: 'Workflow',
  social_post: 'Automation',
  agent_task: 'Agent task',
};

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : '')).toUpperCase() || '?';
}
