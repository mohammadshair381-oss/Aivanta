// Live schedule preview (P6-04): the server's description and next 10 fire times, shown in the
// schedule's timezone, updating as the user types.
import type { ScheduleConfig } from '@triggerx/shared';
import { CalendarClockIcon, TriangleAlertIcon } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { describeError } from '@/lib/api/client';
import { useSchedulePreview } from '@/lib/api/trigger-hooks';
import { formatRelative } from '@/lib/format';
import { cn } from '@/lib/utils';

function formatIn(iso: string, timeZone: string) {
  return new Intl.DateTimeFormat(undefined, {
    timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(iso));
}

export function SchedulePreview({ schedule }: { schedule: ScheduleConfig | null }) {
  const debounced = useDebouncedValue(schedule, 300);
  const { data, error, isFetching } = useSchedulePreview(debounced);
  const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  return (
    <section
      aria-labelledby="schedule-preview-title"
      aria-busy={isFetching || undefined}
      className="rounded-lg border bg-muted/30 p-4"
    >
      <h3 id="schedule-preview-title" className="flex items-center gap-2 text-sm font-medium">
        <CalendarClockIcon aria-hidden="true" className="size-4 text-muted-foreground" />
        When it runs
      </h3>
      {!schedule ? (
        <p className="mt-3 text-sm text-muted-foreground">Finish the schedule to see when it runs.</p>
      ) : error ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {describeError(error)}
        </p>
      ) : !data ? (
        <div className="mt-3 space-y-2">
          <Skeleton className="h-5 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      ) : (
        <div className={cn('mt-3 space-y-4 transition-opacity', isFetching && 'opacity-60')}>
          <p className="text-base leading-snug font-medium" data-testid="schedule-description">
            {data.description}
          </p>
          {data.issues.length > 0 ? (
            <ul role="alert" className="space-y-1 text-sm text-destructive">
              {data.issues.map((issue) => (
                <li key={`${issue.field}:${issue.message}`} className="flex gap-2">
                  <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  {issue.message}
                </li>
              ))}
            </ul>
          ) : data.nextFireTimes.length === 0 ? (
            <p className="text-sm text-muted-foreground">This schedule has no upcoming runs.</p>
          ) : (
            <ol aria-label="Next fire times" className="relative space-y-2 border-l pl-4">
              {data.nextFireTimes.map((iso, index) => (
                <li key={iso} className="relative text-sm">
                  <span
                    aria-hidden="true"
                    className={cn(
                      'absolute top-1.5 -left-[21px] size-2.5 rounded-full border-2 border-background',
                      index === 0 ? 'bg-primary' : 'bg-muted-foreground/40',
                    )}
                  />
                  <time dateTime={iso} className={cn('tabular-nums', index === 0 && 'font-medium')}>
                    {formatIn(iso, schedule.timezone)}
                  </time>
                  {index === 0 ? (
                    <span className="ml-2 text-muted-foreground">{formatRelative(iso)}</span>
                  ) : null}
                  {localZone !== schedule.timezone ? (
                    <span className="block text-xs text-muted-foreground">
                      {formatIn(iso, localZone)} your time
                    </span>
                  ) : null}
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </section>
  );
}
