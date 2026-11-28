import { zodResolver } from '@hookform/resolvers/zod';
import { type BrowserStep, type BrowserTaskDetail, browserStepTypeSchema } from '@triggerx/shared';
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, SaveIcon, Trash2Icon } from 'lucide-react';
import { useId, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useParams } from 'react-router';
import { toast } from 'sonner';
import { z } from 'zod';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { TextField } from '@/components/common/form-fields';
import { PageHeader } from '@/components/common/page-header';
import { ErrorState, PageSkeleton } from '@/components/common/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FieldGroup } from '@/components/ui/field';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useBrowserTask } from '@/lib/api/hooks';

const taskFormSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(100),
  startUrl: z
    .string()
    .trim()
    .regex(/^https?:\/\/\S+$/i, 'Enter a valid http(s) URL'),
  timeoutSeconds: z
    .number({ error: 'Enter a number' })
    .int()
    .min(5, 'Minimum is 5 seconds')
    .max(900, 'Maximum is 900 seconds'),
});
type TaskForm = z.infer<typeof taskFormSchema>;

const STEP_LABELS: Record<BrowserStep['type'], string> = {
  goto: 'Go to URL',
  click: 'Click',
  fill: 'Fill input',
  select: 'Select option',
  check: 'Check box',
  press: 'Press key',
  hover: 'Hover',
  wait_for: 'Wait for',
  scroll: 'Scroll',
  extract: 'Extract data',
  screenshot: 'Screenshot',
  assert: 'Assert',
  set_variable: 'Set variable',
  for_each_element: 'For each element',
  ai_extract: 'AI extract',
};

const toForm = (task: BrowserTaskDetail): TaskForm => ({
  name: task.name,
  startUrl: task.startUrl,
  timeoutSeconds: task.timeoutSeconds,
});

export function BrowserTaskEditorPage() {
  const { taskId } = useParams();
  const isNew = !taskId;
  const { data: task, isPending, error, refetch } = useBrowserTask(taskId);

  if (!isNew && error) {
    return (
      <>
        <PageHeader title="Browser task" />
        <ErrorState title="Could not load this browser task" error={error} onRetry={() => void refetch()} />
      </>
    );
  }
  if (!isNew && isPending) return <PageSkeleton />;
  // Keyed so that navigating between tasks starts from fresh state.
  return <BrowserTaskEditor key={task?.id ?? 'new'} task={task ?? null} />;
}

function BrowserTaskEditor({ task }: { task: BrowserTaskDetail | null }) {
  const isNew = task === null;
  const [steps, setSteps] = useState<BrowserStep[]>(task?.steps ?? []);
  const [newStepType, setNewStepType] = useState<BrowserStep['type']>('click');
  const stepTypeId = useId();
  const form = useForm<TaskForm>({
    resolver: zodResolver(taskFormSchema),
    defaultValues: task ? toForm(task) : { name: '', startUrl: 'https://', timeoutSeconds: 60 },
  });

  const move = (index: number, delta: -1 | 1) => {
    setSteps((current) => {
      const next = [...current];
      const [step] = next.splice(index, 1);
      if (step) next.splice(index + delta, 0, step);
      return next;
    });
  };

  const onSubmit = form.handleSubmit((values) => {
    toast.success(
      isNew ? `Browser task "${values.name}" created` : `Saved "${values.name}" (${steps.length} steps)`,
    );
  });

  return (
    <>
      <PageHeader
        title={isNew ? 'New browser task' : (task?.name ?? 'Browser task')}
        description="Steps run in order in an isolated, headless browser."
      />
      <form onSubmit={onSubmit} noValidate className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Steps</CardTitle>
            <CardDescription>
              {steps.length === 0 ? 'Add the first step below.' : `${steps.length} step(s)`}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {steps.length > 0 ? (
              <ol className="space-y-2" aria-label="Task steps">
                {steps.map((step, index) => (
                  <li key={step.id} className="flex items-center gap-3 rounded-lg border p-3">
                    <span className="w-6 text-center text-sm text-muted-foreground tabular-nums">
                      {index + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{step.label}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        <Badge variant="outline" className="mr-2">
                          {STEP_LABELS[step.type]}
                        </Badge>
                        {step.selector ?? step.value ?? ''}
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Move step ${index + 1} up`}
                        disabled={index === 0}
                        onClick={() => move(index, -1)}
                      >
                        <ArrowUpIcon aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Move step ${index + 1} down`}
                        disabled={index === steps.length - 1}
                        onClick={() => move(index, 1)}
                      >
                        <ArrowDownIcon aria-hidden="true" />
                      </Button>
                      <ConfirmDialog
                        trigger={
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={`Remove step ${index + 1}`}
                          >
                            <Trash2Icon aria-hidden="true" />
                          </Button>
                        }
                        title="Remove this step?"
                        description={`"${step.label}" will be removed from the task.`}
                        confirmLabel="Remove step"
                        destructive
                        onConfirm={() => setSteps((current) => current.filter((s) => s.id !== step.id))}
                      />
                    </div>
                  </li>
                ))}
              </ol>
            ) : null}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="space-y-2">
                <Label htmlFor={stepTypeId}>New step type</Label>
                <Select
                  value={newStepType}
                  onValueChange={(value) => setNewStepType(value as BrowserStep['type'])}
                >
                  <SelectTrigger id={stepTypeId} className="w-[200px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {browserStepTypeSchema.options.map((type) => (
                      <SelectItem key={type} value={type}>
                        {STEP_LABELS[type]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  setSteps((current) => [
                    ...current,
                    {
                      id: `new-${Date.now()}-${current.length}`,
                      type: newStepType,
                      label: STEP_LABELS[newStepType],
                      selector: null,
                      value: null,
                    },
                  ])
                }
              >
                <PlusIcon aria-hidden="true" />
                Add step
              </Button>
            </div>
          </CardContent>
        </Card>
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Settings</CardTitle>
            </CardHeader>
            <CardContent>
              <FieldGroup>
                <TextField control={form.control} name="name" label="Name" />
                <TextField control={form.control} name="startUrl" label="Start URL" type="url" />
                <TextField
                  control={form.control}
                  name="timeoutSeconds"
                  label="Timeout (seconds)"
                  type="number"
                />
              </FieldGroup>
            </CardContent>
          </Card>
          <div className="flex gap-2">
            <Button type="submit">
              <SaveIcon aria-hidden="true" />
              {isNew ? 'Create task' : 'Save changes'}
            </Button>
            <Button variant="outline" asChild>
              <Link to="/browser-tasks">Cancel</Link>
            </Button>
          </div>
        </div>
      </form>
    </>
  );
}

export { BrowserTaskEditorPage as Component };
