// Days and times: one row per time of day, each with its own weekdays. A row can be paused (kept,
// but it does not run) or removed. Used by triggers ("every day" / "on certain days") and by
// publishing automations.
import type { WeeklySlot } from '@aivanta/shared';
import { PlusIcon, Trash2Icon } from 'lucide-react';
import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { EVERY_DAY, WEEKDAYS, WORK_DAYS } from '@/lib/time';
import { cn } from '@/lib/utils';
import { TimeSelect } from './time-select';

export const MAX_SLOTS = 50;

const sameDays = (a: number[], b: readonly number[]) =>
  a.length === b.length && b.every((day) => a.includes(day));

function SlotRow({
  slot,
  index,
  removable,
  showDays,
  onChange,
  onRemove,
}: {
  slot: WeeklySlot;
  index: number;
  removable: boolean;
  showDays: boolean;
  onChange: (slot: WeeklySlot) => void;
  onRemove: () => void;
}) {
  const id = useId();
  const number = index + 1;
  const setDays = (weekdays: number[]) =>
    onChange({ ...slot, weekdays: [...weekdays].sort((a, b) => a - b) });
  return (
    <li
      className={cn('space-y-3 rounded-lg border p-3', !slot.enabled && 'bg-muted/40')}
      aria-label={`Time ${number}`}
    >
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <div className="space-y-1">
          <Label htmlFor={`${id}-time`}>Time</Label>
          <TimeSelect
            id={`${id}-time`}
            value={slot.time}
            onChange={(time) => onChange({ ...slot, time })}
            aria-invalid={slot.time ? undefined : true}
          />
        </div>
        {showDays ? (
          <div className="min-w-0 space-y-1">
            <span id={`${id}-days`} className="text-sm leading-none font-medium">
              Days
            </span>
            <ToggleGroup
              type="multiple"
              variant="outline"
              spacing={1}
              aria-labelledby={`${id}-days`}
              value={slot.weekdays.map(String)}
              onValueChange={(values) => setDays(values.map(Number))}
              className="flex-wrap"
            >
              {WEEKDAYS.map((day) => (
                <ToggleGroupItem
                  key={day.value}
                  value={String(day.value)}
                  title={day.long}
                  className="data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
                >
                  {day.short}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
        ) : null}
        <div className="ml-auto flex items-center gap-3">
          <div className="flex items-center gap-2">
            <Switch
              id={`${id}-on`}
              checked={slot.enabled}
              onCheckedChange={(enabled) => onChange({ ...slot, enabled })}
            />
            <Label htmlFor={`${id}-on`}>{slot.enabled ? 'On' : 'Paused'}</Label>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`Remove time ${number}`}
            disabled={!removable}
            onClick={onRemove}
          >
            <Trash2Icon aria-hidden="true" />
          </Button>
        </div>
      </div>
      {showDays ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-pressed={sameDays(slot.weekdays, EVERY_DAY)}
            onClick={() => setDays([...EVERY_DAY])}
          >
            Every day
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-pressed={sameDays(slot.weekdays, WORK_DAYS)}
            onClick={() => setDays([...WORK_DAYS])}
          >
            Weekdays
          </Button>
          {slot.weekdays.length === 0 ? (
            <span role="alert" className="text-destructive">
              Choose at least one day
            </span>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

export function ScheduleBuilder({
  slots,
  onChange,
  label = 'Times',
  showDays = true,
}: {
  slots: WeeklySlot[];
  onChange: (slots: WeeklySlot[]) => void;
  /** Name of the list for screen readers, e.g. "Posting times". */
  label?: string;
  /** Off for "every day": rows are times only and run on all seven days. */
  showDays?: boolean;
}) {
  const replace = (index: number, slot: WeeklySlot) =>
    onChange(slots.map((s, i) => (i === index ? slot : s)));
  const add = () => {
    const last = slots.at(-1);
    const weekdays = showDays && last ? [...last.weekdays] : showDays ? [...WORK_DAYS] : [...EVERY_DAY];
    onChange([...slots, { weekdays, time: '12:00', enabled: true }]);
  };
  return (
    <div className="space-y-3">
      <ul className="space-y-3" aria-label={label}>
        {slots.map((slot, index) => (
          <SlotRow
            // Rows have no identity of their own; they are only added at the end or removed.
            key={index}
            slot={slot}
            index={index}
            removable={slots.length > 1}
            showDays={showDays}
            onChange={(next) => replace(index, next)}
            onRemove={() => onChange(slots.filter((_, i) => i !== index))}
          />
        ))}
      </ul>
      <Button type="button" variant="outline" onClick={add} disabled={slots.length >= MAX_SLOTS}>
        <PlusIcon aria-hidden="true" />
        Add a time
      </Button>
    </div>
  );
}
