// Step 4 (Extras): retries, the time limit, overlapping runs and where results go (P6-10). Most
// people keep the recommended settings, so they are summed up in plain words and folded away.
import { DEFAULT_RETRY_POLICY, DEFAULT_TIMEOUT_SECONDS } from '@aivanta/shared';
import { TriangleAlertIcon } from 'lucide-react';
import { type UseFormReturn, useFormState, useWatch } from 'react-hook-form';
import { SelectField, SwitchField, TextField } from '@/components/common/form-fields';
import { MoreOptions } from '@/components/common/more-options';
import { DurationField } from '@/components/common/time-fields';
import { FieldGroup } from '@/components/ui/field';
import { useTriggers } from '@/lib/api/hooks';
import { formatDuration } from '@/lib/time';
import type { TriggerFormValues } from './trigger-form';

export const CONCURRENCY_LABELS = {
  allow: 'Run both at the same time',
  skip_if_running: 'Skip the new run',
  queue: 'Wait for the earlier run to finish',
} as const;

const CONCURRENCY_SENTENCES = {
  allow: 'If a run is still going when the next one starts, both run at the same time',
  skip_if_running: 'If a run is still going when the next one starts, the new one is skipped',
  queue: 'If a run is still going when the next one starts, the new one waits for it',
} as const;

const isRecommended = (v: TriggerFormValues) =>
  v.maxAttempts === String(DEFAULT_RETRY_POLICY.maxAttempts) &&
  v.backoff === DEFAULT_RETRY_POLICY.backoff &&
  v.initialDelaySeconds === String(DEFAULT_RETRY_POLICY.initialDelaySeconds) &&
  v.maxDelaySeconds === String(DEFAULT_RETRY_POLICY.maxDelaySeconds) &&
  v.timeoutSeconds === String(DEFAULT_TIMEOUT_SECONDS) &&
  v.concurrencyPolicy === 'allow' &&
  !v.outputWebhook &&
  v.chainTriggerId === 'none';

/** "Up to 3 tries, 5 minutes each": also used by the Save step. */
export function triesSummary(v: Pick<TriggerFormValues, 'maxAttempts' | 'timeoutSeconds'>): string {
  const limit = formatDuration(Number(v.timeoutSeconds));
  return Number(v.maxAttempts) > 1
    ? `Up to ${v.maxAttempts} tries, ${limit} each`
    : `One try of up to ${limit}`;
}

export function StepPolicies({
  form,
  triggerId,
}: {
  form: UseFormReturn<TriggerFormValues>;
  triggerId?: string;
}) {
  const { control } = form;
  const values = useWatch({ control }) as TriggerFormValues;
  const { errors } = useFormState({ control });
  const triggers = useTriggers();
  const others = (triggers.data?.items ?? []).filter((t) => t.id !== triggerId);
  const chainOptions = [
    { value: 'none', label: 'Nothing' },
    ...others.map((t) => ({ value: t.id, label: t.name })),
  ];
  const chained = others.find((t) => t.id === values.chainTriggerId)?.name;
  const recommended = isRecommended(values);
  const hasError = Boolean(
    errors.maxAttempts ||
    errors.initialDelaySeconds ||
    errors.maxDelaySeconds ||
    errors.timeoutSeconds ||
    errors.outputUrl ||
    errors.outputHeadersText,
  );
  const tries = Number(values.maxAttempts);

  return (
    <div className="space-y-4">
      <section aria-labelledby="extras-summary" className="rounded-lg border bg-muted/30 p-4">
        <h3 id="extras-summary" className="text-sm font-medium">
          {recommended ? 'Recommended settings' : 'Your settings'}
        </h3>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          <li>
            {tries > 1
              ? `A failed run is tried again, up to ${tries} tries in total`
              : 'A failed run is not tried again'}
          </li>
          <li>Each try stops after {formatDuration(Number(values.timeoutSeconds))}</li>
          <li>{CONCURRENCY_SENTENCES[values.concurrencyPolicy]}</li>
          <li>
            Every result is kept in the run history
            {values.outputWebhook && values.outputUrl ? `, and sent to ${values.outputUrl}` : ''}
            {chained ? `. Then “${chained}” runs` : ''}
          </li>
        </ul>
      </section>

      <MoreOptions label="Change these settings" defaultOpen={!recommended} forceOpen={hasError}>
        <div className="grid gap-8 xl:grid-cols-2">
          <section aria-labelledby="extras-failures" className="space-y-4">
            <div>
              <h3 id="extras-failures" className="text-sm font-medium">
                If a run fails
              </h3>
              <p className="text-sm text-muted-foreground">Aivanta waits a little, then tries again</p>
            </div>
            <FieldGroup>
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField control={control} name="maxAttempts" label="Tries in total" inputMode="numeric" />
                <SelectField
                  control={control}
                  name="backoff"
                  label="Wait between tries"
                  options={[
                    { value: 'exponential', label: 'Longer each time' },
                    { value: 'fixed', label: 'The same each time' },
                  ]}
                />
                <DurationField control={control} name="initialDelaySeconds" label="First wait" />
                <DurationField control={control} name="maxDelaySeconds" label="Longest wait" />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <DurationField
                  control={control}
                  name="timeoutSeconds"
                  label="Stop a try after"
                  units={['seconds', 'minutes']}
                  description="From 10 seconds to 1 hour"
                />
                <SelectField
                  control={control}
                  name="concurrencyPolicy"
                  label="If the last run is still going"
                  options={Object.entries(CONCURRENCY_LABELS).map(([value, label]) => ({ value, label }))}
                />
              </div>
            </FieldGroup>
          </section>

          <section aria-labelledby="extras-after" className="space-y-4">
            <div>
              <h3 id="extras-after" className="text-sm font-medium">
                After a run
              </h3>
              <p className="text-sm text-muted-foreground">Every result is kept. You can also pass it on</p>
            </div>
            <FieldGroup>
              <SwitchField
                control={control}
                name="outputWebhook"
                label="Send the result to another app"
                description="Aivanta posts the result to a web address, as JSON or in your own format"
              />
              {values.outputWebhook ? (
                <>
                  <TextField
                    control={control}
                    name="outputUrl"
                    label="Web address (URL)"
                    type="url"
                    placeholder="https://example.com/hooks/aivanta"
                  />
                  <TextField
                    control={control}
                    name="outputHeadersText"
                    label="Headers"
                    multiline
                    rows={2}
                    placeholder="Authorization: Bearer …"
                    description="Optional. One per line, as Name: value."
                  />
                  <TextField
                    control={control}
                    name="outputBodyTemplate"
                    label="Body"
                    multiline
                    rows={3}
                    placeholder='{"text": "{{ output }}"}'
                    description="Optional. Use {{ output }}, {{ run.id }} and {{ trigger.name }}."
                  />
                  <p className="flex gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
                    <TriangleAlertIcon
                      aria-hidden="true"
                      className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400"
                    />
                    If a run is tried again or recovered after a crash, this address can receive the same
                    result more than once. Each request carries the same Idempotency-Key header, so the other
                    app can ignore repeats.
                  </p>
                </>
              ) : null}
              <SelectField
                control={control}
                name="chainTriggerId"
                label="Then run"
                options={chainOptions}
                description="Another trigger, given this run’s result"
              />
            </FieldGroup>
          </section>
        </div>
      </MoreOptions>
    </div>
  );
}
