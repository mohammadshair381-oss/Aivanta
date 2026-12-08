// A small calendar page (weekday over day number): how Aivanta marks a specific run date.
import { cn } from '@/lib/utils';

export function DateTile({
  at,
  timeZone,
  highlight = false,
  className,
}: {
  at: string | Date;
  timeZone?: string;
  /** The next run: drawn in the accent. */
  highlight?: boolean;
  className?: string;
}) {
  const date = typeof at === 'string' ? new Date(at) : at;
  const part = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(undefined, { ...options, timeZone }).format(date);
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex w-10 shrink-0 flex-col items-center overflow-hidden rounded-md border bg-background leading-none',
        highlight && 'border-primary',
        className,
      )}
    >
      <span
        className={cn(
          'w-full py-0.5 text-center text-[10px] font-medium',
          highlight ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground',
        )}
      >
        {part({ weekday: 'short' })}
      </span>
      <span className="py-1 text-base font-medium tabular-nums">{part({ day: 'numeric' })}</span>
    </span>
  );
}
