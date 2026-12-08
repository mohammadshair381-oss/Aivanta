import type { RunStatus } from '@aivanta/shared';
import {
  CircleCheckIcon,
  CircleDashedIcon,
  CircleSlashIcon,
  CircleXIcon,
  ClockAlertIcon,
  LoaderCircleIcon,
  RotateCwIcon,
} from 'lucide-react';
import type { ComponentType } from 'react';
import { RUN_STATUS_LABELS } from '@/lib/format';
import { cn } from '@/lib/utils';

const STYLES: Record<RunStatus, { icon: ComponentType<{ className?: string }>; className: string }> = {
  queued: { icon: CircleDashedIcon, className: 'bg-muted text-muted-foreground' },
  running: { icon: LoaderCircleIcon, className: 'bg-sky-500/15 text-sky-800 dark:text-sky-300' },
  retry_scheduled: { icon: RotateCwIcon, className: 'bg-amber-500/15 text-amber-800 dark:text-amber-300' },
  succeeded: { icon: CircleCheckIcon, className: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300' },
  failed: { icon: CircleXIcon, className: 'bg-red-500/15 text-red-800 dark:text-red-300' },
  timed_out: { icon: ClockAlertIcon, className: 'bg-orange-500/15 text-orange-800 dark:text-orange-300' },
  cancelled: { icon: CircleSlashIcon, className: 'bg-muted text-muted-foreground' },
};

/** Run status with icon + text (never colour alone, for accessibility). */
export function StatusBadge({
  status,
  label,
  className,
}: {
  status: RunStatus;
  /** Overrides the standard wording, e.g. "Completed" for agent tasks. */
  label?: string;
  className?: string;
}) {
  const { icon: Icon, className: tone } = STYLES[status];
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap',
        tone,
        className,
      )}
    >
      <Icon className={cn('size-3.5', status === 'running' && 'animate-spin')} aria-hidden="true" />
      {label ?? RUN_STATUS_LABELS[status]}
    </span>
  );
}

/** Simple on/off pill used for enabled flags. */
export function EnabledBadge({ enabled }: { enabled: boolean }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium',
        enabled
          ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
          : 'bg-muted text-muted-foreground',
      )}
    >
      <span
        className={cn('size-1.5 rounded-full', enabled ? 'bg-emerald-600' : 'bg-muted-foreground')}
        aria-hidden="true"
      />
      {enabled ? 'Enabled' : 'Disabled'}
    </span>
  );
}
