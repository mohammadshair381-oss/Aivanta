// A date chosen from a month calendar, with Today and Tomorrow one tap away. The value is
// "yyyy-MM-dd", read in the schedule's timezone by whoever uses it.
import { CalendarIcon, ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { addDaysToKey, formatDateKey, fromDateKey, monthGrid, toDateKey } from '@/lib/time';
import { cn } from '@/lib/utils';

const WEEKDAY_HEADERS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

const monthTitle = (year: number, month: number) =>
  new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(new Date(year, month, 1));

const fullDate = (date: Date) =>
  new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(date);

export interface DatePickerProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  /** "Today" in the schedule's timezone, as "yyyy-MM-dd". */
  today: string;
  /** Earliest and latest dates that can be picked, as "yyyy-MM-dd". */
  min?: string;
  max?: string;
  /** One-tap choices: Today and Tomorrow for plans, Today and Yesterday for looking back. */
  shortcuts?: 'future' | 'past';
  /** Offer "Clear" for an optional date. */
  optional?: boolean;
  placeholder?: string;
  className?: string;
  'aria-label'?: string;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string;
}

export function DatePicker({
  id,
  value,
  onChange,
  today,
  min,
  max,
  shortcuts = 'future',
  optional,
  placeholder = 'Pick a date',
  className,
  ...aria
}: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const start = fromDateKey(value) ?? fromDateKey(today) ?? new Date();
  const [view, setView] = useState({ year: start.getFullYear(), month: start.getMonth() });
  const [focused, setFocused] = useState(toDateKey(start));
  const grid = useRef<HTMLTableElement>(null);
  /** Set when opening or moving by keyboard: only then does focus follow the highlighted day. */
  const focusDay = useRef(false);

  // Opening shows the chosen month (or this month) with keyboard focus on the chosen day.
  const onOpenChange = (next: boolean) => {
    if (next) {
      setView({ year: start.getFullYear(), month: start.getMonth() });
      setFocused(toDateKey(start));
      focusDay.current = true;
    }
    setOpen(next);
  };

  useEffect(() => {
    if (!open || !focusDay.current) return;
    focusDay.current = false;
    grid.current?.querySelector<HTMLButtonElement>(`[data-day="${focused}"]`)?.focus();
  }, [open, focused, view]);

  const choose = (key: string) => {
    onChange(key);
    setOpen(false);
  };
  const disabled = (key: string) => Boolean((min && key < min) || (max && key > max));

  const moveFocus = (days: number) => {
    const next = addDaysToKey(focused, days);
    const date = fromDateKey(next);
    if (!date) return;
    focusDay.current = true;
    setFocused(next);
    if (date.getMonth() !== view.month || date.getFullYear() !== view.year)
      setView({ year: date.getFullYear(), month: date.getMonth() });
  };
  const shiftMonth = (delta: number) => {
    const date = new Date(view.year, view.month + delta, 1);
    setView({ year: date.getFullYear(), month: date.getMonth() });
  };
  const onGridKey = (event: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    if (step) {
      event.preventDefault();
      moveFocus(step);
    } else if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault();
      moveFocus(event.key === 'PageUp' ? -28 : 28);
    }
  };

  const other =
    shortcuts === 'past'
      ? { label: 'Yesterday', key: addDaysToKey(today, -1) }
      : { label: 'Tomorrow', key: addDaysToKey(today, 1) };
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          className={cn(
            'justify-start font-normal tabular-nums',
            !value && 'text-muted-foreground',
            className,
          )}
          {...aria}
        >
          <CalendarIcon aria-hidden="true" className="text-muted-foreground" />
          {value ? formatDateKey(value) : placeholder}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-auto p-3"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <div className="flex flex-wrap gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={disabled(today)}
            onClick={() => choose(today)}
          >
            Today
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={disabled(other.key)}
            onClick={() => choose(other.key)}
          >
            {other.label}
          </Button>
          {optional && value ? (
            <Button type="button" size="sm" variant="ghost" className="ml-auto" onClick={() => choose('')}>
              Clear
            </Button>
          ) : null}
        </div>
        <div className="flex items-center justify-between">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Previous month"
            onClick={() => shiftMonth(-1)}
          >
            <ChevronLeftIcon aria-hidden="true" />
          </Button>
          <p aria-live="polite" className="text-sm font-medium">
            {monthTitle(view.year, view.month)}
          </p>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Next month"
            onClick={() => shiftMonth(1)}
          >
            <ChevronRightIcon aria-hidden="true" />
          </Button>
        </div>
        <table ref={grid} onKeyDown={onGridKey} className="border-separate border-spacing-0.5">
          <thead>
            <tr>
              {WEEKDAY_HEADERS.map((day) => (
                <th key={day} scope="col" className="size-8 text-xs font-normal text-muted-foreground">
                  {day}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {monthGrid(view.year, view.month).map((week) => (
              <tr key={toDateKey(week[0]!)}>
                {week.map((date) => {
                  const key = toDateKey(date);
                  const selected = key === value;
                  const outside = date.getMonth() !== view.month;
                  return (
                    <td key={key} className="p-0">
                      <button
                        type="button"
                        data-day={key}
                        tabIndex={key === focused ? 0 : -1}
                        disabled={disabled(key)}
                        aria-label={fullDate(date)}
                        aria-pressed={selected}
                        aria-current={key === today ? 'date' : undefined}
                        onClick={() => choose(key)}
                        onFocus={() => setFocused(key)}
                        className={cn(
                          'size-8 rounded-md text-sm tabular-nums outline-none transition-colors',
                          'hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50',
                          'disabled:pointer-events-none disabled:opacity-35',
                          outside && 'text-muted-foreground',
                          key === today && !selected && 'font-medium underline underline-offset-4',
                          selected && 'bg-primary text-primary-foreground hover:bg-primary',
                        )}
                      >
                        {date.getDate()}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </PopoverContent>
    </Popover>
  );
}
