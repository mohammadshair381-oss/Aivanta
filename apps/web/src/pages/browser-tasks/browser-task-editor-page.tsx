// Browser task editor (P9-11): start page, network allowlist, session profile, timeouts, steps
// with drag reorder, versions, and test runs (the whole task or up to step N, P9-10).
import { zodResolver } from '@hookform/resolvers/zod';
import type { BrowserTaskDetail } from '@triggerx/shared';
import { ArchiveIcon, ArchiveRestoreIcon, FlaskConicalIcon, SaveIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { type UseFormReturn, useForm, useFormState } from 'react-hook-form';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { SelectField, SwitchField, TextField } from '@/components/common/form-fields';
import { PageHeader } from '@/components/common/page-header';
import { ErrorState, PageSkeleton } from '@/components/common/states';
import { UnsavedChangesGuard } from '@/components/common/unsaved-changes-guard';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FieldGroup } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  useArchiveBrowserTask,
  useCreateBrowserTask,
  useSaveBrowserTask,
  useSessionProfiles,
  useTestBrowserTask,
} from '@/lib/api/browser-hooks';
import { ApiRequestError, describeError } from '@/lib/api/client';
import { useBrowserTask, usePrompts } from '@/lib/api/hooks';
import { formatRelative } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { StepsEditor } from './editor/steps-editor';
import {
  type TaskFormValues,
  emptyTaskForm,
  formFromDetail,
  saveFromForm,
  taskFormSchema,
} from './editor/task-form';

function applyApiError(form: UseFormReturn<TaskFormValues>, error: unknown) {
  if (error instanceof ApiRequestError && Array.isArray(error.details)) {
    const issues = error.details as Array<{ path: string; message: string }>;
    for (const issue of issues) {
      const path = issue.path.replace(/^body\./, '');
      const field = path === 'allowedDomains' ? 'allowedDomainsText' : path === 'tags' ? 'tagsText' : path;
      form.setError(field as never, { message: issue.message });
    }
    toast.error(issues.map((i) => i.message).join('; '));
    return;
  }
  toast.error(describeError(error));
}

