// Step 1: what makes the trigger run. "Once" and "Again and again" are both schedules; the
// right-hand panel shows exactly when they will run, worked out by the server.
import type { TriggerType } from '@aivanta/shared';
import { AlarmClockIcon, HandIcon, LinkIcon, RepeatIcon, WebhookIcon } from 'lucide-react';
import { useMemo } from 'react';
import { Controller, type UseFormReturn, useFormState, useWatch } from 'react-hook-form';
import { SelectField, SwitchField, TextField } from '@/components/common/form-fields';
import { MoreOptions } from '@/components/common/more-options';
import { ScheduleBuilder } from '@/components/common/schedule-builder';
import { DateTimeField, DurationField, TimezoneField } from '@/components/common/time-fields';
import { FieldGroup } from '@/components/ui/field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useTriggers } from '@/lib/api/hooks';
import { EVERY_DAY, formatDateKey } from '@/lib/time';
import { ChoiceCards } from './choice-cards';
import { SchedulePreview } from './schedule-preview';
import {
  INTERVAL_UNITS,
  type IntervalUnit,
  type TriggerFormValues,
  scheduleFromForm,
  tomorrowMorning,
} from './trigger-form';

type WhenChoice = 'once' | TriggerType;

export const TYPE_CHOICES = [
  {
    value: 'once',
    label: 'Once',
    description: 'On a date and time you pick',
    icon: AlarmClockIcon,
  },
  {
    value: 'schedule',
    label: 'Again and again',
    description: 'Every day, on certain days, or every few minutes or hours',
    icon: RepeatIcon,
  },
  {
    value: 'webhook',
    label: 'When a web address is called',
    description: 'Another app sends data to a private link',
    icon: WebhookIcon,
  },
  {
    value: 'manual',
    label: 'Only when I press Run',
    description: 'Start it yourself, from Aivanta or from another app',
    icon: HandIcon,
  },
  {
    value: 'event',
    label: 'After another trigger',
    description: 'When another trigger’s run finishes',
    icon: LinkIcon,
  },
] as const satisfies readonly { value: WhenChoice; label: string; description: string; icon: unknown }[];

type HowOften = 'daily' | 'days' | 'interval' | 'cron';

const HOW_OFTEN_CHOICES = [
  { value: 'daily', label: 'Every day', description: 'At one or more times each day' },
  { value: 'days', label: 'On certain days', description: 'Pick the weekdays and the times' },
  { value: 'interval', label: 'Every few minutes or hours', description: 'For example every 15 minutes' },
  { value: 'cron', label: 'Custom', description: 'A cron expression, for experts' },
] as const satisfies readonly { value: HowOften; label: string; description: string }[];

export const MISFIRE_CHOICES = [
  { value: 'fire_once', label: 'Run once to catch up' },
  { value: 'catch_up', label: 'Run each missed time' },
  { value: 'skip', label: 'Skip them' },
] as const;

const ONCE_MISFIRE_CHOICES = [
  { value: 'fire_once', label: 'Run it as soon as Aivanta is back' },
  { value: 'skip', label: 'Skip it' },
] as const;

const ONCE_MISFIRE_SUMMARY: Record<string, string> = {
  fire_once: 'If Aivanta is off at that time, it runs as soon as Aivanta is back',
  skip: 'If Aivanta is off at that time, the run is skipped',
};

const UNIT_LABELS: Record<IntervalUnit, string> = {
  seconds: 'seconds',
  minutes: 'minutes',
  hours: 'hours',
  days: 'days',
};

