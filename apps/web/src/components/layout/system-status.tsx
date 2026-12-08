import { useSidebar } from '@/components/ui/sidebar';
import { useApiReadiness } from '@/lib/api/hooks';
import { useSchedulerStatus } from '@/lib/api/trigger-hooks';
import { cn } from '@/lib/utils';

type Tone = 'pending' | 'ok' | 'degraded' | 'down';

/**
 * Overall status in the sidebar footer. "All systems operational" only when the API is ready
 * (database up, migrations applied, indexes in sync) and a worker is running the scheduler;
 * otherwise it names what is wrong.
 */
export function SystemStatus() {
  const readiness = useApiReadiness();
  const scheduler = useSchedulerStatus();
  const { state } = useSidebar();
  const checks = readiness.data?.checks;
  const [tone, label]: [Tone, string] = readiness.isPending
    ? ['pending', 'Checking status…']
    : readiness.isError || !checks
      ? ['down', 'API unreachable']
      : checks.database === 'down'
        ? ['down', 'Database unreachable']
        : !readiness.data.ready
          ? ['degraded', 'Database setup needed']
          : scheduler.isPending
            ? ['pending', 'Checking the worker…']
            : !scheduler.data?.healthy
              ? ['degraded', 'Worker offline: schedules are not running']
              : ['ok', 'All systems operational'];

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground"
    >
      <span
        aria-hidden="true"
        className={cn(
          'size-2 shrink-0 rounded-full',
          tone === 'ok' && 'bg-emerald-500',
          tone === 'degraded' && 'bg-amber-500',
          tone === 'down' && 'bg-red-500',
          tone === 'pending' && 'bg-muted-foreground',
        )}
      />
      <span className={cn(state === 'collapsed' && 'sr-only')}>{label}</span>
    </div>
  );
}
