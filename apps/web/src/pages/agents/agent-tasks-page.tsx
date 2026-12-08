// Agent tasks (ADR-039, ADR-040): give OpenCode an instruction to carry out in its workspace folder
// (natively on this machine or in a container). Each task is a run: this page submits it and lists
// the tasks; the run page shows its progress, result and errors.
import { zodResolver } from '@hookform/resolvers/zod';
import { type RunStatus, type RunSummary, workspacePathSchema } from '@aivanta/shared';
import { CpuIcon, PlayIcon } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { z } from 'zod';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { SelectField, TextField } from '@/components/common/form-fields';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState } from '@/components/common/states';
import { StatusBadge } from '@/components/common/status-badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useCreateAgentTask } from '@/lib/api/agent-hooks';
import { describeError } from '@/lib/api/client';
import { useRuns } from '@/lib/api/hooks';
import { useRunEvents } from '@/lib/api/run-hooks';
import { formatDuration, formatRelative } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';

/** Agent tasks say "Completed" for a run that succeeded (its result was checked). */
export const agentStatusLabel = (status: RunStatus) => (status === 'succeeded' ? 'Completed' : undefined);

const TIMEOUTS = [
  { value: '300', label: '5 minutes' },
  { value: '600', label: '10 minutes' },
  { value: '1800', label: '30 minutes' },
  { value: '3600', label: '1 hour' },
] as const;

const formSchema = z
  .object({
    instruction: z.string().trim().min(1, 'Describe the task').max(4_000),
    checkPath: z.string().trim().max(300),
    checkContent: z.string().max(10_000),
    timeoutSeconds: z.enum(['300', '600', '1800', '3600']),
  })
  .superRefine((value, ctx) => {
    if (!value.checkPath) return;
    const path = workspacePathSchema.safeParse(value.checkPath);
    if (!path.success) {
      ctx.addIssue({
        code: 'custom',
        path: ['checkPath'],
        message: path.error.issues[0]?.message ?? 'Invalid path',
      });
    }
  });
type FormValues = z.infer<typeof formSchema>;

const columns: DataTableColumn<RunSummary>[] = [
  {
    id: 'task',
    header: 'Task',
    sortValue: (r) => r.target.name,
    cell: (r) => (
      <div className="min-w-0 max-w-md">
        <Link to={`/runs/${r.id}`} className="font-medium underline-offset-4 hover:underline">
          {r.target.name}
        </Link>
        {r.error ? <p className="truncate text-xs text-destructive">{r.error.message}</p> : null}
      </div>
    ),
  },
  {
    id: 'id',
    header: 'Execution ID',
    hideBelow: 'md',
    cell: (r) => <span className="font-mono text-xs">{r.id}</span>,
  },
  {
    id: 'status',
    header: 'Status',
    sortValue: (r) => r.status,
    cell: (r) => <StatusBadge status={r.status} label={agentStatusLabel(r.status)} />,
  },
  {
    id: 'created',
    header: 'Submitted',
    hideBelow: 'sm',
    sortValue: (r) => Date.parse(r.createdAt),
    cell: (r) => <time dateTime={r.createdAt}>{formatRelative(r.createdAt)}</time>,
  },
  {
    id: 'duration',
    header: 'Duration',
    hideBelow: 'lg',
    sortValue: (r) => r.durationMs ?? -1,
    cell: (r) => formatDuration(r.durationMs),
  },
];

function NewAgentTask() {
  const navigate = useNavigate();
  const create = useCreateAgentTask();
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: { instruction: '', checkPath: '', checkContent: '', timeoutSeconds: '600' },
  });
  const onSubmit = form.handleSubmit((values) =>
    create.mutate(
      {
        instruction: values.instruction,
        check: values.checkPath ? { path: values.checkPath, content: values.checkContent } : null,
        timeoutSeconds: Number(values.timeoutSeconds),
      },
      {
        onSuccess: ({ run }) => {
          void toast.success('Task accepted');
          void navigate(`/runs/${run.id}`);
        },
        onError: (err: unknown) => void toast.error(describeError(err)),
      },
    ),
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>New agent task</CardTitle>
        <CardDescription>
          OpenCode carries it out with its file tools in its workspace folder. Shell commands and web access
          are turned off for its tasks.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={(e) => void onSubmit(e)} className="space-y-4" noValidate>
          <TextField
            control={form.control}
            name="instruction"
            label="Instruction"
            multiline
            rows={4}
            placeholder="Create a folder named Aivanta-Test inside the mounted workspace…"
          />
          <fieldset className="rounded-lg border p-4">
            <legend className="px-1 text-sm font-medium">Check the result (recommended)</legend>
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Aivanta reads this file from the workspace itself after OpenCode says it is done. The task
                only completes if the file has exactly this text. The file must not exist yet: nothing is
                overwritten.
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField
                  control={form.control}
                  name="checkPath"
                  label="File in the workspace"
                  placeholder="Aivanta-Test/hello.txt"
                />
                <TextField
                  control={form.control}
                  name="checkContent"
                  label="Exact text it must contain"
                  placeholder="Hello from OpenCode!"
                />
              </div>
            </div>
          </fieldset>
          <SelectField
            control={form.control}
            name="timeoutSeconds"
            label="Stop it after"
            options={TIMEOUTS}
            className="max-w-xs"
          />
          <Button type="submit" disabled={create.isPending}>
            <PlayIcon aria-hidden="true" />
            {create.isPending ? 'Submitting…' : 'Run task'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

export function AgentTasksPage() {
  const { isAdmin } = usePermissions();
  const { data, isPending, error, refetch } = useRuns({ targetType: 'agent_task' }, { live: true });
  useRunEvents();
  return (
    <>
      <PageHeader
        title="Agent tasks"
        description="Give OpenCode an instruction to carry out in its workspace folder. Each task runs once and shows every step it takes."
      />
      {isAdmin ? (
        <NewAgentTask />
      ) : (
        <p className="text-sm text-muted-foreground">Only admins can submit agent tasks.</p>
      )}
      <DataTable
        caption="Agent tasks"
        columns={columns}
        data={data?.items}
        getRowId={(r) => r.id}
        isLoading={isPending}
        error={error}
        onRetry={() => void refetch()}
        searchText={(r) => `${r.target.name} ${r.id}`}
        searchPlaceholder="Search agent tasks"
        initialSort={{ id: 'created', direction: 'desc' }}
        empty={
          <EmptyState
            icon={CpuIcon}
            title="No agent tasks yet"
            description="Tasks you submit appear here with their status, from queued to completed."
          />
        }
      />
    </>
  );
}

export { AgentTasksPage as Component };
