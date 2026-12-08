// The time-of-day list (every 15 minutes, any other time can be typed) and the timezone search.
import { useMemo } from 'react';
import { TIMEZONES, localTimezone } from '@/lib/timezones';
import {
  TIME_STEPS,
  matchesQuery,
  parseTimeOfDay,
  timezoneLabel,
  timezoneOptions,
  timezoneSearchText,
  twelveHour,
} from '@/lib/time';
import { Combobox, type ComboboxOption } from './combobox';

interface ControlProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  className?: string;
  'aria-label'?: string;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string;
}

/** A time of day as "HH:mm". Shows 24-hour times with the 12-hour time beside each. */
export function TimeSelect({ className, ...props }: ControlProps) {
  const options = useMemo<ComboboxOption[]>(() => {
    const times =
      !props.value || TIME_STEPS.includes(props.value) ? TIME_STEPS : [...TIME_STEPS, props.value];
    return [...times].sort().map((time) => ({ value: time, label: time, hint: twelveHour(time) }));
  }, [props.value]);
  return (
    <Combobox
      {...props}
      options={options}
      display={(value) => value}
      parse={parseTimeOfDay}
      highlight={(text) => {
        const time = parseTimeOfDay(text);
        // The nearest listed time at or before what was typed.
        return time ? ([...options].reverse().find((o) => o.value <= time)?.value ?? null) : null;
      }}
      listLabel="Times"
      placeholder="09:00"
      className={className ?? 'w-28'}
    />
  );
}

interface ZoneOption extends ComboboxOption {
  search: string;
}

let cachedZones: ZoneOption[] | null = null;

/** Every timezone, worked out once per page load (the offsets of ~400 zones take a moment). */
function zoneOptions(): ZoneOption[] {
  // Some browsers leave UTC out of their list of zones.
  cachedZones ??= timezoneOptions([...new Set([...TIMEZONES, 'UTC'])]).map((o) => ({
    value: o.value,
    label: `${o.city} (${o.offset})`,
    hint: o.value,
    search: timezoneSearchText(o),
  }));
  return cachedZones;
}

const zoneOption = (zone: string, hint = zone): ZoneOption => {
  const label = timezoneLabel(zone);
  return { value: zone, label, hint, search: `${label} ${zone}` };
};

/** An IANA timezone, searched by city, region or offset; the browser's own timezone comes first. */
export function TimezoneSelect({ className, ...props }: ControlProps) {
  const options = useMemo<ZoneOption[]>(() => {
    const mine = localTimezone();
    const all = zoneOptions();
    const current = props.value;
    const unlisted = current && current !== mine && !all.some((o) => o.value === current);
    return [
      zoneOption(mine, 'Your timezone'),
      ...(unlisted ? [zoneOption(current)] : []),
      ...all.filter((o) => o.value !== mine),
    ];
  }, [props.value]);
  const searchText = new Map(options.map((o) => [o.value, `${o.search} ${o.hint ?? ''}`]));
  return (
    <Combobox
      {...props}
      options={options}
      display={(value) => (value ? timezoneLabel(value) : '')}
      filter={(option, query) => matchesQuery(searchText.get(option.value) ?? option.label, query)}
      parse={(text) =>
        options.find((o) => o.value.toLowerCase() === text.trim().toLowerCase())?.value ?? null
      }
      listLabel="Timezones"
      placeholder="Search a city"
      emptyText="No match. Try a large city near you."
      limit={120}
      className={className ?? 'w-full'}
    />
  );
}
