// The trigger wizard (P6-11): when → what → details → extras → save. New triggers walk the steps
// in order; an existing trigger opens with every step reachable and can be saved from any.
import { zodResolver } from '@hookform/resolvers/zod';
import type { TriggerDetail } from '@aivanta/shared';
import { useQueryClient } from '@tanstack/react-query';
import { CheckIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { type UseFormReturn, useForm, useFormState, useWatch } from 'react-hook-form';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { UnsavedChangesGuard } from '@/components/common/unsaved-changes-guard';
import { Button } from '@/components/ui/button';
import { ApiRequestError, describeError } from '@/lib/api/client';
import { schedulePreviewOptions, useCreateTrigger, useUpdateTrigger } from '@/lib/api/trigger-hooks';
import { cn } from '@/lib/utils';
import { StepInputs } from './step-inputs';
import { StepPolicies } from './step-policies';
import { StepReview } from './step-review';
import { StepTarget } from './step-target';
import { StepWhen } from './step-when';
import {
  STEP_FIELDS,
  type TriggerFormValues,
  emptyTriggerForm,
  formFromDetail,
  inputFromForm,
  mappingFromRows,
  scheduleFromForm,
  triggerFormSchema,
} from './trigger-form';
import { useTargetVariables } from './use-target-variables';

export type StepId = keyof typeof STEP_FIELDS;

const STEPS: { id: StepId; title: string; hint: string }[] = [
  { id: 'when', title: 'When', hint: 'Once, on a schedule, or when something happens' },
  { id: 'target', title: 'What', hint: 'The prompt, browser task or workflow it runs' },
  { id: 'inputs', title: 'Details', hint: 'Values to fill in each time it runs' },
  { id: 'policies', title: 'Extras', hint: 'Optional. The recommended settings suit most uses' },
  { id: 'review', title: 'Save', hint: 'Give it a name and check everything' },
];

const SCHEDULE_FIELD: Record<string, keyof TriggerFormValues> = {
  cron: 'cron',
  slots: 'slots',
  intervalSeconds: 'intervalValue',
  runAt: 'runAt',
  timezone: 'timezone',
  startAt: 'startAt',
  endAt: 'endAt',
  maxRuns: 'maxRuns',
};

type FieldPath = Parameters<UseFormReturn<TriggerFormValues>['setError']>[0];

/** Map an API issue path ("body.schedule.cron", "body.inputMapping.topic", …) to a form field. */
function fieldForIssue(path: string, values: TriggerFormValues): FieldPath | null {
  const [area, key, sub] = path.replace(/^body\./, '').split('.');
  switch (area) {
    case 'name':
    case 'description':
    case 'timeoutSeconds':
    case 'concurrencyPolicy':
      return area;
    case 'tags':
      return 'tagsText';
    case 'schedule':
      return (key && SCHEDULE_FIELD[key]) || 'cron';
    case 'event':
      return 'eventSourceId';
    case 'target':
      return key === 'version' ? 'pinnedVersion' : 'promptId';
    case 'inputMapping': {
      const index = values.inputs.findIndex((row) => row.name === key);
      return index >= 0 ? `inputs.${index}.text` : 'inputs';
    }
    case 'retry':
      return key && key in values ? (key as keyof TriggerFormValues) : 'maxAttempts';
    case 'outputActions':
      return sub === 'headers'
        ? 'outputHeadersText'
        : sub === 'bodyTemplate'
          ? 'outputBodyTemplate'
          : sub === 'triggerId'
            ? 'chainTriggerId'
            : 'outputUrl';
    default:
      return null;
  }
}

function stepOfField(field: string): StepId {
  const root = field.split('.')[0] as keyof TriggerFormValues;
  if (root === 'inputs') return 'inputs';
  if (
    root === 'outputWebhook' ||
    root === 'outputBodyTemplate' ||
    root === 'chainTriggerId' ||
    root === 'concurrencyPolicy' ||
    root === 'backoff'
  )
    return 'policies';
  return (Object.keys(STEP_FIELDS) as StepId[]).find((step) => STEP_FIELDS[step].includes(root)) ?? 'review';
}

function Stepper({
  current,
  reached,
  onSelect,
}: {
  current: number;
  reached: number;
  onSelect: (index: number) => void;
}) {
  return (
    <nav aria-label="Steps">
      <ol className="flex items-start gap-1 sm:gap-2">
        {STEPS.map((step, index) => {
          const done = index < current && index <= reached;
          const active = index === current;
          return (
            <li key={step.id} className="flex min-w-0 flex-1 items-start gap-1 sm:gap-2">
              <button
                type="button"
                onClick={() => onSelect(index)}
                disabled={index > reached}
                aria-current={active ? 'step' : undefined}
                className="group flex min-w-0 flex-1 flex-col items-start gap-1.5 rounded-md text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'h-1 w-full rounded-full transition-colors',
                    active || done ? 'bg-primary' : 'bg-border',
                  )}
                />
                <span className="flex min-w-0 items-center gap-1.5">
                  <span
                    className={cn(
                      'flex size-5 shrink-0 items-center justify-center rounded-full border text-[11px] font-medium tabular-nums',
                      active && 'border-primary bg-primary text-primary-foreground',
                      done && 'border-primary text-primary',
                      !active && !done && 'text-muted-foreground',
                    )}
                  >
                    {done ? <CheckIcon className="size-3" /> : index + 1}
                  </span>
                  <span
                    className={cn(
                      'truncate text-sm',
                      active ? 'font-medium' : 'hidden text-muted-foreground sm:inline',
                      index > reached && 'opacity-60',
                    )}
                  >
                    {step.title}
                    <span className="sr-only">
                      {active
                        ? ' (current step)'
                        : done
                          ? ' (done)'
                          : index > reached
                            ? ' (not reached yet)'
                            : ''}
                    </span>
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

export function TriggerWizard({ trigger }: { trigger: TriggerDetail | null }) {
  const isNew = trigger === null;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // "/triggers/new?when=once" opens on "Once" (the dashboard's "Run once later").
  const [params] = useSearchParams();
  const form = useForm<TriggerFormValues>({
    resolver: zodResolver(triggerFormSchema),
    defaultValues: trigger
      ? formFromDetail(trigger)
      : emptyTriggerForm(undefined, params.get('when') === 'once' ? 'once' : 'repeat'),
  });
  const { isDirty, isSubmitting } = useFormState({ control: form.control });
  const [promptId, versionPolicy, pinnedVersion, targetType] = useWatch({
    control: form.control,
    name: ['promptId', 'versionPolicy', 'pinnedVersion', 'targetType'],
  });
  const target = useTargetVariables(promptId, versionPolicy, pinnedVersion, targetType);
  const create = useCreateTrigger();
  const update = useUpdateTrigger();
  const [current, setCurrent] = useState(0);
  const [reached, setReached] = useState(isNew ? 0 : STEPS.length - 1);
  const [redirectTo, setRedirectTo] = useState<string | null>(null);
  useEffect(() => {
    if (redirectTo && !isDirty) void navigate(redirectTo, { replace: isNew });
  }, [redirectTo, isDirty, navigate, isNew]);

  // After moving between steps, focus the new step's heading (also scrolls it into view).
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current) heading.current?.focus();
  }, [current]);

  const step = STEPS[current] ?? STEPS[0]!;
  const goTo = (index: number) => {
    setCurrent(index);
    setReached((r) => Math.max(r, index));
    moved.current = true;
  };

  /** Server-side schedule checks (minimum interval, dates in the past) shown on the fields. */
  async function scheduleIsValid(): Promise<boolean> {
    const values = form.getValues();
    if (values.type !== 'schedule') return true;
    const schedule = scheduleFromForm(values);
    if (!schedule) return false;
    try {
      const preview = await queryClient.fetchQuery(schedulePreviewOptions(schedule));
      for (const issue of preview.issues)
        form.setError(SCHEDULE_FIELD[issue.field] ?? 'cron', { message: issue.message });
      return preview.issues.length === 0;
    } catch (error) {
      toast.error(describeError(error));
      return false;
    }
  }

  function inputsAreValid(): boolean {
    const values = form.getValues();
    if (!target.variables) return values.inputs.length === 0;
    const { issues } = mappingFromRows(values.inputs, target.variables, values.type);
    for (const issue of issues) form.setError(`inputs.${issue.index}.text`, { message: issue.message });
    return issues.length === 0;
  }

  async function stepIsValid(id: StepId): Promise<boolean> {
    if (!(await form.trigger(STEP_FIELDS[id], { shouldFocus: true }))) return false;
    if (id === 'when') return scheduleIsValid();
    if (id === 'inputs') return inputsAreValid();
    return true;
  }

  async function next() {
    if (await stepIsValid(step.id)) goTo(current + 1);
  }

  function showApiError(error: unknown) {
    if (error instanceof ApiRequestError && Array.isArray(error.details)) {
      const issues = error.details as Array<{ path: string; message: string }>;
      const values = form.getValues();
      let first: StepId | null = null;
      for (const issue of issues) {
        const field = fieldForIssue(issue.path, values);
        if (!field) continue;
        form.setError(field, { message: issue.message });
        first ??= stepOfField(field);
      }
      if (first) setCurrent(STEPS.findIndex((s) => s.id === first));
      toast.error(issues.map((i) => i.message).join('; '));
      return;
    }
    toast.error(describeError(error));
  }

  const save = form.handleSubmit(
    async (values) => {
      for (const id of ['when', 'inputs'] as const) {
        if (!(await stepIsValid(id))) {
          setCurrent(STEPS.findIndex((s) => s.id === id));
          return;
        }
      }
      const { mapping } = mappingFromRows(values.inputs, target.variables ?? [], values.type);
      const body = inputFromForm(values, mapping);
      try {
        const saved = trigger
          ? await update.mutateAsync({ id: trigger.id, body })
          : await create.mutateAsync(body);
        toast.success(trigger ? `Saved "${saved.name}"` : `Created "${saved.name}"`);
        form.reset(values);
        setRedirectTo(`/triggers/${saved.id}`);
      } catch (error) {
        showApiError(error);
      }
    },
    (errors) => {
      const field = Object.keys(errors)[0];
      if (field) setCurrent(STEPS.findIndex((s) => s.id === stepOfField(field)));
    },
  );

  const isLast = current === STEPS.length - 1;
  return (
    <form onSubmit={(e) => void save(e)} noValidate className="space-y-6">
      <UnsavedChangesGuard when={isDirty && !redirectTo} />
      <Stepper current={current} reached={reached} onSelect={goTo} />
      <section aria-labelledby="wizard-step-title" className="space-y-4">
        <div>
          <h2
            id="wizard-step-title"
            ref={heading}
            tabIndex={-1}
            className="text-lg font-semibold outline-none"
          >
            {step.title}
          </h2>
          <p className="text-sm text-muted-foreground">{step.hint}</p>
        </div>
        {step.id === 'when' ? <StepWhen form={form} triggerId={trigger?.id} isNew={isNew} /> : null}
        {step.id === 'target' ? <StepTarget form={form} /> : null}
        {step.id === 'inputs' ? <StepInputs form={form} /> : null}
        {step.id === 'policies' ? <StepPolicies form={form} triggerId={trigger?.id} /> : null}
        {step.id === 'review' ? (
          <StepReview
            form={form}
            promptName={target.prompt?.name}
            variables={target.variables}
            goTo={(id) => goTo(STEPS.findIndex((s) => s.id === id))}
          />
        ) : null}
      </section>
      <div className="flex flex-wrap items-center gap-2 border-t pt-4">
        {current > 0 ? (
          <Button type="button" variant="outline" onClick={() => goTo(current - 1)}>
            Back
          </Button>
        ) : null}
        <Button type="button" variant="ghost" asChild>
          <Link to={trigger ? `/triggers/${trigger.id}` : '/triggers'}>Cancel</Link>
        </Button>
        <div className="ml-auto flex gap-2">
          {!isNew && !isLast ? (
            <Button type="submit" variant="outline" disabled={isSubmitting}>
              Save changes
            </Button>
          ) : null}
          {isLast ? (
            <Button type="submit" disabled={isSubmitting}>
              {isNew ? 'Create trigger' : 'Save changes'}
            </Button>
          ) : (
            <Button type="button" onClick={() => void next()}>
              Continue
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}