function TestRun({ task, dirty }: { task: BrowserTaskDetail; dirty: boolean }) {
  const navigate = useNavigate();
  const test = useTestBrowserTask();
  const [upTo, setUpTo] = useState('all');
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div className="space-y-1">
        <Label htmlFor="test-up-to">Run</Label>
        <Select value={upTo} onValueChange={setUpTo}>
          <SelectTrigger id="test-up-to" className="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Every step</SelectItem>
            {task.steps.map((step, i) => (
              <SelectItem key={step.id} value={String(i + 1)}>
                Up to step {i + 1}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <Button
        type="button"
        variant="outline"
        disabled={test.isPending}
        title={dirty ? 'Runs the last saved version' : undefined}
        onClick={() =>
          test.mutateAsync({ id: task.id, upToStep: upTo === 'all' ? null : Number(upTo), input: {} }).then(
            (result) => {
              toast.success(dirty ? 'Test run queued (last saved version)' : 'Test run queued');
              void navigate(`/runs/${result.run.id}`);
            },
            (err: unknown) => void toast.error(describeError(err)),
          )
        }
      >
        <FlaskConicalIcon aria-hidden="true" />
        Test run
      </Button>
    </div>
  );
}

function Editor({ task }: { task: BrowserTaskDetail | null }) {
  const navigate = useNavigate();
  const { canEdit } = usePermissions();
  const form = useForm<TaskFormValues>({
    resolver: zodResolver(taskFormSchema),
    defaultValues: task ? formFromDetail(task) : emptyTaskForm(),
  });
  const { isDirty, isSubmitting } = useFormState({ control: form.control });
  const create = useCreateBrowserTask();
  const save = useSaveBrowserTask();
  const archive = useArchiveBrowserTask();
  const sessions = useSessionProfiles();
  const prompts = usePrompts();
  const [note, setNote] = useState('');
  const [redirectTo, setRedirectTo] = useState<string | null>(null);
  useEffect(() => {
    if (redirectTo && !isDirty) void navigate(redirectTo, { replace: true });
  }, [redirectTo, isDirty, navigate]);
  const readOnly = !canEdit || Boolean(task?.archived);

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const body = saveFromForm(values, task?.latestVersion ?? 0, note.trim());
      const saved = task ? await save.mutateAsync({ id: task.id, body }) : await create.mutateAsync(body);
      toast.success(task ? `Saved version ${saved.latestVersion}` : `Created "${saved.name}"`);
      setNote('');
      form.reset(formFromDetail(saved));
      if (!task) setRedirectTo(`/browser-tasks/${saved.id}`);
    } catch (error) {
      applyApiError(form, error);
    }
  });

  const sessionOptions = [
    { value: 'none', label: 'None (a fresh browser)' },
    ...(sessions.data?.items ?? []).map((s) => ({ value: s.id, label: s.name })),
  ];
  const jsonPrompts = (prompts.data?.items ?? [])
    .filter((p) => p.outputFormat === 'json' && !p.archived)
    .map((p) => ({ id: p.id, name: p.name }));

  return (
    <form onSubmit={(e) => void onSubmit(e)} noValidate className="space-y-6">
      <UnsavedChangesGuard when={isDirty && !readOnly && !redirectTo} />
      <PageHeader
        title={task?.name ?? 'New browser task'}
        description={
          task ? (
            <span className="flex flex-wrap items-center gap-2">
              Version {task.latestVersion}, updated {formatRelative(task.updatedAt)}
              {task.archived ? <Badge variant="outline">Archived</Badge> : null}
            </span>
          ) : (
            'Open a page, then click, type, wait and read data, step by step.'
          )
        }
        actions={
          task && canEdit ? (
            <>
              {!task.archived ? <TestRun task={task} dirty={isDirty} /> : null}
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  archive.mutateAsync({ id: task.id, archived: !task.archived }).then(
                    () => void toast.success(task.archived ? 'Restored' : 'Archived'),
                    (err: unknown) => void toast.error(describeError(err)),
                  )
                }
              >
                {task.archived ? (
                  <ArchiveRestoreIcon aria-hidden="true" />
                ) : (
                  <ArchiveIcon aria-hidden="true" />
                )}
                {task.archived ? 'Restore' : 'Archive'}
              </Button>
            </>
          ) : null
        }
      />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <Card>
          <CardHeader>
            <CardTitle>Steps</CardTitle>
            <CardDescription>
              The task opens the start page, then runs these in order. A failed step stops the run with a
              screenshot.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <StepsEditor form={form} readOnly={readOnly} prompts={jsonPrompts} />
          </CardContent>
        </Card>
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Task</CardTitle>
            </CardHeader>
            <CardContent>
              <fieldset disabled={readOnly} className="contents">
                <FieldGroup>
                  <TextField
                    control={form.control}
                    name="name"
                    label="Name"
                    placeholder="Competitor price check"
                  />
                  <TextField
                    control={form.control}
                    name="description"
                    label="Description"
                    multiline
                    rows={2}
                  />
                  <TextField control={form.control} name="startUrl" label="Start page" type="url" />
                  <TextField
                    control={form.control}
                    name="allowedDomainsText"
                    label="Allowed sites"
                    multiline
                    rows={2}
                    placeholder="shop.example.com"
                    description="One host per line; subdomains included. Empty: only the start page’s host. Everything else is blocked."
                  />
                  <SelectField
                    control={form.control}
                    name="sessionProfileId"
                    label="Signed-in session"
                    options={sessionOptions}
                    description="Reuse saved cookies so the task starts logged in."
                  />
                  <TextField
                    control={form.control}
                    name="tagsText"
                    label="Tags"
                    description="Comma-separated."
                  />
                </FieldGroup>
              </fieldset>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Limits</CardTitle>
            </CardHeader>
            <CardContent>
              <fieldset disabled={readOnly} className="contents">
                <FieldGroup>
                  <div className="grid grid-cols-2 gap-3">
                    <TextField
                      control={form.control}
                      name="viewportWidth"
                      label="Width"
                      inputMode="numeric"
                    />
                    <TextField
                      control={form.control}
                      name="viewportHeight"
                      label="Height"
                      inputMode="numeric"
                    />
                    <TextField
                      control={form.control}
                      name="timeoutSeconds"
                      label="Whole task (s)"
                      inputMode="numeric"
                    />
                    <TextField
                      control={form.control}
                      name="stepTimeoutSeconds"
                      label="Each step (s)"
                      inputMode="numeric"
                    />
                  </div>
                  <SwitchField
                    control={form.control}
                    name="captureHtml"
                    label="Save page HTML"
                    description="With screenshots and on failure."
                  />
                </FieldGroup>
              </fieldset>
            </CardContent>
          </Card>
          {!readOnly ? (
            <div className="space-y-2">
              {task ? (
                <div className="space-y-1">
                  <Label htmlFor="version-note">What changed (optional)</Label>
                  <Input
                    id="version-note"
                    value={note}
                    maxLength={200}
                    onChange={(e) => setNote(e.target.value)}
                  />
                </div>
              ) : null}
              <div className="flex gap-2">
                <Button type="submit" disabled={isSubmitting || (task !== null && !isDirty)}>
                  <SaveIcon aria-hidden="true" />
                  {task ? 'Save version' : 'Create task'}
                </Button>
                <Button type="button" variant="ghost" asChild>
                  <Link to="/browser-tasks">Cancel</Link>
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </form>
  );
}

export function BrowserTaskEditorPage() {
  const { taskId } = useParams();
  const { data: task, isPending, error, refetch } = useBrowserTask(taskId);
  if (taskId && error) {
    return (
      <>
        <PageHeader title="Browser task" />
        <ErrorState title="Could not load this task" error={error} onRetry={() => void refetch()} />
      </>
    );
  }
  if (taskId && isPending) return <PageSkeleton />;
  return <Editor key={`${task?.id ?? 'new'}`} task={task ?? null} />;
}

export { BrowserTaskEditorPage as Component };
