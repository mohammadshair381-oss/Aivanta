// Step 4: retries, timeout, overlap, and where results go (P6-10). Delivery starts in Phase 8.
import { TriangleAlertIcon } from 'lucide-react';
import { type UseFormReturn, useWatch } from 'react-hook-form';
import { SelectField, SwitchField, TextField } from '@/components/common/form-fields';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FieldGroup } from '@/components/ui/field';
import { useTriggers } from '@/lib/api/hooks';
import type { TriggerFormValues } from './trigger-form';

export const CONCURRENCY_LABELS = {
  allow: 'Run alongside each other',
  skip_if_running: 'Skip if one is still running',
  queue: 'Wait for the previous run',
} as const;

export function StepPolicies({
  form,
  triggerId,
}: {
  form: UseFormReturn<TriggerFormValues>;
  triggerId?: string;
}) {
  const { control } = form;
  const outputWebhook = useWatch({ control, name: 'outputWebhook' });
  const triggers = useTriggers();
  const chainOptions = [
    { value: 'none', label: 'Nothing' },
    ...(triggers.data?.items ?? [])
      .filter((t) => t.id !== triggerId)
      .map((t) => ({ value: t.id, label: t.name })),
  ];

  return (
    <div className="grid gap-6 xl:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>If a run fails</CardTitle>
          <CardDescription>
            Failed runs are tried again with a growing pause between attempts.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <div className="grid gap-4 sm:grid-cols-2">
              <TextField control={control} name="maxAttempts" label="Attempts in total" inputMode="numeric" />
              <SelectField
                control={control}
                name="backoff"
                label="Pause between attempts"
                options={[
                  { value: 'exponential', label: 'Doubles each time' },
                  { value: 'fixed', label: 'Stays the same' },
                ]}
              />
              <TextField
                control={control}
                name="initialDelaySeconds"
                label="First pause"
                inputMode="numeric"
                description="Seconds."
              />
              <TextField
                control={control}
                name="maxDelaySeconds"
                label="Longest pause"
                inputMode="numeric"
                description="Seconds."
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <TextField
                control={control}
                name="timeoutSeconds"
                label="Time limit per attempt"
                inputMode="numeric"
                description="Seconds, from 10 to 3,600."
              />
              <SelectField
                control={control}
                name="concurrencyPolicy"
                label="When runs overlap"
                options={Object.entries(CONCURRENCY_LABELS).map(([value, label]) => ({ value, label }))}
              />
            </div>
          </FieldGroup>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>After a run</CardTitle>
          <CardDescription>Every result is kept in the run history. You can also pass it on.</CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <SwitchField
              control={control}
              name="outputWebhook"
              label="Send the result to a URL"
              description="A POST request with the output as JSON, or your own body."
            />
            {outputWebhook ? (
              <>
                <TextField
                  control={control}
                  name="outputUrl"
                  label="URL"
                  type="url"
                  placeholder="https://example.com/hooks/triggerx"
                />
                <TextField
                  control={control}
                  name="outputHeadersText"
                  label="Headers"
                  multiline
                  rows={2}
                  placeholder="Authorization: Bearer …"
                  description="One per line, as Name: value."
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
                  If a run is retried or recovered after a crash, this URL can be called more than once. Each
                  request carries the same Idempotency-Key header, so the receiver can ignore repeats.
                </p>
              </>
            ) : null}
            <SelectField
              control={control}
              name="chainTriggerId"
              label="Then start"
              options={chainOptions}
              description="Another trigger to fire with this run’s output."
            />
          </FieldGroup>
        </CardContent>
      </Card>
    </div>
  );
}
