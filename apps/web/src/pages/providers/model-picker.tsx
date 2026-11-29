// Default-model input: suggests the models the provider reports (cached for an hour on the server)
// and always accepts a typed model ID, so a provider without model listing still works (P4-07).
import { RefreshCwIcon } from 'lucide-react';
import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { describeError } from '@/lib/api/client';
import { useProviderModels, useRefreshProviderModels } from '@/lib/api/provider-hooks';
import { formatRelative } from '@/lib/format';

export function ModelPicker({
  connectionId,
  value,
  onChange,
  onBlur,
  error,
  placeholder,
  label = 'Default model',
}: {
  /** Saved connection to load models from; omitted while creating a connection. */
  connectionId?: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  error?: { message?: string };
  placeholder?: string;
  label?: string;
}) {
  const id = useId();
  const listId = `${id}-models`;
  const statusId = `${id}-status`;
  const models = useProviderModels(connectionId);
  const refresh = useRefreshProviderModels();
  const data = models.data;

  let status: string;
  if (!connectionId) status = 'Save the connection to load its models, or type a model ID.';
  else if (models.isPending || refresh.isPending) status = 'Loading models…';
  else if (models.error)
    status = `Could not load models (${describeError(models.error)}). Type a model ID instead.`;
  else if (data?.error) status = `Could not load models: ${data.error.message} Type a model ID instead.`;
  else if (data && data.models.length === 0) status = 'The provider reported no models. Type a model ID.';
  else if (data)
    status = `${data.models.length} models available${data.fetchedAt ? ` · updated ${formatRelative(data.fetchedAt)}` : ''}. Pick one or type an ID.`;
  else status = '';

  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="flex gap-2">
        <Input
          id={id}
          list={data?.models.length ? listId : undefined}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={statusId}
        />
        {connectionId ? (
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="Reload models from the provider"
            disabled={refresh.isPending}
            onClick={() => refresh.mutate(connectionId)}
          >
            <RefreshCwIcon aria-hidden="true" className={refresh.isPending ? 'animate-spin' : undefined} />
          </Button>
        ) : null}
      </div>
      {data?.models.length ? (
        <datalist id={listId}>
          {data.models.map((model) => (
            <option key={model.id} value={model.id}>
              {model.name === model.id ? undefined : model.name}
            </option>
          ))}
        </datalist>
      ) : null}
      <FieldDescription id={statusId} aria-live="polite">
        {status}
      </FieldDescription>
      <FieldError errors={[error]} />
    </Field>
  );
}
