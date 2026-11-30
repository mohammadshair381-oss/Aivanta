// Plain-language names and descriptions for alert rule types and channels.
import type { AlertParams, AlertType, Channel } from '@triggerx/shared';
import { formatCost } from '@/lib/format';

export const ALERT_TYPE_INFO: Record<AlertType, { label: string; help: string }> = {
  consecutive_failures: {
    label: 'Repeated failures',
    help: 'A trigger’s most recent runs all failed.',
  },
  failure_rate: { label: 'Failure rate', help: 'Too many runs failed within a time window.' },
  worker_offline: { label: 'Worker offline', help: 'A worker stopped sending heartbeats.' },
  scheduler_lag: { label: 'Scheduler lag', help: 'Schedules fire late, or the scheduler stopped.' },
  queue_backlog: { label: 'Queue backlog', help: 'Jobs pile up or wait too long to start.' },
  dead_letters: { label: 'Dead-lettered runs', help: 'Runs used up every retry.' },
  provider_auth_errors: {
    label: 'Provider sign-in errors',
    help: 'An AI provider rejected its API key or permissions.',
  },
  daily_cost: { label: 'Daily cost', help: 'Today’s estimated spend passed a budget (UTC day).' },
};

export const ALERT_TYPES = Object.keys(ALERT_TYPE_INFO) as AlertType[];

/** Default thresholds when a type is first chosen. */
export const DEFAULT_PARAMS: { [K in AlertType]: Extract<AlertParams, { type: K }> } = {
  consecutive_failures: { type: 'consecutive_failures', count: 3, triggerId: null },
  failure_rate: { type: 'failure_rate', percent: 25, windowMinutes: 60, minRuns: 5 },
  worker_offline: { type: 'worker_offline', minutes: 5 },
  scheduler_lag: { type: 'scheduler_lag', seconds: 30 },
  queue_backlog: { type: 'queue_backlog', depth: 100, oldestMinutes: 15 },
  dead_letters: { type: 'dead_letters', count: 1, windowMinutes: 60 },
  provider_auth_errors: { type: 'provider_auth_errors', windowMinutes: 60 },
  daily_cost: { type: 'daily_cost', budgetMicroUsd: 10_000_000 },
};

/** One sentence: when does this rule fire? */
export function describeCondition(p: AlertParams, triggerName?: (id: string) => string | undefined): string {
  switch (p.type) {
    case 'consecutive_failures':
      return `${p.triggerId ? `“${triggerName?.(p.triggerId) ?? 'The trigger'}”` : 'Any trigger'} fails ${p.count} times in a row`;
    case 'failure_rate':
      return `${p.percent}% or more of runs fail in ${p.windowMinutes} min (at least ${p.minRuns} runs)`;
    case 'worker_offline':
      return `A worker sends no heartbeat for ${p.minutes} min`;
    case 'scheduler_lag':
      return `Schedules run more than ${p.seconds} s late`;
    case 'queue_backlog':
      return `${p.depth} or more jobs wait, or one waits ${p.oldestMinutes} min`;
    case 'dead_letters':
      return `${p.count} or more runs dead-lettered in ${p.windowMinutes} min`;
    case 'provider_auth_errors':
      return `A provider rejects its credentials within ${p.windowMinutes} min`;
    case 'daily_cost':
      return `Spend today reaches ${formatCost(p.budgetMicroUsd)}`;
  }
}

export const CHANNEL_TYPE_LABELS: Record<Channel['config']['type'], string> = {
  in_app: 'In-app',
  webhook: 'Webhook',
  email: 'Email',
};

export const WEBHOOK_FORMAT_LABELS = { slack: 'Slack', discord: 'Discord', generic: 'Generic JSON' } as const;

/** Where a channel sends, without exposing secret path segments of webhook URLs. */
export function channelTarget(channel: Channel): string {
  const c = channel.config;
  if (c.type === 'in_app') return 'The bell in TriggerX';
  if (c.type === 'email') return c.to.join(', ');
  try {
    return `${WEBHOOK_FORMAT_LABELS[c.format]} · ${new URL(c.url).host}`;
  } catch {
    return WEBHOOK_FORMAT_LABELS[c.format];
  }
}
