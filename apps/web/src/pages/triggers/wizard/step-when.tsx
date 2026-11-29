// Step 1: what makes the trigger fire — and, for schedules, a live preview of when.
import type { ScheduleKind, TriggerType } from '@triggerx/shared';
import { CalendarClockIcon, HandIcon, LinkIcon, WebhookIcon } from 'lucide-react';
import { useId, useMemo } from 'react';
import { Controller, type UseFormReturn, useWatch } from 'react-hook-form';
import { SelectField, SwitchField, TextField } from '@/components/common/form-fields';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useTriggers } from '@/lib/api/hooks';
import { ChoiceCards } from './choice-cards';
import { SchedulePreview } from './schedule-preview';
import { INTERVAL_UNITS, type IntervalUnit, type TriggerFormValues, scheduleFromForm } from './trigger-form';

export const TYPE_CHOICES = [
  {
    value: 'schedule',
    label: 'On a schedule',
    description: 'Every weekday at 09:00, every 15 minutes, or once.',
    icon: CalendarClockIcon,
  },
  {
    value: 'webhook',
    label: 'When a URL is called',
    description: 'Another system sends a request with data.',
    icon: WebhookIcon,
  },
  {
    value: 'manual',
    label: 'Run by hand',
    description: 'Start it from TriggerX or the API when you need it.',
    icon: HandIcon,
  },
  {
    value: 'event',
    label: 'After another trigger',
    description: 'Runs when another trigger’s run finishes.',
    icon: LinkIcon,
  },
] as const satisfies readonly { value: TriggerType; label: string; description: string; icon: unknown }[];

const KIND_CHOICES = [
  { value: 'cron', label: 'Cron expression', description: 'Calendar-based, e.g. weekdays at 09:00.' },
  { value: 'interval', label: 'Fixed interval', description: 'Every N minutes, hours or days.' },
  { value: 'once', label: 'One time', description: 'A single run at a set date and time.' },
] as const satisfies readonly { value: ScheduleKind; label: string; description: string }[];

const timezones = (() => {
  try {
    return Intl.supportedValuesOf('timeZone');
  } catch {
    return ['UTC'];
  }
})();

function TimezoneField({ form }: { form: UseFormReturn<TriggerFormValues> }) {
  const id = useId();
  return (
    <Controller
      control={form.control}
      name="timezone"
      render={({ field, fieldState }) => (
        <Field data-invalid={fieldState.invalid || undefined}>
          <FieldLabel htmlFor={id}>Timezone</FieldLabel>
          <Input
            {...field}
            id={id}
            list={`${id}-zones`}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={fieldState.invalid || undefined}
          />
          <datalist id={`${id}-zones`}>
            {timezones.map((zone) => (
              <option key={zone} value={zone} />
            ))}
          </datalist>
          <FieldDescription>
            Times are read in this timezone, including daylight-saving changes.
          </FieldDescription>
          <FieldError errors={[fieldState.error]} />
        </Field>
      )}
    />
  );
}

