// Workflows (Phase 10): the list, with a blank start, starter templates and JSON import (P10-10).
import { type WorkflowSummary, runStatusSchema, workflowExportSchema } from '@triggerx/shared';
import { ChevronDownIcon, FileUpIcon, LayoutTemplateIcon, PlusIcon, WorkflowIcon } from 'lucide-react';
import { useRef } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState } from '@/components/common/states';
import { StatusBadge } from '@/components/common/status-badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { describeError } from '@/lib/api/client';
import { useWorkflows } from '@/lib/api/hooks';
import { useImportWorkflow, useWorkflowTemplates } from '@/lib/api/workflow-hooks';
import { formatRelative } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';

const columns: DataTableColumn<WorkflowSummary>[] = [
  {
    id: 'name',
    header: 'Workflow',
    sortValue: (w) => w.name,
    cell: (w) => (
      <div className="min-w-0 max-w-sm">
        <Link to={`/workflows/${w.id}`} className="font-medium underline-offset-4 hover:underline">
          {w.name}
        </Link>
        <p className="truncate text-xs text-muted-foreground">{w.description}</p>
      </div>
    ),
  },
  { id: 'nodes', header: 'Steps', hideBelow: 'md', sortValue: (w) => w.nodeCount, cell: (w) => w.nodeCount },
  {
    id: 'version',
    header: 'Version',
    hideBelow: 'lg',
    sortValue: (w) => w.latestVersion,
    cell: (w) => `v${w.latestVersion}`,
  },
  {
    id: 'last',
    header: 'Last run',
    hideBelow: 'sm',
    sortValue: (w) => w.lastRunStatus,
    cell: (w) => {
      const status = runStatusSchema.safeParse(w.lastRunStatus);
      return status.success ? (
        <StatusBadge status={status.data} />
      ) : (
        <span className="text-muted-foreground">Never</span>
      );
    },
  },
  {
    id: 'updated',
    header: 'Updated',
    hideBelow: 'lg',
    sortValue: (w) => Date.parse(w.updatedAt),
    cell: (w) => <time dateTime={w.updatedAt}>{formatRelative(w.updatedAt)}</time>,
  },
];

function NewMenu() {
  const navigate = useNavigate();
  const templates = useWorkflowTemplates();
  const importWorkflow = useImportWorkflow();
  const file = useRef<HTMLInputElement>(null);

  async function importFile(selected: File) {
    try {
      const parsed = workflowExportSchema.safeParse(JSON.parse(await selected.text()));
      if (!parsed.success) {
        toast.error('This file is not a TriggerX workflow export');
        return;
      }
      const created = await importWorkflow.mutateAsync(parsed.data);
      toast.success(`Imported "${created.name}"`);
      void navigate(`/workflows/${created.id}`);
    } catch (err) {
      toast.error(err instanceof SyntaxError ? 'This file is not valid JSON' : describeError(err));
    }
  }

  return (
    <>
      <input
        ref={file}
        type="file"
        accept="application/json,.json"
        className="sr-only"
        aria-label="Workflow JSON file"
        tabIndex={-1}
        onChange={(e) => {
          const selected = e.target.files?.[0];
          e.target.value = '';
          if (selected) void importFile(selected);
        }}
      />
      <Button asChild>
        <Link to="/workflows/new">
          <PlusIcon aria-hidden="true" />
          New workflow
        </Link>
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline">
            <LayoutTemplateIcon aria-hidden="true" />
            From a template
            <ChevronDownIcon aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          <DropdownMenuLabel>Starter templates</DropdownMenuLabel>
          {(templates.data?.items ?? []).map((t) => (
            <DropdownMenuItem key={t.id} onSelect={() => void navigate(`/workflows/new?template=${t.id}`)}>
              <div className="min-w-0">
                <p className="text-sm font-medium">{t.name}</p>
                <p className="text-xs text-muted-foreground">{t.description}</p>
              </div>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Button variant="outline" onClick={() => file.current?.click()} disabled={importWorkflow.isPending}>
        <FileUpIcon aria-hidden="true" />
        Import
      </Button>
    </>
  );
}

export function WorkflowsPage() {
  const { data, isPending, error, refetch } = useWorkflows();
  const { canEdit } = usePermissions();
  return (
    <>
      <PageHeader
        title="Workflows"
        description="Multi-step automations combining AI, browser, HTTP and logic."
        actions={canEdit ? <NewMenu /> : null}
      />
      <DataTable
        caption="Workflows"
        columns={columns}
        data={data?.items}
        getRowId={(w) => w.id}
        isLoading={isPending}
        error={error}
        onRetry={() => void refetch()}
        searchText={(w) => `${w.name} ${w.description} ${w.tags.join(' ')}`}
        searchPlaceholder="Search workflows"
        initialSort={{ id: 'name', direction: 'asc' }}
        empty={
          <EmptyState
            icon={WorkflowIcon}
            title="No workflows yet"
            description="Workflows chain prompts, browser tasks and HTTP calls into one automation."
            action={
              canEdit ? (
                <Button asChild>
                  <Link to="/workflows/new">
                    <PlusIcon aria-hidden="true" />
                    New workflow
                  </Link>
                </Button>
              ) : undefined
            }
          />
        }
      />
    </>
  );
}

export { WorkflowsPage as Component };
