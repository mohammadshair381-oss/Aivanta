// The Automation Manager: every publishing automation with what it posts about, when, its next
// and last post, its totals, and the controls to start, pause, stop and resume it.
import type { AutomationSummary } from '@aivanta/shared';
import { ExternalLinkIcon, MegaphoneIcon, PlusIcon, UsersIcon } from 'lucide-react';
import { Link } from 'react-router';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState } from '@/components/common/states';
import { Button } from '@/components/ui/button';
import { useAutomations } from '@/lib/api/automation-hooks';
import { formatRelative } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { AutomationControls } from './automation-controls';
import { AutomationStatusBadge, PostStateBadge, formatInZone } from './automation-meta';

const baseColumns: DataTableColumn<AutomationSummary>[] = [
  {
    id: 'name',
    header: 'Automation',
    sortValue: (a) => a.name,
    cell: (a) => (
      <div className="max-w-[15rem] min-w-0">
        <Link to={`/automations/${a.id}`} className="font-medium underline-offset-4 hover:underline">
          {a.name}
        </Link>
        <p className="truncate text-xs text-muted-foreground" title={a.contentSource}>
          {a.contentSource}
        </p>
      </div>
    ),
  },
  {
    id: 'status',
    header: 'Status',
    sortValue: (a) => a.status,
    cell: (a) => <AutomationStatusBadge status={a.status} />,
  },
  {
    id: 'schedule',
    header: 'Days and times',
    hideBelow: 'md',
    // Sorted by the next post, soonest first.
    sortValue: (a) => (a.nextRunAt ? Date.parse(a.nextRunAt) : null),
    cell: (a) => (
      <div className="max-w-[17rem] min-w-0">
        <p className="text-sm">{a.schedule.description.replace(` (${a.schedule.timezone})`, '')}</p>
        <p className="text-xs text-muted-foreground">
          {a.schedule.timezone}
          {a.nextRunAt ? (
            <>
              {', next '}
              <time dateTime={a.nextRunAt} title={formatInZone(a.nextRunAt, a.schedule.timezone)}>
                {formatRelative(a.nextRunAt)}
              </time>
            </>
          ) : null}
        </p>
      </div>
    ),
  },
  {
    id: 'last',
    header: 'Last post',
    hideBelow: 'sm',
    sortValue: (a) => (a.lastRunAt ? Date.parse(a.lastRunAt) : null),
    cell: (a) =>
      a.lastState ? (
        <div className="space-y-0.5">
          <PostStateBadge state={a.lastState} />
          <p className="text-xs text-muted-foreground">
            {formatRelative(a.lastRunAt)}
            {a.lastPostUrl ? (
              <>
                {', '}
                <a
                  href={a.lastPostUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-0.5 underline underline-offset-4"
                >
                  open post
                  <ExternalLinkIcon aria-hidden="true" className="size-3" />
                </a>
              </>
            ) : null}
          </p>
        </div>
      ) : (
        <span className="text-muted-foreground">Never</span>
      ),
  },
  {
    id: 'totals',
    header: 'Posts',
    hideBelow: 'lg',
    sortValue: (a) => a.totals.published,
    cell: (a) => (
      <span className="whitespace-nowrap tabular-nums">
        {a.totals.published} published, {a.totals.failed} failed
        {a.totals.awaitingApproval + a.totals.needsVerification > 0 ? (
          <span className="block text-xs text-amber-700 dark:text-amber-300">
            {a.totals.awaitingApproval + a.totals.needsVerification} need
            {a.totals.awaitingApproval + a.totals.needsVerification === 1 ? 's' : ''} you
          </span>
        ) : null}
      </span>
    ),
  },
];

const columnsFor = (canEdit: boolean): DataTableColumn<AutomationSummary>[] =>
  canEdit
    ? [
        ...baseColumns,
        {
          id: 'controls',
          header: 'Controls',
          className: 'w-0',
          cell: (a) => (
            <div className="flex items-center justify-end gap-0.5">
              <AutomationControls automation={a} compact />
            </div>
          ),
        },
      ]
    : baseColumns;

export function AutomationsPage() {
  const { data, isPending, error, refetch } = useAutomations();
  const { canEdit } = usePermissions();
  const create = canEdit ? (
    <Button asChild>
      <Link to="/automations/new">
        <PlusIcon aria-hidden="true" />
        New automation
      </Link>
    </Button>
  ) : undefined;

  return (
    <>
      <PageHeader
        title="Automations"
        description="Set up a content source and a schedule once. A new post is written and published at every scheduled time until you stop it."
        actions={
          <>
            <Button variant="outline" asChild>
              <Link to="/automations/accounts">
                <UsersIcon aria-hidden="true" />
                Publishing accounts
              </Link>
            </Button>
            {create}
          </>
        }
      />
      <DataTable
        caption="Automations"
        columns={columnsFor(canEdit)}
        data={data?.items}
        getRowId={(a) => a.id}
        isLoading={isPending}
        error={error}
        onRetry={() => void refetch()}
        searchText={(a) => `${a.name} ${a.contentSource} ${a.category} ${a.account?.name ?? ''}`}
        searchPlaceholder="Search automations"
        initialSort={{ id: 'name', direction: 'asc' }}
        empty={
          <EmptyState
            icon={MegaphoneIcon}
            title="No automations yet"
            description="Describe what your posts are about, choose the days and times, and connect a Facebook Page. Each post is written fresh and published on schedule."
            action={create}
          />
        }
      />
    </>
  );
}

export { AutomationsPage as Component };
