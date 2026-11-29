// Create or edit a provider connection. The form adapts to the provider: a base URL only for
// OpenAI-compatible endpoints, an optional key for keyless types, and "leave blank to keep" when
// editing (the stored key is never sent back to the browser).
import { zodResolver } from '@hookform/resolvers/zod';
import {
  CUSTOM_ENDPOINT_PROVIDERS,
  KEYLESS_PROVIDERS,
  PROVIDER_LABELS,
  type ProviderConnection,
  type ProviderDefaultParams,
  type ProviderType,
  providerTypeSchema,
} from '@triggerx/shared';
import { type ReactNode, useState } from 'react';
import { Controller, type UseFormReturn, useForm, useWatch } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { SelectField, SwitchField, TextField } from '@/components/common/form-fields';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { FieldDescription, FieldGroup, FieldLegend, FieldSet } from '@/components/ui/field';
import { ApiRequestError, describeError } from '@/lib/api/client';
import { useCreateProvider } from '@/lib/api/hooks';
import { useUpdateProvider } from '@/lib/api/provider-hooks';
import { ModelPicker } from './model-picker';
import { PROVIDER_HELP } from './provider-meta';
import { TestConnectionPanel } from './test-connection';

const optionalNumber = (max: number, label: string, integer = false) =>
  z
    .string()
    .trim()
    .refine(
      (v) => {
        if (v === '') return true;
        const n = Number(v);
        return Number.isFinite(n) && n >= (integer ? 1 : 0) && n <= max && (!integer || Number.isInteger(n));
      },
      `${label} must be ${integer ? 'a whole number from 1' : 'a number from 0'} to ${max.toLocaleString()}`,
    );

const formSchema = z.object({
  mode: z.enum(['create', 'edit']),
  hasStoredKey: z.boolean(),
  name: z.string().trim().min(1, 'Name is required').max(80, 'Name must be at most 80 characters'),
  type: providerTypeSchema,
  baseUrl: z.string().trim().max(500),
  apiKey: z.string().trim().max(500),
  removeApiKey: z.boolean(),
  defaultModel: z.string().trim().max(200),
  temperature: optionalNumber(2, 'Temperature'),
  maxTokens: optionalNumber(1_000_000, 'Max tokens', true),
  topP: optionalNumber(1, 'Top P'),
  maxConcurrent: optionalNumber(1_000, 'At most at once', true),
  requestsPerMinute: optionalNumber(100_000, 'Requests per minute', true),
  enabled: z.boolean(),
});
type FormValues = z.infer<typeof formSchema>;

const refinedSchema = formSchema.superRefine((v, ctx) => {
  if (CUSTOM_ENDPOINT_PROVIDERS.includes(v.type)) {
    if (!v.baseUrl) ctx.addIssue({ code: 'custom', path: ['baseUrl'], message: 'Base URL is required' });
    else if (!/^https?:\/\/\S+$/i.test(v.baseUrl))
      ctx.addIssue({ code: 'custom', path: ['baseUrl'], message: 'Enter an http:// or https:// URL' });
  }
  const needsKey = !KEYLESS_PROVIDERS.includes(v.type) && (v.mode === 'create' || !v.hasStoredKey);
  if (needsKey && !v.apiKey) {
    ctx.addIssue({ code: 'custom', path: ['apiKey'], message: 'API key is required for this provider' });
  }
});

const toNumber = (value: string) => (value === '' ? null : Number(value));
const fromNumber = (value: number | null | undefined) =>
  value === null || value === undefined ? '' : String(value);

function valuesFor(connection?: ProviderConnection): FormValues {
  return {
    mode: connection ? 'edit' : 'create',
    hasStoredKey: Boolean(connection?.keyPreview),
    name: connection?.name ?? '',
    type: connection?.type ?? 'openai',
    baseUrl: connection?.baseUrl ?? '',
    apiKey: '',
    removeApiKey: false,
    defaultModel: connection?.defaultModel ?? '',
    temperature: fromNumber(connection?.defaultParams.temperature),
    maxTokens: fromNumber(connection?.defaultParams.maxTokens),
    topP: fromNumber(connection?.defaultParams.topP),
    maxConcurrent: fromNumber(connection?.limits.maxConcurrent),
    requestsPerMinute: fromNumber(connection?.limits.requestsPerMinute),
    enabled: connection?.enabled ?? true,
  };
}

function applyApiError(form: UseFormReturn<FormValues>, error: unknown) {
  if (error instanceof ApiRequestError && Array.isArray(error.details)) {
    for (const issue of error.details as { path: string; message: string }[]) {
      const field = issue.path.replace(/^body\./, '').replace(/^(defaultParams|limits)\./, '');
      if (field in formSchema.shape) form.setError(field as keyof FormValues, { message: issue.message });
      else toast.error(issue.message);
    }
    return;
  }
  toast.error(describeError(error));
}

