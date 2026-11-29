// Prompt editor (P5-10): template with highlighting, variables, model settings, playground and
// version history. Viewers and archived prompts are read-only.
import { zodResolver } from '@hookform/resolvers/zod';
import type { PromptDetail } from '@triggerx/shared';
import { ArchiveIcon, ArchiveRestoreIcon, CopyIcon, DownloadIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { type UseFormReturn, useForm, useFormState, useWatch } from 'react-hook-form';
import { useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { PageHeader } from '@/components/common/page-header';
import { ErrorState, PageSkeleton } from '@/components/common/states';
import { UnsavedChangesGuard } from '@/components/common/unsaved-changes-guard';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { FieldGroup } from '@/components/ui/field';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { TextField } from '@/components/common/form-fields';
import { ApiRequestError, describeError } from '@/lib/api/client';
import { usePrompt } from '@/lib/api/hooks';
import {
  fetchPromptExport,
  useCreatePrompt,
  useDuplicatePrompt,
  useSavePrompt,
  useSetPromptArchived,
} from '@/lib/api/prompt-hooks';
import { downloadJson } from '@/lib/download';
import { usePermissions } from '@/lib/permissions';
import { PlaygroundPanel } from './editor/playground-panel';
import {
  EMPTY_PROMPT_FORM,
  type PromptFormValues,
  formFromDetail,
  promptFormSchema,
  snapshotFromForm,
} from './editor/prompt-form';
import { SaveVersionDialog } from './editor/save-dialog';
import { SettingsPanel } from './editor/settings-panel';
import { TemplatePanel } from './editor/template-panel';
import { VariablesPanel } from './editor/variables-panel';
import { VersionsPanel } from './editor/versions-panel';

/** Show API field errors on the form; anything else becomes a toast. */
function applyApiError(form: UseFormReturn<PromptFormValues>, error: unknown) {
  if (error instanceof ApiRequestError && Array.isArray(error.details)) {
    const issues = error.details as Array<{ path: string; message: string }>;
    for (const issue of issues) {
      const field = issue.path.replace(/^body\./, '').split('.')[0] ?? '';
      const target =
        field === 'tags'
          ? 'tagsText'
          : field === 'settings'
            ? issue.path.includes('jsonSchema')
              ? 'jsonSchemaText'
              : 'model'
            : field;
      if (target in EMPTY_PROMPT_FORM)
        form.setError(target as keyof PromptFormValues, { message: issue.message });
    }
    toast.error(issues.map((i) => i.message).join('; '));
    return;
  }
  toast.error(describeError(error));
}

function DetailsCard({ form, readOnly }: { form: UseFormReturn<PromptFormValues>; readOnly: boolean }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Details</CardTitle>
      </CardHeader>
      <CardContent>
        <fieldset disabled={readOnly} className="contents">
          <FieldGroup>
            <TextField control={form.control} name="name" label="Name" />
            <TextField control={form.control} name="description" label="Description" multiline rows={2} />
            <TextField
              control={form.control}
              name="tagsText"
              label="Tags"
              placeholder="news, daily"
              description="Comma-separated."
            />
          </FieldGroup>
        </fieldset>
      </CardContent>
    </Card>
  );
}

function EditorForm({ prompt }: { prompt: PromptDetail | null }) {
  const navigate = useNavigate();
  const { canEdit } = usePermissions();
  const form = useForm<PromptFormValues>({
    resolver: zodResolver(promptFormSchema),
    defaultValues: prompt ? formFromDetail(prompt) : EMPTY_PROMPT_FORM,
  });
  const { isDirty } = useFormState({ control: form.control });
  const variables = useWatch({ control: form.control, name: 'variables' });
  const createPrompt = useCreatePrompt();
  const savePrompt = useSavePrompt();
  const duplicate = useDuplicatePrompt();
  const setArchived = useSetPromptArchived();
  // Set after creating a prompt; navigation waits until the reset form is no longer dirty.
  const [redirectTo, setRedirectTo] = useState<string | null>(null);
  useEffect(() => {
    if (redirectTo && !isDirty) void navigate(redirectTo, { replace: true });
  }, [redirectTo, isDirty, navigate]);
  const archived = prompt?.archived ?? false;
  const readOnly = !canEdit || archived;

  // A newer version from the server (save, restore) replaces the form content.
  const loadedVersion = useRef(prompt?.latestVersion);
  useEffect(() => {
    if (prompt && prompt.latestVersion !== loadedVersion.current) {
      loadedVersion.current = prompt.latestVersion;
      form.reset(formFromDetail(prompt));
    }
  }, [prompt, form]);

  const save = (note: string) =>
    new Promise<boolean>((resolve) => {
      void form.handleSubmit(
        async (values) => {
          try {
            if (prompt) {
              const saved = await savePrompt.mutateAsync({
                id: prompt.id,
                ...snapshotFromForm(values),
                note,
                baseVersion: prompt.latestVersion,
              });
              loadedVersion.current = saved.latestVersion;
              form.reset(formFromDetail(saved));
              toast.success(`Saved version ${saved.latestVersion}`);
            } else {
              const created = await createPrompt.mutateAsync({ ...snapshotFromForm(values), note });
              form.reset(formFromDetail(created));
              toast.success(`Prompt "${created.name}" created`);
              setRedirectTo(`/prompts/${created.id}`);
            }
            resolve(true);
          } catch (error) {
            applyApiError(form, error);
            resolve(false);
          }
        },
        () => {
          toast.error('Fix the highlighted fields first');
          resolve(false);
        },
      )();
    });

  const editor = (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="space-y-6 lg:col-span-2">
        <TemplatePanel control={form.control} readOnly={readOnly} />
        <VariablesPanel form={form} readOnly={readOnly} />
      </div>
      <div className="space-y-6">
        <DetailsCard form={form} readOnly={readOnly} />
        <SettingsPanel control={form.control} readOnly={readOnly} />
      </div>
    </div>
  );

  return (
    <>
      <UnsavedChangesGuard when={isDirty && !readOnly} />
      <PageHeader
        title={prompt ? prompt.name : 'New prompt'}
        description={
          prompt ? (
            <span className="flex flex-wrap items-center gap-2">
              Version {prompt.latestVersion}
              {archived ? <Badge variant="secondary">Archived — read-only</Badge> : null}
              {isDirty && !readOnly ? <Badge variant="outline">Unsaved changes</Badge> : null}
            </span>
          ) : (
            'A reusable, versioned prompt template.'
          )
        }
        actions={
          <div className="flex flex-wrap gap-2">
            {prompt ? (
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  void fetchPromptExport([prompt.id]).then(
                    (file) =>
                      downloadJson(
                        file,
                        `prompt-${prompt.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.json`,
                      ),
                    (error: unknown) => toast.error(describeError(error)),
                  )
                }
              >
                <DownloadIcon aria-hidden="true" />
                Export
              </Button>
            ) : null}
            {prompt && canEdit ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  disabled={duplicate.isPending}
                  onClick={() =>
                    duplicate.mutate(prompt.id, {
                      onSuccess: (copy) => {
                        toast.success(`Created "${copy.name}"`);
                        void navigate(`/prompts/${copy.id}`);
                      },
                      onError: (error) => toast.error(describeError(error)),
                    })
                  }
                >
                  <CopyIcon aria-hidden="true" />
                  Duplicate
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={setArchived.isPending}
                  onClick={() =>
                    setArchived.mutate(
                      { id: prompt.id, archived: !archived },
                      {
                        onSuccess: () => toast.success(archived ? 'Prompt restored' : 'Prompt archived'),
                        onError: (error) => toast.error(describeError(error)),
                      },
                    )
                  }
                >
                  {archived ? <ArchiveRestoreIcon aria-hidden="true" /> : <ArchiveIcon aria-hidden="true" />}
                  {archived ? 'Restore' : 'Archive'}
                </Button>
              </>
            ) : null}
            {!readOnly ? (
              <SaveVersionDialog
                nextVersion={(prompt?.latestVersion ?? 0) + 1}
                disabled={Boolean(prompt) && !isDirty}
                pending={savePrompt.isPending || createPrompt.isPending}
                onSave={save}
              />
            ) : null}
          </div>
        }
      />
      {prompt ? (
        <Tabs defaultValue="editor">
          <TabsList>
            <TabsTrigger value="editor">Editor</TabsTrigger>
            <TabsTrigger value="playground">Playground</TabsTrigger>
            <TabsTrigger value="versions">Versions ({prompt.versions.length})</TabsTrigger>
          </TabsList>
          {/* forceMount keeps the editor's state while other tabs are open. */}
          <TabsContent value="editor" forceMount className="pt-2 data-[state=inactive]:hidden">
            {editor}
          </TabsContent>
          <TabsContent value="playground" className="pt-2">
            <PlaygroundPanel
              promptId={prompt.id}
              baseVersion={prompt.latestVersion}
              getContent={() => snapshotFromForm(form.getValues())}
              variables={variables}
              canRun={canEdit && !archived}
            />
          </TabsContent>
          <TabsContent value="versions" className="pt-2">
            <VersionsPanel prompt={prompt} canEdit={canEdit && !archived} isDirty={isDirty} />
          </TabsContent>
        </Tabs>
      ) : (
        editor
      )}
    </>
  );
}

export function PromptEditorPage() {
  const { promptId } = useParams();
  const { data: prompt, isPending, error, refetch } = usePrompt(promptId);
  if (!promptId) return <EditorForm prompt={null} />;
  if (error) {
    return (
      <>
        <PageHeader title="Prompt" />
        <ErrorState title="Could not load this prompt" error={error} onRetry={() => void refetch()} />
      </>
    );
  }
  if (isPending) return <PageSkeleton />;
  // Keyed by ID so switching prompts (e.g. after duplicating) starts a fresh form.
  return <EditorForm key={prompt.id} prompt={prompt} />;
}

export { PromptEditorPage as Component };
