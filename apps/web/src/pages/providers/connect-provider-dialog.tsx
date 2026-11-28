import { zodResolver } from '@hookform/resolvers/zod';
import {
  type CreateProviderConnection,
  PROVIDER_LABELS,
  createProviderConnectionSchema,
  providerTypeSchema,
} from '@triggerx/shared';
import { PlugIcon } from 'lucide-react';
import { useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { toast } from 'sonner';
import { SelectField, TextField } from '@/components/common/form-fields';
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
import { FieldGroup } from '@/components/ui/field';
import { ApiRequestError, describeError } from '@/lib/api/client';
import { useCreateProvider } from '@/lib/api/hooks';

const DEFAULTS: CreateProviderConnection = {
  name: '',
  type: 'openai',
  baseUrl: '',
  apiKey: '',
  defaultModel: '',
};

export function ConnectProviderDialog() {
  const [open, setOpen] = useState(false);
  const createProvider = useCreateProvider();
  const form = useForm<CreateProviderConnection>({
    resolver: zodResolver(createProviderConnectionSchema),
    defaultValues: DEFAULTS,
  });
  const type = useWatch({ control: form.control, name: 'type' });

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const created = await createProvider.mutateAsync(values);
      toast.success(`Connected "${created.name}"`);
      form.reset(DEFAULTS);
      setOpen(false);
    } catch (error) {
      if (error instanceof ApiRequestError && Array.isArray(error.details)) {
        for (const issue of error.details as { path: string; message: string }[]) {
          form.setError(issue.path as keyof CreateProviderConnection, { message: issue.message });
        }
      } else {
        toast.error(describeError(error));
      }
    }
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) form.reset(DEFAULTS);
      }}
    >
      <DialogTrigger asChild>
        <Button>
          <PlugIcon aria-hidden="true" />
          Connect provider
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={onSubmit} noValidate className="space-y-6">
          <DialogHeader>
            <DialogTitle>Connect an AI provider</DialogTitle>
            <DialogDescription>
              Your API key is encrypted at rest and is never shown again after saving.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <TextField
              control={form.control}
              name="name"
              label="Connection name"
              placeholder="OpenAI production"
            />
            <SelectField
              control={form.control}
              name="type"
              label="Provider"
              options={providerTypeSchema.options.map((value) => ({ value, label: PROVIDER_LABELS[value] }))}
            />
            {type === 'openai_compatible' ? (
              <TextField
                control={form.control}
                name="baseUrl"
                label="Base URL"
                type="url"
                placeholder="http://localhost:11434/v1"
                description="For Ollama, LM Studio, Groq and other OpenAI-compatible endpoints."
              />
            ) : null}
            {type !== 'mock' ? (
              <TextField
                control={form.control}
                name="apiKey"
                label={type === 'openai_compatible' ? 'API key (optional)' : 'API key'}
                type="password"
                autoComplete="off"
              />
            ) : null}
            <TextField control={form.control} name="defaultModel" label="Default model (optional)" />
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={createProvider.isPending}>
              {createProvider.isPending ? 'Connecting…' : 'Connect'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