export function ProviderFormDialog({
  connection,
  trigger,
}: {
  connection?: ProviderConnection;
  trigger: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const createProvider = useCreateProvider();
  const updateProvider = useUpdateProvider();
  const form = useForm<FormValues>({
    resolver: zodResolver(refinedSchema),
    defaultValues: valuesFor(connection),
  });
  const type = useWatch({ control: form.control, name: 'type' }) as ProviderType;
  const removeApiKey = useWatch({ control: form.control, name: 'removeApiKey' });
  const editing = Boolean(connection);
  const customEndpoint = CUSTOM_ENDPOINT_PROVIDERS.includes(type);
  const keyless = KEYLESS_PROVIDERS.includes(type);
  const pending = createProvider.isPending || updateProvider.isPending;

  const onSubmit = form.handleSubmit(async (values) => {
    const defaultParams: ProviderDefaultParams = {
      temperature: toNumber(values.temperature),
      maxTokens: toNumber(values.maxTokens),
      topP: toNumber(values.topP),
    };
    const limits = {
      maxConcurrent: toNumber(values.maxConcurrent),
      requestsPerMinute: toNumber(values.requestsPerMinute),
    };
    try {
      if (connection) {
        await updateProvider.mutateAsync({
          id: connection.id,
          name: values.name,
          ...(customEndpoint ? { baseUrl: values.baseUrl } : {}),
          ...(values.apiKey ? { apiKey: values.apiKey } : {}),
          ...(values.removeApiKey && !values.apiKey ? { removeApiKey: true } : {}),
          defaultModel: values.defaultModel || null,
          defaultParams,
          limits,
          enabled: values.enabled,
        });
        toast.success(`Saved "${values.name}"`);
        form.reset({
          ...values,
          apiKey: '',
          removeApiKey: false,
          hasStoredKey: Boolean(values.apiKey) || (values.hasStoredKey && !values.removeApiKey),
        });
      } else {
        const created = await createProvider.mutateAsync({
          name: values.name,
          type: values.type,
          ...(customEndpoint ? { baseUrl: values.baseUrl } : {}),
          ...(values.apiKey && type !== 'mock' ? { apiKey: values.apiKey } : {}),
          ...(values.defaultModel ? { defaultModel: values.defaultModel } : {}),
          defaultParams,
          limits,
        });
        toast.success(`Connected "${created.name}". Test it to confirm the key works.`);
        setOpen(false);
        form.reset(valuesFor());
      }
    } catch (error) {
      applyApiError(form, error);
    }
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) form.reset(valuesFor(connection));
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={onSubmit} noValidate className="space-y-6">
          <DialogHeader>
            <DialogTitle>{editing ? `Edit ${connection?.name}` : 'Connect an AI provider'}</DialogTitle>
            <DialogDescription>
              API keys are encrypted at rest and never shown again after saving.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            {editing ? (
              <p className="text-sm">
                <span className="text-muted-foreground">Provider: </span>
                {PROVIDER_LABELS[type]}
              </p>
            ) : (
              <SelectField
                control={form.control}
                name="type"
                label="Provider"
                options={providerTypeSchema.options.map((value) => ({
                  value,
                  label: PROVIDER_LABELS[value],
                }))}
              />
            )}
            <TextField
              control={form.control}
              name="name"
              label="Connection name"
              placeholder="OpenAI production"
            />
            {customEndpoint ? (
              <TextField
                control={form.control}
                name="baseUrl"
                label="Base URL"
                type="url"
                placeholder="http://localhost:11434/v1"
                description="Any OpenAI-compatible endpoint (Ollama, LM Studio, vLLM, Groq…). Local or private addresses need the admin setting on the Providers page."
              />
            ) : null}
            {type !== 'mock' ? (
              <TextField
                control={form.control}
                name="apiKey"
                type="password"
                autoComplete="off"
                label={editing ? 'Replace API key' : keyless ? 'API key (optional)' : 'API key'}
                placeholder={
                  editing && connection?.keyPreview
                    ? `Leave blank to keep ${connection.keyPreview}`
                    : undefined
                }
                description={PROVIDER_HELP[type].key}
              />
            ) : null}
            {editing && keyless && connection?.keyPreview && !removeApiKey ? (
              <Button
                type="button"
                variant="link"
                className="h-auto justify-start p-0"
                onClick={() => form.setValue('removeApiKey', true, { shouldDirty: true })}
              >
                Remove the stored key
              </Button>
            ) : null}
            {removeApiKey ? (
              <p className="text-sm text-muted-foreground" role="status">
                The stored key will be removed when you save.
              </p>
            ) : null}
            <Controller
              control={form.control}
              name="defaultModel"
              render={({ field, fieldState }) => (
                <ModelPicker
                  connectionId={connection?.id}
                  value={field.value}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  error={fieldState.error}
                  placeholder={PROVIDER_HELP[type].model}
                />
              )}
            />
            <FieldSet>
              <FieldLegend variant="label">Default parameters</FieldLegend>
              <FieldDescription>Leave blank to use the provider default.</FieldDescription>
              <div className="grid gap-4 sm:grid-cols-3">
                <TextField control={form.control} name="temperature" label="Temperature" placeholder="0–2" />
                <TextField control={form.control} name="maxTokens" label="Max tokens" placeholder="1024" />
                <TextField control={form.control} name="topP" label="Top P" placeholder="0–1" />
                <TextField
                  control={form.control}
                  name="maxConcurrent"
                  label="At most at once"
                  placeholder="No limit"
                  description="Requests running together, across all workers."
                />
                <TextField
                  control={form.control}
                  name="requestsPerMinute"
                  label="Requests per minute"
                  placeholder="No limit"
                />
              </div>
            </FieldSet>
            {editing ? (
              <SwitchField
                control={form.control}
                name="enabled"
                label="Enabled"
                description="Disabled connections cannot be used by prompts or runs."
              />
            ) : null}
          </FieldGroup>
          {connection ? (
            <TestConnectionPanel connection={connection} unsaved={form.formState.isDirty} />
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              {editing ? 'Close' : 'Cancel'}
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? 'Saving…' : editing ? 'Save changes' : 'Connect'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
