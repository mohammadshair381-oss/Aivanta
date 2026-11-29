// Upcoming runs (P7-12): every schedule slot in the next 7 days, grouped by day in the viewer's
// timezone, with the scheduler's health so an empty week is never mistaken for a stopped worker.
import type { SchedulerStatus, UpcomingFire } from '@triggerx/shared';
import { CalendarClockIcon, TriangleAlertIcon } from 'lucide-react';
import { Link } from 'react-router';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/common/states';
import { Button } from '@/components/ui/button';
import { useSchedulerStatus, useUpcomingFires } from '@/lib/api/trigger-hooks';
import { formatRelative } from '@/lib/format';
import { cn } from '@/lib/utils';

const DAYS = 7;

function dayLabel(date: Date, now: Date): string {
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((start(date) - start(now)) / 86_400_000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  return new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' }).format(date);
}

function groupByDay(items: UpcomingFire[]): Array<{ label: string; items: UpcomingFire[] }> {
  const now = new Date();
  const groups = new Map<string, UpcomingFire[]>();
  for (const item of items) {
    const label = dayLabel(new Date(item.at), now);
    groups.set(label, [...(groups.get(label) ?? []), item]);
  }
  return [...groups].map(([label, list]) => ({ label, items: list }));
}

export function SchedulerHealth({ status }: { status: SchedulerStatus | undefined }) {
  if (!status) return null;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium',
        status.healthy
          ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
          : 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
      )}
      title={status.lastTickAt ? `Last check ${formatRelative(status.lastTickAt)}` : undefined}
    >
      <span
        aria-hidden="true"
        className={cn('size-1.5 rounded-full', status.healthy ? 'bg-emerald-600' : 'bg-amber-600')}
      />
      {status.healthy ? 'Scheduler running' : 'Scheduler not running'}
    </span>
  );
}

export function UpcomingPage() {
  const upcoming = useUpcomingFires(DAYS);
  const scheduler = useSchedulerStatus();
  const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });

  return (
    <>
      <PageHeader
        title="Upcoming runs"
        description={`Every scheduled run in the next ${DAYS} days, in your timezone.`}
        actions={<SchedulerHealth status={scheduler.data} />}
      />
      {scheduler.data && !scheduler.data.healthy ? (
        <div
          role="alert"
          className="flex gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm"
        >
          <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-600" />
          <div className="space-y-1">
            <p className="font-medium">Schedules are not firing</p>
            <p className="text-muted-foreground">
              {scheduler.data.lastTickAt
                ? `The worker last checked schedules ${formatRelative(scheduler.data.lastTickAt)}.`
                : 'No worker has checked schedules yet.'}{' '}
              Start the worker (for example with <code className="font-mono">pnpm dev:worker</code>); missed
              runs are then handled by each trigger’s missed-run setting.
            </p>
          </div>
        </div>
      ) : null}
      {upcoming.error ? (
        <ErrorState
          title="Could not load upcoming runs"
          error={upcoming.error}
          onRetry={() => void upcoming.refetch()}
        />
      ) : !upcoming.data ? (
        <TableSkeleton rows={6} columns={3} />
      ) : upcoming.data.items.length === 0 ? (
        <EmptyState
          icon={CalendarClockIcon}
          title={`Nothing scheduled in the next ${DAYS} days`}
          description="Schedule triggers that are on appear here."
          action={
            <Button asChild>
              <Link to="/triggers/new">New trigger</Link>
            </Button>
          }
        />
      ) : (
        <div className="space-y-6">
          {groupByDay(upcoming.data.items).map((group) => (
            <section key={group.label} aria-labelledby={`day-${group.label}`} className="space-y-2">
              <h2 id={`day-${group.label}`} className="text-sm font-semibold">
                {group.label}
                <span className="ml-2 font-normal text-muted-foreground">
                  {group.items.length} run{group.items.length === 1 ? '' : 's'}
                </span>
              </h2>
              <ol className="divide-y rounded-lg border">
                {group.items.map((item) => (
                  <li
                    key={`${item.triggerId}-${item.at}`}
                    className="grid grid-cols-[4rem_minmax(0,1fr)] gap-x-3 px-3 py-2 text-sm sm:grid-cols-[4rem_minmax(0,1fr)_minmax(0,1fr)]"
                  >
                    <time dateTime={item.at} className="tabular-nums text-muted-foreground">
                      {time.format(new Date(item.at))}
                    </time>
                    <Link
                      to={`/triggers/${item.triggerId}`}
                      className="truncate font-medium underline-offset-4 hover:underline"
                    >
                      {item.triggerName}
                    </Link>
                    <span className="col-start-2 truncate text-xs text-muted-foreground sm:col-start-auto sm:text-sm">
                      {item.targetName}
                    </span>
                  </li>
                ))}
              </ol>
            </section>
          ))}
          {upcoming.data.truncated ? (
            <p className="text-sm text-muted-foreground">Showing the first 500 runs.</p>
          ) : null}
        </div>
      )}
    </>
  );
}

export { UpcomingPage as Component };
