// A workflow: the builder (P10-08) with test runs (P10-09), duplicate, export and archive (P10-10).
// "/workflows/new" starts a blank workflow, or a template with "?template=<id>".
import type { WorkflowDetail } from '@triggerx/shared';
import { ArchiveIcon, ArchiveRestoreIcon, CopyPlusIcon, DownloadIcon, FlaskConicalIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { PageHeader } from '@/components/common/page-header';
import { ErrorState, PageSkeleton } from '@/components/common/states';
import { Badge } from '@/components/ui/badge';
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
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { describeError } from '@/lib/api/client';
import { useWorkflow } from '@/lib/api/hooks';
import {
  fetchWorkflowExport,
  useArchiveWorkflow,
  useDuplicateWorkflow,
  useTestRunWorkflow,
  useWorkflowTemplates,
} from '@/lib/api/workflow-hooks';
import { formatRelative } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { newNode } from './builder/graph-model';
import { type Draft, WorkflowEditor } from './builder/workflow-editor';

const blank = (): Draft => ({
  name: '',
  description: '',
  tags: [],
  timeoutSeconds: 900,
  variables: [],
  graph: { nodes: [newNode('start', [], { x: 0, y: 0 })], edges: [] },
});

const draftOf = (
  w: Pick<
    WorkflowDetail,
    'name' | 'description' | 'tags' | 'timeoutSeconds' | 'variables' | 'nodes' | 'edges'
  >,
): Draft => ({
  name: w.name,
  description: w.description,
  tags: w.tags,
  timeoutSeconds: w.timeoutSeconds,
  variables: w.variables,
  graph: { nodes: w.nodes, edges: w.edges },
});

function TestRunDialog({ workflow }: { workflow: WorkflowDetail }) {
  const navigate = useNavigate();
  const test = useTestRunWorkflow();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('{\n  \n}');
  const id = useId();
  let parsed: Record<string, unknown> | null = null;
  let problem: string | null = null;
  try {
    const value = JSON.parse(text) as unknown;
    if (value && typeof value === 'object' && !Array.isArray(value))
      parsed = value as Record<string, unknown>;
    else problem = 'Enter a JSON object, e.g. {"text": "hello"}';
  } catch {
    problem = 'This is not valid JSON yet';
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline">
          <FlaskConicalIcon aria-hidden="true" />
          Test run
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Test run</DialogTitle>
          <DialogDescription>
            Runs the last saved version on a worker. The input is available as {'{{ input }}'}.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <Label htmlFor={id}>Sample input (JSON)</Label>
          <Textarea
            id={id}
            rows={8}
            className="font-mono text-xs"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          {problem ? <p className="text-xs text-destructive">{problem}</p> : null}
        </div>
        <DialogFooter>
          <Button
            type="button"
            disabled={!parsed || test.isPending}
            onClick={() =>
              test.mutateAsync({ id: workflow.id, input: parsed ?? {} }).then(
                (result) => {
                  toast.success('Test run queued');
                  setOpen(false);
                  void navigate(`/runs/${result.run.id}`);
                },
                (err: unknown) => void toast.error(describeError(err)),
              )
            }
          >
            Run
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Actions({ workflow }: { workflow: WorkflowDetail }) {
  const navigate = useNavigate();
  const archive = useArchiveWorkflow();
  const duplicate = useDuplicateWorkflow();
  return (
    <>
      {!workflow.archived ? <TestRunDialog workflow={workflow} /> : null}
      <Button
        type="button"
        variant="outline"
        onClick={() =>
          duplicate.mutateAsync(workflow.id).then(
            (copy) => {
              toast.success(`Created "${copy.name}"`);
              void navigate(`/workflows/${copy.id}`);
            },
            (err: unknown) => void toast.error(describeError(err)),
          )
        }
      >
        <CopyPlusIcon aria-hidden="true" />
        Duplicate
      </Button>
      <Button
        type="button"
        variant="outline"
        onClick={() =>
          fetchWorkflowExport(workflow.id).then(
            (json) => {
              const url = URL.createObjectURL(
                new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' }),
              );
              const link = document.createElement('a');
              link.href = url;
              link.download = `${workflow.name.replace(/[^\w-]+/g, '-').toLowerCase() || 'workflow'}.json`;
              link.click();
              URL.revokeObjectURL(url);
            },
            (err: unknown) => void toast.error(describeError(err)),
          )
        }
      >
        <DownloadIcon aria-hidden="true" />
        Export
      </Button>
      <Button
        type="button"
        variant="outline"
        onClick={() =>
          archive.mutateAsync({ id: workflow.id, archived: !workflow.archived }).then(
            () => void toast.success(workflow.archived ? 'Restored' : 'Archived'),
            (err: unknown) => void toast.error(describeError(err)),
          )
        }
      >
        {workflow.archived ? <ArchiveRestoreIcon aria-hidden="true" /> : <ArchiveIcon aria-hidden="true" />}
        {workflow.archived ? 'Restore' : 'Archive'}
      </Button>
    </>
  );
}

function NewWorkflow() {
  const [params] = useSearchParams();
  const templateId = params.get('template');
  const templates = useWorkflowTemplates();
  if (templateId && templates.isPending) return <PageSkeleton />;
  const template = templates.data?.items.find((t) => t.id === templateId);
  return (
    <>
      <PageHeader
        title={template ? `New: ${template.name}` : 'New workflow'}
        description={template ? template.description : 'Add steps, connect them, then save and run a test.'}
      />
      <WorkflowEditor
        key={templateId ?? 'blank'}
        workflow={null}
        initial={template ? draftOf(template.workflow) : blank()}
        readOnly={false}
      />
    </>
  );
}

function ExistingWorkflow({ id }: { id: string }) {
  const { data: workflow, isPending, error, refetch } = useWorkflow(id);
  const { canEdit } = usePermissions();
  if (error) {
    return (
      <>
        <PageHeader title="Workflow" />
        <ErrorState title="Could not load this workflow" error={error} onRetry={() => void refetch()} />
      </>
    );
  }
  if (isPending) return <PageSkeleton />;
  return (
    <>
      <PageHeader
        title={workflow.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            Version {workflow.latestVersion}, updated {formatRelative(workflow.updatedAt)}
            {workflow.archived ? <Badge variant="outline">Archived</Badge> : null}
          </span>
        }
        actions={canEdit ? <Actions workflow={workflow} /> : null}
      />
      <WorkflowEditor
        key={`${workflow.id}:${workflow.latestVersion}`}
        workflow={workflow}
        initial={draftOf(workflow)}
        readOnly={!canEdit || workflow.archived}
      />
    </>
  );
}

export function WorkflowBuilderPage() {
  const { workflowId = '' } = useParams();
  return workflowId === 'new' ? <NewWorkflow /> : <ExistingWorkflow id={workflowId} />;
}

export { WorkflowBuilderPage as Component };
