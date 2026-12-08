// Form fields built on the shared time controls, for react-hook-form: a timezone, a date with a
// time, and a duration typed as a number and a unit (stored in seconds).
import { type ReactNode, useId, useState } from 'react';
import { type Control, Controller, type FieldValues, type Path } from 'react-hook-form';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DURATION_UNITS, type DurationUnit, bestUnit, todayIn } from '@/lib/time';
import { DatePicker } from './date-picker';
import { TimeSelect, TimezoneSelect } from './time-select';

interface BaseProps<T extends FieldValues> {
  control: Control<T>;
  name: Path<T>;
  label: string;
  description?: ReactNode;
  className?: string;
}

export function TimezoneField<T extends FieldValues>({
  control,
  name,
  label,
  description,
  className,
}: BaseProps<T>) {
  const id = useId();
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <Field data-invalid={fieldState.invalid || undefined} className={className}>
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
          <TimezoneSelect
            id={id}
            value={(field.value as string | undefined) ?? ''}
            onChange={field.onChange}
            onBlur={field.onBlur}
            aria-invalid={fieldState.invalid || undefined}
            aria-describedby={description ? `${id}-description` : undefined}
          />
          {description ? <FieldDescription id={`${id}-description`}>{description}</FieldDescription> : null}
          <FieldError errors={[fieldState.error]} />
        </Field>
      )}
    />
  );
}

/** A date and a time, stored together as "yyyy-MM-ddTHH:mm" in `timezone` ("" when empty). */
export function DateTimeField<T extends FieldValues>({
  control,
  name,
  label,
  description,
  className,
  timezone,
  optional,
  defaultTime = '09:00',
}: BaseProps<T> & { timezone: string; optional?: boolean; defaultTime?: string }) {
  const id = useId();
  const today = todayIn(timezone);
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => {
        const [date = '', time = ''] = ((field.value as string | undefined) ?? '').split('T');
        const set = (nextDate: string, nextTime: string) =>
          field.onChange(nextDate ? `${nextDate}T${nextTime || defaultTime}` : '');
        const describedBy = description ? `${id}-description` : undefined;
        return (
          <Field data-invalid={fieldState.invalid || undefined} className={className}>
            <FieldLabel id={`${id}-label`} htmlFor={`${id}-date`}>
              {label}
            </FieldLabel>
            <div role="group" aria-labelledby={`${id}-label`} className="flex flex-wrap gap-2">
              <DatePicker
                id={`${id}-date`}
                value={date}
                today={today}
                min={today}
                optional={optional}
                placeholder={optional ? 'No date' : 'Pick a date'}
                onChange={(next) => set(next, time)}
                aria-label={`${label}, date`}
                aria-invalid={fieldState.invalid || undefined}
                aria-describedby={describedBy}
                className="min-w-44 flex-1 sm:flex-none"
              />
              <TimeSelect
                value={time}
                onChange={(next) => set(date || today, next)}
                onBlur={field.onBlur}
                aria-label={`${label}, time`}
                aria-invalid={fieldState.invalid || undefined}
                aria-describedby={describedBy}
              />
            </div>
            {description ? <FieldDescription id={describedBy}>{description}</FieldDescription> : null}
            <FieldError errors={[fieldState.error]} />
          </Field>
        );
      }}
    />
  );
}

/** Text for the number box: seconds shown in `unit` ("" stays empty, bad text is kept as typed). */
const amountIn = (seconds: string, unit: DurationUnit) => {
  const n = Number(seconds);
  return seconds.trim() === '' || !Number.isFinite(n) ? seconds : String(n / DURATION_UNITS[unit]);
};

function shownFor(value: string, units: readonly DurationUnit[]) {
  const n = Number(value);
  const unit = value.trim() !== '' && Number.isInteger(n) ? bestUnit(n, units) : (units[0] ?? 'seconds');
  return { text: amountIn(value, unit), unit, value };
}

/** A length of time typed as a number and a unit; the form keeps whole seconds as text. */
export function DurationField<T extends FieldValues>({
  control,
  name,
  label,
  description,
  className,
  units = ['seconds', 'minutes', 'hours'],
  placeholder,
}: BaseProps<T> & { units?: readonly DurationUnit[]; placeholder?: string }) {
  const id = useId();
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <Field data-invalid={fieldState.invalid || undefined} className={className}>
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
          <DurationInputs
            id={id}
            label={label}
            value={(field.value as string | undefined) ?? ''}
            onChange={field.onChange}
            onBlur={field.onBlur}
            units={units}
            placeholder={placeholder}
            invalid={fieldState.invalid}
            describedBy={description ? `${id}-description` : undefined}
          />
          {description ? <FieldDescription id={`${id}-description`}>{description}</FieldDescription> : null}
          <FieldError errors={[fieldState.error]} />
        </Field>
      )}
    />
  );
}

function DurationInputs({
  id,
  label,
  value,
  onChange,
  onBlur,
  units,
  placeholder,
  invalid,
  describedBy,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (seconds: string) => void;
  onBlur: () => void;
  units: readonly DurationUnit[];
  placeholder?: string;
  invalid: boolean;
  describedBy?: string;
}) {
  // What is shown, and the value it was shown for. A different value from outside (a reset, or
  // a saved trigger loading) replaces it; values this field sent itself are already in step.
  const [shown, setShown] = useState(() => shownFor(value, units));
  if (shown.value !== value) setShown(shownFor(value, units));

  const emit = (text: string, unit: DurationUnit) => {
    const n = Number(text);
    const seconds = n * DURATION_UNITS[unit];
    const out =
      text.trim() === '' ? '' : Number.isFinite(n) && Number.isInteger(seconds) ? String(seconds) : text;
    setShown({ text, unit, value: out });
    onChange(out);
  };
  const { text, unit } = shown;

  return (
    <div className="flex gap-2">
      <Input
        id={id}
        inputMode="decimal"
        value={text}
        placeholder={placeholder}
        className="w-24 tabular-nums"
        onChange={(event) => emit(event.target.value, unit)}
        onBlur={onBlur}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
      />
      <Select value={unit} onValueChange={(next) => emit(text, next as DurationUnit)}>
        <SelectTrigger aria-label={`${label}, unit`} className="w-32">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {units.map((u) => (
            <SelectItem key={u} value={u}>
              {u}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
