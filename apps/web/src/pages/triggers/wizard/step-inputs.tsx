// Step 3: input mapping (P6-05). Each prompt variable gets a fixed value, a template over the
// firing context, or nothing (its default, or the "Run now" input for manual triggers).
import type { PromptVariable, TriggerType } from '@triggerx/shared';
import { useEffect, useId } from 'react';
import { Controller, type UseFormReturn, useWatch } from 'react-hook-form';
import { ErrorState } from '@/components/common/states';
import { Badge } from '@/components/ui/badge';
import { FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { type InputRow, type TriggerFormValues, inputRowsFor } from './trigger-form';
import { useTargetVariables } from './use-target-variables';

const CONTEXT_HELP: Record<TriggerType, { expression: string; meaning: string }[]> = {
  manual: [
    { expression: '{{ payload.<field> }}', meaning: 'a value sent with an API run request' },
    { expression: '{{ trigger.firedAt }}', meaning: 'when the run started' },
  ],
  schedule: [
    { expression: '{{ trigger.firedAt }}', meaning: 'the scheduled time of this run' },
    { expression: '{{ trigger.name }}', meaning: 'this trigger’s name' },
  ],
  webhook: [
    { expression: '{{ payload.<field> }}', meaning: 'a field of the JSON request body' },
    { expression: '{{ payload.text }}', meaning: 'the body, when it is plain text' },
    { expression: '{{ trigger.firedAt }}', meaning: 'when the request arrived' },
  ],
  event: [
    { expression: '{{ upstream.output }}', meaning: 'the previous run’s output' },
    { expression: '{{ upstream.status }}', meaning: 'succeeded or failed' },
    { expression: '{{ trigger.firedAt }}', meaning: 'when this run started' },
  ],
};

const PLACEHOLDER: Record<TriggerType, string> = {
  manual: '{{ payload.topic }}',
  schedule: 'Summary for {{ trigger.firedAt }}',
  webhook: '{{ payload.subject }}',
  event: '{{ upstream.output }}',
};

function StaticValueInput({
  variable,
  id,
  value,
  onChange,
  invalid,
}: {
  variable: PromptVariable;
  id: string;
  value: string;
  onChange: (value: string) => void;
  invalid: boolean;
}) {
  const choices =
    variable.type === 'enum' ? variable.options : variable.type === 'boolean' ? ['true', 'false'] : null;
  if (choices) {
    return (
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="w-full" aria-invalid={invalid || undefined}>
          <SelectValue placeholder="Choose a value" />
        </SelectTrigger>
        <SelectContent>
          {choices.map((choice) => (
            <SelectItem key={choice} value={choice}>
              {choice}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }
  if (variable.type === 'json') {
    return (
      <Textarea
        id={id}
        rows={3}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="font-mono text-xs"
        placeholder='{"key": "value"}'
        aria-invalid={invalid || undefined}
      />
    );
  }
  return (
    <Input
      id={id}
      value={value}
      inputMode={variable.type === 'number' ? 'decimal' : undefined}
      onChange={(e) => onChange(e.target.value)}
      aria-invalid={invalid || undefined}
    />
  );
}

function InputRowEditor({
  form,
  index,
  variable,
  type,
}: {
  form: UseFormReturn<TriggerFormValues>;
  index: number;
  variable: PromptVariable;
  type: TriggerType;
}) {
  const id = useId();
  const source = useWatch({ control: form.control, name: `inputs.${index}.source` });
  const leaveLabel =
    variable.defaultValue !== null
      ? `Use the default (${variable.defaultValue.length > 24 ? `${variable.defaultValue.slice(0, 24)}…` : variable.defaultValue})`
      : type === 'manual'
        ? 'Ask when run'
        : 'Leave empty';

  return (
    <li className="grid gap-3 rounded-lg border p-3 sm:grid-cols-[minmax(0,180px)_minmax(0,1fr)]">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="secondary" className="font-mono">
            {variable.name}
          </Badge>
          {variable.required ? <Badge variant="outline">Required</Badge> : null}
        </div>
        <p className="text-xs text-muted-foreground">
          {variable.type === 'enum' ? `One of: ${variable.options.join(', ')}` : variable.type}
          {variable.description ? `. ${variable.description}` : ''}
        </p>
      </div>
      <div className="min-w-0 space-y-2">
        <Controller
          control={form.control}
          name={`inputs.${index}.source`}
          render={({ field }) => (
            <Select value={field.value} onValueChange={(v) => field.onChange(v as InputRow['source'])}>
              <SelectTrigger className="w-full sm:w-56" aria-label={`How ${variable.name} is filled`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="default">{leaveLabel}</SelectItem>
                <SelectItem value="static">Fixed value</SelectItem>
                <SelectItem value="template">Template</SelectItem>
              </SelectContent>
            </Select>
          )}
        />
        {source !== 'default' ? (
          <Controller
            control={form.control}
            name={`inputs.${index}.text`}
            render={({ field, fieldState }) => (
              <div className="space-y-1">
                <Label htmlFor={id} className="sr-only">
                  {source === 'template' ? `Template for ${variable.name}` : `Value of ${variable.name}`}
                </Label>
                {source === 'template' ? (
                  <Input
                    id={id}
                    value={field.value}
                    onChange={field.onChange}
                    onBlur={field.onBlur}
                    spellCheck={false}
                    placeholder={PLACEHOLDER[type]}
                    className="font-mono text-xs"
                    aria-invalid={fieldState.invalid || undefined}
                  />
                ) : (
                  <StaticValueInput
                    variable={variable}
                    id={id}
                    value={field.value}
                    onChange={field.onChange}
                    invalid={fieldState.invalid}
                  />
                )}
                <FieldError errors={[fieldState.error]} />
              </div>
            )}
          />
        ) : null}
      </div>
    </li>
  );
}

export function StepInputs({ form }: { form: UseFormReturn<TriggerFormValues> }) {
  const { control } = form;
  const [type, promptId, versionPolicy, pinnedVersion, rows, targetType] = useWatch({
    control,
    name: ['type', 'promptId', 'versionPolicy', 'pinnedVersion', 'inputs', 'targetType'],
  });
  const { variables, isLoading, error } = useTargetVariables(
    promptId,
    versionPolicy,
    pinnedVersion,
    targetType,
  );

  // Keep one row per variable of the chosen version. Added rows are not an edit by the user, so
  // they do not mark the form as changed (opening an existing trigger stays "no unsaved changes").
  useEffect(() => {
    if (!variables) return;
    const current = form.getValues('inputs');
    const next = inputRowsFor(variables, current);
    if (JSON.stringify(next) !== JSON.stringify(current)) form.setValue('inputs', next);
  }, [variables, form]);

  if (error) return <ErrorState title="Could not load the prompt’s variables" error={error} />;
  if (isLoading || !variables) {
    return (
      <div className="space-y-2">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }
  if (variables.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        This prompt has no variables, so there is nothing to fill in.
      </p>
    );
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_260px]">
      <ul className="space-y-3" aria-label="Prompt variables">
        {variables.map((variable) => {
          const index = rows.findIndex((row) => row.name === variable.name);
          return index < 0 ? null : (
            <InputRowEditor key={variable.name} form={form} index={index} variable={variable} type={type} />
          );
        })}
      </ul>
      <aside className="h-fit space-y-2 rounded-lg border bg-muted/30 p-4 text-sm">
        <h3 className="font-medium">Available in templates</h3>
        <dl className="space-y-2">
          {CONTEXT_HELP[type].map((item) => (
            <div key={item.expression}>
              <dt className="font-mono text-xs break-all">{item.expression}</dt>
              <dd className="text-xs text-muted-foreground">{item.meaning}</dd>
            </div>
          ))}
        </dl>
        {type === 'manual' ? (
          <p className="text-xs text-muted-foreground">
            Required variables left empty are asked for when you press Run now.
          </p>
        ) : null}
      </aside>
    </div>
  );
}
