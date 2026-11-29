import { type BrowserTaskSummary, runStatusSchema } from '@triggerx/shared';
import { GlobeIcon, PlusIcon } from 'lucide-react';
import { Link } from 'react-router';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState } from '@/components/common/states';
import { StatusBadge } from '@/components/common/status-badge';
import { Button } from '@/components/ui/button';
import { useBrowserTasks } from '@/lib/api/hooks';
import { formatRelative } from '@/lib/format';

const columns: DataTableColumn<BrowserTaskSummary>[] = [
  {
    id: 'name',
    header: 'Task',
    sortValue: (t) => t.name,
    cell: (t) => (
      <div className="min-w-0 max-w-sm">
        <Link to={`/browser-tasks/${t.id}`} className="font-medium underline-offset-4 hover:underline">
          {t.name}
        </Link>
        <p className="truncate text-xs text-muted-foreground">{t.startUrl}</p>
      </div>
    ),
  },
  { id: 'steps', header: 'Steps', hideBelow: 'sm', sortValue: (t) => t.stepCount, cell: (t) => t.stepCount },
  {
    id: 'version',
    header: 'Version',
    hideBelow: 'lg',
    sortValue: (t) => t.latestVersion,
    cell: (t) => `v${t.latestVersion}`,
  },
  {
    id: 'last',
    header: 'Last run',
    sortValue: (t) => t.lastRunStatus,
    cell: (t) => {
      const status = runStatusSchema.safeParse(t.lastRunStatus);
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
    hideBelow: 'md',
    sortValue: (t) => Date.parse(t.updatedAt),
    cell: (t) => <time dateTime={t.updatedAt}>{formatRelative(t.updatedAt)}</time>,
  },
];

export function BrowserTasksPage() {
  const { data, isPending, error, refetch } = useBrowserTasks();
  return (
    <>
      <PageHeader
        title="Browser Tasks"
        description="Automate a real browser: navigate, fill forms, extract data and take screenshots."
        actions={
          <Button asChild>
            <Link to="/browser-tasks/new">
              <PlusIcon aria-hidden="true" />
              New task
            </Link>
          </Button>
        }
      />
      <DataTable
        caption="Browser tasks"
        columns={columns}
        data={data?.items}
        getRowId={(t) => t.id}
        isLoading={isPending}
        error={error}
        onRetry={() => void refetch()}
        searchText={(t) => `${t.name} ${t.startUrl} ${t.tags.join(' ')}`}
        searchPlaceholder="Search browser tasks"
        initialSort={{ id: 'name', direction: 'asc' }}
        empty={
          <EmptyState
            icon={GlobeIcon}
            title="No browser tasks yet"
            description="Record the steps a browser should take, then run them on any trigger."
            action={
              <Button asChild>
                <Link to="/browser-tasks/new">
                  <PlusIcon aria-hidden="true" />
                  New task
                </Link>
              </Button>
            }
          />
        }
      />
    </>
  );
}

export { BrowserTasksPage as Component };