function ScheduleFields({ form }: { form: UseFormReturn<TriggerFormValues> }) {
  const { control } = form;
  const unitId = useId();
  const values = useWatch({ control }) as TriggerFormValues;
  const kind = values.scheduleKind;
  const schedule = useMemo(() => scheduleFromForm(values), [values]);

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
      <FieldGroup>
        <Controller
          control={control}
          name="scheduleKind"
          render={({ field }) => (
            <ChoiceCards
              legend="Repeat"
              value={field.value}
              onChange={field.onChange}
              choices={KIND_CHOICES}
              columns={3}
            />
          )}
        />
        {kind === 'cron' ? (
          <TextField
            control={control}
            name="cron"
            label="Cron expression"
            placeholder="0 9 * * 1-5"
            description="Minute, hour, day of month, month, day of week. @daily and @hourly also work."
          />
        ) : null}
        {kind === 'interval' ? (
          <div className="flex items-end gap-2">
            <TextField
              control={control}
              name="intervalValue"
              label="Run every"
              inputMode="numeric"
              className="max-w-32"
            />
            <Controller
              control={control}
              name="intervalUnit"
              render={({ field }) => (
                <Select value={field.value} onValueChange={(v) => field.onChange(v as IntervalUnit)}>
                  <SelectTrigger id={unitId} aria-label="Interval unit" className="w-32">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(INTERVAL_UNITS) as IntervalUnit[]).map((unit) => (
                      <SelectItem key={unit} value={unit}>
                        {unit}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            />
          </div>
        ) : null}
        {kind === 'once' ? (
          <TextField control={control} name="runAt" label="Run at" type="datetime-local" />
        ) : null}
        <TimezoneField form={form} />
        {kind !== 'once' ? (
          <div className="grid gap-4 sm:grid-cols-3">
            <TextField
              control={control}
              name="startAt"
              label="Starts"
              type="datetime-local"
              description="Optional."
            />
            <TextField
              control={control}
              name="endAt"
              label="Ends"
              type="datetime-local"
              description="Optional."
            />
            <TextField
              control={control}
              name="maxRuns"
              label="At most"
              inputMode="numeric"
              placeholder="No limit"
              description="Runs in total."
            />
          </div>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-3">
          <SelectField
            control={control}
            name="misfirePolicy"
            label="If runs are missed"
            className="sm:col-span-2"
            options={MISFIRE_CHOICES}
            description="For example while TriggerX was stopped."
          />
          {values.misfirePolicy === 'catch_up' ? (
            <TextField
              control={control}
              name="catchUpLimit"
              label="Catch up at most"
              inputMode="numeric"
              description="Missed runs."
            />
          ) : null}
        </div>
        <TextField
          control={control}
          name="jitterSeconds"
          label="Random delay"
          inputMode="numeric"
          placeholder="None"
          className="max-w-xs"
          description="Up to this many seconds after each time, to spread load across many triggers."
        />
      </FieldGroup>
      <SchedulePreview schedule={schedule} />
    </div>
  );
}

export const MISFIRE_CHOICES = [
  { value: 'fire_once', label: 'Run once to catch up' },
  { value: 'catch_up', label: 'Run each missed time' },
  { value: 'skip', label: 'Skip them' },
] as const;

export function StepWhen({
  form,
  triggerId,
  isNew,
}: {
  form: UseFormReturn<TriggerFormValues>;
  triggerId?: string;
  isNew: boolean;
}) {
  const { control } = form;
  const type = useWatch({ control, name: 'type' });
  const triggers = useTriggers();
  const sources = (triggers.data?.items ?? [])
    .filter((t) => t.id !== triggerId)
    .map((t) => ({ value: t.id, label: t.name }));

  return (
    <FieldGroup>
      <Controller
        control={control}
        name="type"
        render={({ field }) => (
          <ChoiceCards
            legend="Run this trigger"
            value={field.value}
            onChange={field.onChange}
            choices={TYPE_CHOICES}
            columns={4}
            disabled={!isNew}
          />
        )}
      />
      {!isNew ? (
        <p className="-mt-4 text-xs text-muted-foreground">
          The type can’t be changed after creation. Duplicate the trigger to start from a copy.
        </p>
      ) : null}

      {type === 'schedule' ? <ScheduleFields form={form} /> : null}

      {type === 'webhook' ? (
        <FieldGroup>
          <SwitchField
            control={control}
            name="requireSignature"
            label="Require a signature"
            description="Only accept requests signed with the trigger’s secret (HMAC-SHA256). Recommended for anything public."
          />
          <p className="text-sm text-muted-foreground">
            A private URL and secret are created when you save. You can replace either one later.
          </p>
        </FieldGroup>
      ) : null}

      {type === 'event' ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            control={control}
            name="eventSourceId"
            label="After this trigger"
            options={sources}
            placeholder={sources.length ? 'Choose a trigger' : 'No other triggers yet'}
          />
          <SelectField
            control={control}
            name="eventOn"
            label="When its run"
            options={[
              { value: 'success', label: 'Succeeds' },
              { value: 'failure', label: 'Fails' },
              { value: 'completion', label: 'Finishes either way' },
            ]}
          />
        </div>
      ) : null}

      {type === 'manual' ? (
        <p className="text-sm text-muted-foreground">
          This trigger runs only when someone presses Run now or calls the API. You can fill in inputs each
          time.
        </p>
      ) : null}
    </FieldGroup>
  );
}