/** The one line shown on the closed "More options" of a repeating schedule. */
function repeatSummary(v: TriggerFormValues): string {
  const parts = [
    v.startAt ? `starts ${formatDateKey(v.startAt.slice(0, 10))}` : null,
    v.endAt ? `ends ${formatDateKey(v.endAt.slice(0, 10))}` : 'no end date',
    v.maxRuns.trim() ? `at most ${v.maxRuns.trim()} runs` : null,
    `missed runs: ${MISFIRE_CHOICES.find((c) => c.value === v.misfirePolicy)?.label.toLowerCase()}`,
  ].filter(Boolean);
  const text = parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function OnceFields({ form }: { form: UseFormReturn<TriggerFormValues> }) {
  const { control } = form;
  const [timezone, misfirePolicy] = useWatch({ control, name: ['timezone', 'misfirePolicy'] });
  return (
    <>
      <DateTimeField control={control} name="runAt" label="Run on" timezone={timezone} />
      <TimezoneField
        control={control}
        name="timezone"
        label="Timezone"
        description="The date and time above are in this timezone"
      />
      <MoreOptions summary={ONCE_MISFIRE_SUMMARY[misfirePolicy] ?? ONCE_MISFIRE_SUMMARY.fire_once}>
        <SelectField
          control={control}
          name="misfirePolicy"
          label="If Aivanta is off at that time"
          options={ONCE_MISFIRE_CHOICES}
          description="For example while the server is restarting"
        />
      </MoreOptions>
    </>
  );
}

function RepeatFields({ form }: { form: UseFormReturn<TriggerFormValues> }) {
  const { control, setValue } = form;
  const values = useWatch({ control }) as TriggerFormValues;
  const { errors } = useFormState({ control });
  const howOften: HowOften =
    values.scheduleKind === 'weekly'
      ? values.weeklyMode
      : values.scheduleKind === 'interval'
        ? 'interval'
        : 'cron';

  const chooseHowOften = (next: HowOften) => {
    const dirty = { shouldDirty: true } as const;
    if (next === 'interval' || next === 'cron') {
      setValue('scheduleKind', next, dirty);
      return;
    }
    setValue('scheduleKind', 'weekly', dirty);
    setValue('weeklyMode', next, dirty);
    // "Every day" runs each time on all seven days.
    if (next === 'daily')
      setValue(
        'slots',
        values.slots.map((slot) => ({ ...slot, weekdays: [...EVERY_DAY] })),
        dirty,
      );
  };

  const hiddenError = Boolean(
    errors.startAt || errors.endAt || errors.maxRuns || errors.catchUpLimit || errors.jitterSeconds,
  );
  const changed = Boolean(
    values.startAt || values.endAt || values.maxRuns.trim() || values.jitterSeconds.trim(),
  );

  return (
    <>
      <ChoiceCards
        legend="How often"
        value={howOften}
        onChange={chooseHowOften}
        choices={HOW_OFTEN_CHOICES}
      />
      {howOften === 'daily' || howOften === 'days' ? (
        <div className="space-y-2">
          <Controller
            control={control}
            name="slots"
            render={({ field }) => (
              <ScheduleBuilder
                slots={field.value}
                onChange={(next) => field.onChange(next)}
                label="Run times"
                showDays={howOften === 'days'}
              />
            )}
          />
          {errors.slots?.message ? (
            <p role="alert" className="text-sm text-destructive">
              {errors.slots.message}
            </p>
          ) : null}
        </div>
      ) : null}
      {howOften === 'interval' ? (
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
                <SelectTrigger aria-label="Interval unit" className="w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(INTERVAL_UNITS) as IntervalUnit[]).map((unit) => (
                    <SelectItem key={unit} value={unit}>
                      {UNIT_LABELS[unit]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          />
        </div>
      ) : null}
      {howOften === 'cron' ? (
        <TextField
          control={control}
          name="cron"
          label="Cron expression"
          placeholder="0 9 * * 1-5"
          description="Minute, hour, day of month, month, day of week. For example, 0 9 * * 1-5 runs on weekdays at 09:00."
        />
      ) : null}
      <TimezoneField
        control={control}
        name="timezone"
        label="Timezone"
        description="The times above are in this timezone. Daylight-saving changes are handled for you."
      />
      <MoreOptions summary={repeatSummary(values)} defaultOpen={changed} forceOpen={hiddenError}>
        <FieldGroup>
          <div className="grid gap-4 md:grid-cols-2">
            <DateTimeField
              control={control}
              name="startAt"
              label="Start on"
              timezone={values.timezone}
              optional
              description="Leave empty to start now"
            />
            <DateTimeField
              control={control}
              name="endAt"
              label="Stop after"
              timezone={values.timezone}
              optional
              defaultTime="23:45"
              description="Leave empty to keep running"
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              control={control}
              name="maxRuns"
              label="Run at most"
              inputMode="numeric"
              placeholder="No limit"
              description="Times in total"
            />
            <DurationField
              control={control}
              name="jitterSeconds"
              label="Random delay"
              units={['seconds', 'minutes']}
              placeholder="None"
              description="Wait up to this long after each time, so many triggers don’t start together"
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField
              control={control}
              name="misfirePolicy"
              label="If Aivanta was off at a run time"
              options={MISFIRE_CHOICES}
              description="For example while the server was restarting"
            />
            {values.misfirePolicy === 'catch_up' ? (
              <TextField
                control={control}
                name="catchUpLimit"
                label="Catch up at most"
                inputMode="numeric"
                description="Missed runs"
              />
            ) : null}
          </div>
        </FieldGroup>
      </MoreOptions>
    </>
  );
}

function ScheduleFields({ form }: { form: UseFormReturn<TriggerFormValues> }) {
  const values = useWatch({ control: form.control }) as TriggerFormValues;
  const schedule = useMemo(() => scheduleFromForm(values), [values]);
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
      <FieldGroup>
        {values.scheduleKind === 'once' ? <OnceFields form={form} /> : <RepeatFields form={form} />}
      </FieldGroup>
      <SchedulePreview schedule={schedule} />
    </div>
  );
}

export function StepWhen({
  form,
  triggerId,
  isNew,
}: {
  form: UseFormReturn<TriggerFormValues>;
  triggerId?: string;
  isNew: boolean;
}) {
  const { control, getValues, setValue } = form;
  const [type, scheduleKind] = useWatch({ control, name: ['type', 'scheduleKind'] });
  const triggers = useTriggers();
  const sources = (triggers.data?.items ?? [])
    .filter((t) => t.id !== triggerId)
    .map((t) => ({ value: t.id, label: t.name }));
  const when: WhenChoice = type === 'schedule' && scheduleKind === 'once' ? 'once' : type;

  const chooseWhen = (next: WhenChoice) => {
    const dirty = { shouldDirty: true } as const;
    if (next === 'once') {
      setValue('type', 'schedule', dirty);
      setValue('scheduleKind', 'once', dirty);
      if (!getValues('runAt')) setValue('runAt', tomorrowMorning(getValues('timezone')), dirty);
      if (getValues('misfirePolicy') === 'catch_up') setValue('misfirePolicy', 'fire_once', dirty);
    } else if (next === 'schedule') {
      setValue('type', 'schedule', dirty);
      if (getValues('scheduleKind') === 'once') setValue('scheduleKind', 'weekly', dirty);
    } else {
      setValue('type', next, dirty);
    }
  };
  // The kind of trigger is fixed once saved; a schedule can still switch between once and repeating.
  const choices = TYPE_CHOICES.map((choice) => ({
    ...choice,
    disabled: !isNew && (choice.value === 'once' ? 'schedule' : choice.value) !== type,
  }));

  return (
    <FieldGroup>
      <ChoiceCards
        legend="When should it run?"
        value={when}
        onChange={chooseWhen}
        choices={choices}
        columns={3}
      />
      {!isNew ? (
        <p className="-mt-4 text-xs text-muted-foreground">
          The kind of trigger can’t change after it is created. Duplicate it to start from a copy.
        </p>
      ) : null}

      {type === 'schedule' ? <ScheduleFields form={form} /> : null}

      {type === 'webhook' ? (
        <FieldGroup>
          <SwitchField
            control={control}
            name="requireSignature"
            label="Only accept signed requests"
            description="The other app signs each request with this trigger’s secret (HMAC-SHA256). Recommended when the address is public."
          />
          <p className="text-sm text-muted-foreground">
            A private web address and a secret are created when you save. You can replace either one later.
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
          This trigger runs only when someone presses Run now, or when another app calls Aivanta’s API. You
          can fill in the values each time.
        </p>
      ) : null}
    </FieldGroup>
  );
}
