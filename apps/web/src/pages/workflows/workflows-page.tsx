import type { WorkflowSummary } from '@triggerx/shared';
import { WorkflowIcon } from 'lucide-react';
import { Link } from 'react-router';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState } from '@/components/common/states';
import { EnabledBadge, StatusBadge } from '@/components/common/status-badge';
import { useWorkflows } from '@/lib/api/hooks';
import { formatRelative } from '@/lib/format';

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
    sortValue: (w) => w.version,
    cell: (w) => `v${w.version}`,
  },
  {
    id: 'last',
    header: 'Last run',
    hideBelow: 'sm',
    sortValue: (w) => w.lastRunStatus,
    cell: (w) =>
      w.lastRunStatus ? (
        <StatusBadge status={w.lastRunStatus} />
      ) : (
        <span className="text-muted-foreground">Never</span>
      ),
  },
  {
    id: 'enabled',
    header: 'State',
    sortValue: (w) => (w.enabled ? 1 : 0),
    cell: (w) => <EnabledBadge enabled={w.enabled} />,
  },
  {
    id: 'updated',
    header: 'Updated',
    hideBelow: 'lg',
    sortValue: (w) => Date.parse(w.updatedAt),
    cell: (w) => <time dateTime={w.updatedAt}>{formatRelative(w.updatedAt)}</time>,
  },
];

export function WorkflowsPage() {
  const { data, isPending, error, refetch } = useWorkflows();
  return (
    <>
      <PageHeader
        title="Workflows"
        description="Multi-step automations combining AI, browser, HTTP and logic."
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
          />
        }
      />
    </>
  );
}

export { WorkflowsPage as Component };
