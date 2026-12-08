// Step 5 (Save): name the trigger and check every choice before saving.
import type { PromptVariable } from '@aivanta/shared';
import { type ReactNode, useMemo } from 'react';
import { type UseFormReturn, useWatch } from 'react-hook-form';
import { SwitchField, TextField } from '@/components/common/form-fields';
import { Button } from '@/components/ui/button';
import { FieldGroup } from '@/components/ui/field';
import { useTriggers } from '@/lib/api/hooks';
import { useSchedulePreview } from '@/lib/api/trigger-hooks';
import { CONCURRENCY_LABELS, triesSummary } from './step-policies';
import { TYPE_CHOICES } from './step-when';
import { type TriggerFormValues, scheduleFromForm } from './trigger-form';
import type { StepId } from './trigger-wizard';

function Row({ label, children, onEdit }: { label: string; children: ReactNode; onEdit: () => void }) {
  return (
    <div className="grid gap-1 py-3 sm:grid-cols-[160px_minmax(0,1fr)_auto] sm:items-start sm:gap-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm break-words">{children}</dd>
      <dd>
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto p-0"
          onClick={onEdit}
          aria-label={`Change ${label.toLowerCase()}`}
        >
          Change
        </Button>
      </dd>
    </div>
  );
}

export function StepReview({
  form,
  promptName,
  variables,
  goTo,
}: {
  form: UseFormReturn<TriggerFormValues>;
  promptName: string | undefined;
  variables: PromptVariable[] | undefined;
  goTo: (step: StepId) => void;
}) {
  const { control } = form;
  const values = useWatch({ control }) as TriggerFormValues;
  const schedule = useMemo(() => (values.type === 'schedule' ? scheduleFromForm(values) : null), [values]);
  const preview = useSchedulePreview(schedule);
  const triggers = useTriggers();
  const nameOf = (id: string) => triggers.data?.items.find((t) => t.id === id)?.name ?? 'another trigger';
  const typeLabel = TYPE_CHOICES.find((c) => c.value === values.type)?.label ?? values.type;
  const scheduled = values.scheduleKind === 'once' ? 'Once' : 'Again and again';
  const mapped = values.inputs.filter((row) => row.source !== 'default');

  const when =
    values.type === 'schedule'
      ? (preview.data?.description ?? scheduled)
      : values.type === 'event'
        ? `After "${nameOf(values.eventSourceId)}" ${values.eventOn === 'success' ? 'succeeds' : values.eventOn === 'failure' ? 'fails' : 'finishes'}`
        : values.type === 'webhook'
          ? `When its web address is called${values.requireSignature ? ', signed requests only' : ''}`
          : typeLabel;
  const after = [
    'Kept in run history',
    values.outputWebhook && values.outputUrl ? `sent to ${values.outputUrl}` : null,
    values.chainTriggerId !== 'none' ? `then starts "${nameOf(values.chainTriggerId)}"` : null,
  ].filter(Boolean);

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,360px)_minmax(0,1fr)]">
      <FieldGroup>
        <TextField control={control} name="name" label="Name" placeholder="Weekday news briefing" />
        <TextField control={control} name="description" label="Description" multiline rows={2} />
        <TextField
          control={control}
          name="tagsText"
          label="Tags"
          placeholder="news, daily"
          description="Optional. Separate tags with commas."
        />
        <SwitchField
          control={control}
          name="enabled"
          label="Turn on now"
          description="A trigger that is off never runs"
        />
      </FieldGroup>
      <dl aria-label="Summary" className="divide-y self-start rounded-lg border px-4">
        <Row label="When" onEdit={() => goTo('when')}>
          {when}
        </Row>
        <Row label="What runs" onEdit={() => goTo('target')}>
          {promptName ?? 'Nothing chosen yet'}
          <span className="text-muted-foreground">
            {values.versionPolicy === 'pinned'
              ? `, pinned to version ${values.pinnedVersion}`
              : ', latest version'}
          </span>
        </Row>
        <Row label="Details" onEdit={() => goTo('inputs')}>
          {variables && variables.length === 0
            ? 'Nothing to fill in'
            : mapped.length === 0
              ? 'The default values'
              : mapped.map((row) => (
                  <span key={row.name} className="block">
                    <span className="font-mono text-xs">{row.name}</span>{' '}
                    <span className="text-muted-foreground">
                      {row.source === 'template' ? 'from' : '='}{' '}
                      {row.text.length > 60 ? `${row.text.slice(0, 60)}…` : row.text}
                    </span>
                  </span>
                ))}
        </Row>
        <Row label="If it fails" onEdit={() => goTo('policies')}>
          {triesSummary(values)}
          <span className="block text-muted-foreground">
            If the last run is still going: {CONCURRENCY_LABELS[values.concurrencyPolicy].toLowerCase()}
          </span>
        </Row>
        <Row label="After a run" onEdit={() => goTo('policies')}>
          {after.join(', ')}
        </Row>
      </dl>
    </div>
  );
}
