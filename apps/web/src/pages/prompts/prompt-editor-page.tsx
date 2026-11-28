import { zodResolver } from '@hookform/resolvers/zod';
import { type PromptDetail, outputFormatSchema } from '@triggerx/shared';
import { SaveIcon } from 'lucide-react';
import { useEffect, useId } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { Link, useParams } from 'react-router';
import { toast } from 'sonner';
import { z } from 'zod';
import { CodeEditor } from '@/components/common/code-editor';
import { SelectField, TextField } from '@/components/common/form-fields';
import { PageHeader } from '@/components/common/page-header';
import { ErrorState, PageSkeleton } from '@/components/common/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { usePrompt, useProviders } from '@/lib/api/hooks';
import { formatDateTime } from '@/lib/format';

const promptFormSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(100),
  description: z.string().max(500),
  systemPrompt: z.string().max(20_000),
  template: z.string().trim().min(1, 'The template cannot be empty').max(50_000),
  connectionId: z.string().min(1, 'Choose a provider connection'),
  model: z.string().trim().min(1, 'Model is required').max(120),
  temperature: z.number({ error: 'Enter a number' }).min(0, 'Minimum is 0').max(2, 'Maximum is 2'),
  maxTokens: z
    .number({ error: 'Enter a number' })
    .int('Whole numbers only')
    .min(1, 'Minimum is 1')
    .max(200_000),
  outputFormat: outputFormatSchema,
});
type PromptForm = z.infer<typeof promptFormSchema>;

const EMPTY: PromptForm = {
  name: '',
  description: '',
  systemPrompt: '',
  template: 'Summarise the following for {{audience}}:\n\n{{input}}',
  connectionId: '',
  model: '',
  temperature: 0.7,
  maxTokens: 1024,
  outputFormat: 'markdown',
};

const toForm = (p: PromptDetail): PromptForm => ({
  name: p.name,
  description: p.description,
  systemPrompt: p.systemPrompt,
  template: p.template,
  connectionId: p.connection?.id ?? '',
  model: p.model ?? '',
  temperature: p.temperature,
  maxTokens: p.maxTokens,
  outputFormat: p.outputFormat,
});

/** Variables referenced as {{name}} or {{name | filter}} in the template. */
export function detectVariables(template: string): string[] {
  const names = [...template.matchAll(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1] as string);
  return [...new Set(names)];
}

export function PromptEditorPage() {
  const { promptId } = useParams();
  const isNew = !promptId;
  const { data: prompt, isPending, error, refetch } = usePrompt(promptId);
  const providers = useProviders();
  const templateId = useId();
  const form = useForm<PromptForm>({ resolver: zodResolver(promptFormSchema), defaultValues: EMPTY });
  const { control, handleSubmit, reset } = form;
  const template = useWatch({ control, name: 'template' });

  useEffect(() => {
    if (prompt) reset(toForm(prompt));
  }, [prompt, reset]);

  if (!isNew && error) {
    return (
      <>
        <PageHeader title="Prompt" />
        <ErrorState title="Could not load this prompt" error={error} onRetry={() => void refetch()} />
      </>
    );
  }
  if (!isNew && isPending) return <PageSkeleton />;

  const onSubmit = handleSubmit((values) => {
    toast.success(isNew ? `Prompt "${values.name}" created` : `Saved a new version of "${values.name}"`);
    reset(values);
  });

  const variables = detectVariables(template);

  return (
    <>
      <PageHeader
        title={isNew ? 'New prompt' : (prompt?.name ?? 'Prompt')}
        description={isNew ? 'A reusable, versioned prompt template.' : `Version ${prompt?.latestVersion}`}
      />
      <Tabs defaultValue="editor">
        <TabsList>
          <TabsTrigger value="editor">Editor</TabsTrigger>
          {!isNew ? <TabsTrigger value="versions">Versions</TabsTrigger> : null}
        </TabsList>
        <TabsContent value="editor" className="pt-2">
          <form onSubmit={onSubmit} noValidate className="grid gap-6 lg:grid-cols-3">
            <div className="space-y-6 lg:col-span-2">
              <Card>
                <CardHeader>
                  <CardTitle>Template</CardTitle>
                  <CardDescription>
                    Use <code>{'{{variable}}'}</code> placeholders. Values come from the trigger input.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <FieldGroup>
                    <TextField
                      control={control}
                      name="systemPrompt"
                      label="System prompt"
                      multiline
                      rows={3}
                    />
                    <Controller
                      control={control}
                      name="template"
                      render={({ field, fieldState }) => (
                        <Field data-invalid={fieldState.invalid || undefined}>
                          <FieldLabel id={templateId}>Prompt template</FieldLabel>
                          <CodeEditor
                            value={field.value}
                            onChange={field.onChange}
                            label="Prompt template"
                            minHeight="14rem"
                          />
                          <FieldError errors={[fieldState.error]} />
                        </Field>
                      )}
                    />
                  </FieldGroup>
                </CardContent>
              </Card>
            </div>
            <div className="space-y-6">
              <Card>
                <CardHeader>
                  <CardTitle>Details</CardTitle>
                </CardHeader>
                <CardContent>
                  <FieldGroup>
                    <TextField control={control} name="name" label="Name" />
                    <TextField control={control} name="description" label="Description" multiline rows={2} />
                  </FieldGroup>
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>Model</CardTitle>
                </CardHeader>
                <CardContent>
                  <FieldGroup>
                    <SelectField
                      control={control}
                      name="connectionId"
                      label="Provider connection"
                      options={(providers.data?.items ?? []).map((p) => ({ value: p.id, label: p.name }))}
                    />
                    <TextField control={control} name="model" label="Model" placeholder="e.g. gpt-4.1" />
                    <div className="grid grid-cols-2 gap-4">
                      <TextField control={control} name="temperature" label="Temperature" type="number" />
                      <TextField control={control} name="maxTokens" label="Max tokens" type="number" />
                    </div>
                    <SelectField
                      control={control}
                      name="outputFormat"
                      label="Output format"
                      options={outputFormatSchema.options.map((value) => ({
                        value,
                        label: value.toUpperCase(),
                      }))}
                    />
                  </FieldGroup>
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>Variables</CardTitle>
                  <CardDescription>Detected from the template.</CardDescription>
                </CardHeader>
                <CardContent>
                  {variables.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No variables used.</p>
                  ) : (
                    <ul className="flex flex-wrap gap-1.5" aria-label="Detected variables">
                      {variables.map((name) => (
                        <li key={name}>
                          <Badge variant="secondary" className="font-mono">
                            {name}
                          </Badge>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
              <div className="flex gap-2">
                <Button type="submit">
                  <SaveIcon aria-hidden="true" />
                  {isNew ? 'Create prompt' : 'Save version'}
                </Button>
                <Button variant="outline" asChild>
                  <Link to="/prompts">Cancel</Link>
                </Button>
              </div>
            </div>
          </form>
        </TabsContent>
        {prompt ? (
          <TabsContent value="versions" className="pt-2">
            <ol className="divide-y rounded-lg border" aria-label="Version history">
              {prompt.versions.map((version) => (
                <li key={version.version} className="flex flex-wrap items-center justify-between gap-2 p-3">
                  <div>
                    <p className="font-medium">Version {version.version}</p>
                    <p className="text-sm text-muted-foreground">{version.note}</p>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {version.author} · {formatDateTime(version.createdAt)}
                  </p>
                </li>
              ))}
            </ol>
          </TabsContent>
        ) : null}
      </Tabs>
    </>
  );
}

export { PromptEditorPage as Component };
