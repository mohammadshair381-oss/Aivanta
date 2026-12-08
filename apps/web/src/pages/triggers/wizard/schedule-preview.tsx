// Live schedule preview (P6-04): the server's description and the next 10 run times, shown in the
// schedule's timezone (and the reader's own, when different), updating as the user types.
import type { ScheduleConfig } from '@aivanta/shared';
import { CalendarClockIcon, TriangleAlertIcon } from 'lucide-react';
import { DateTile } from '@/components/common/date-tile';
import { Skeleton } from '@/components/ui/skeleton';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { describeError } from '@/lib/api/client';
import { useSchedulePreview } from '@/lib/api/trigger-hooks';
import { formatRelative } from '@/lib/format';
import { cn } from '@/lib/utils';

const timeIn = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat(undefined, {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(iso));

const dateIn = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat(undefined, { timeZone, weekday: 'short', day: 'numeric', month: 'short' }).format(
    new Date(iso),
  );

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
        <p className="mt-3 text-sm text-muted-foreground">Finish the schedule to see when it runs</p>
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
            <p className="text-sm text-muted-foreground">No runs coming up</p>
          ) : (
            <ol aria-label="Next run times" className="space-y-2">
              {data.nextFireTimes.map((iso, index) => (
                <li key={iso} className="flex items-center gap-3 text-sm">
                  <DateTile at={iso} timeZone={schedule.timezone} highlight={index === 0} />
                  <div className="min-w-0">
                    <p>
                      <time dateTime={iso} className={cn('tabular-nums', index === 0 && 'font-medium')}>
                        {timeIn(iso, schedule.timezone)}
                      </time>
                      {index === 0 ? (
                        <span className="ml-2 text-muted-foreground">{formatRelative(iso)}</span>
                      ) : null}
                    </p>
                    <p className="text-xs text-muted-foreground tabular-nums">
                      {dateIn(iso, schedule.timezone)}
                      {localZone !== schedule.timezone ? `, ${timeIn(iso, localZone)} your time` : null}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </section>
  );
}
