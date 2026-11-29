import { type RunStatus, type RunSummary, runStatusSchema } from '@triggerx/shared';
import { HistoryIcon, PanelRightOpenIcon } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState } from '@/components/common/states';
import { StatusBadge } from '@/components/common/status-badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { useRuns } from '@/lib/api/hooks';
import { useRunEvents } from '@/lib/api/run-hooks';
import {
  RUN_SOURCE_LABELS,
  RUN_STATUS_LABELS,
  TARGET_TYPE_LABELS,
  formatCost,
  formatDateTime,
  formatDuration,
  formatNumber,
  formatRelative,
} from '@/lib/format';

function RunQuickView({ run, onClose }: { run: RunSummary | null; onClose: () => void }) {
  return (
    <Sheet open={run !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        {run ? (
          <>
            <SheetHeader>
              <SheetTitle>{run.target.name}</SheetTitle>
              <SheetDescription>Run {run.id}</SheetDescription>
            </SheetHeader>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 px-4 text-sm">
              <dt className="text-muted-foreground">Status</dt>
              <dd>
                <StatusBadge status={run.status} />
              </dd>
              <dt className="text-muted-foreground">Trigger</dt>
              <dd>{run.trigger?.name ?? 'Manual'}</dd>
              <dt className="text-muted-foreground">Target</dt>
              <dd>{TARGET_TYPE_LABELS[run.target.type]}</dd>
              <dt className="text-muted-foreground">Created</dt>
              <dd>{formatDateTime(run.createdAt)}</dd>
              <dt className="text-muted-foreground">Duration</dt>
              <dd>{formatDuration(run.durationMs)}</dd>
              <dt className="text-muted-foreground">Tokens</dt>
              <dd>
                {formatNumber(run.inputTokens)} in / {formatNumber(run.outputTokens)} out
              </dd>
              <dt className="text-muted-foreground">Cost</dt>
              <dd>
                {formatCost(run.costMicroUsd)} <span className="text-muted-foreground">(estimate)</span>
              </dd>
              {run.error ? (
                <>
                  <dt className="text-muted-foreground">Error</dt>
                  <dd className="text-destructive">{run.error.message}</dd>
                </>
              ) : null}
            </dl>
            <div className="px-4 pb-4">
              <Button asChild className="w-full">
                <Link to={`/runs/${run.id}`}>Open run details</Link>
              </Button>
            </div>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

export function RunsPage() {
  const [status, setStatus] = useState<RunStatus | 'all' | 'dead_letter'>('all');
  const [quickView, setQuickView] = useState<RunSummary | null>(null);
  const { data, isPending, error, refetch } = useRuns(
    status === 'all' ? {} : status === 'dead_letter' ? { deadLettered: true } : { status },
    { live: true },
  );
  useRunEvents();

  const columns: DataTableColumn<RunSummary>[] = [
    {
      id: 'run',
      header: 'Run',
      sortValue: (r) => r.target.name,
      cell: (r) => (
        <div className="min-w-0">
          <Link to={`/runs/${r.id}`} className="font-medium underline-offset-4 hover:underline">
            {r.target.name}
          </Link>
          <p className="font-mono text-xs text-muted-foreground">{r.id}</p>
        </div>
      ),
    },
    {
      id: 'status',
      header: 'Status',
      sortValue: (r) => r.status,
      cell: (r) => <StatusBadge status={r.status} />,
    },
    {
      id: 'trigger',
      header: 'Trigger',
      hideBelow: 'md',
      sortValue: (r) => r.trigger?.name,
      cell: (r) => (
        <div className="min-w-0">
          <p>{r.trigger?.name ?? 'Manual'}</p>
          <p className="text-xs text-muted-foreground">{RUN_SOURCE_LABELS[r.source]}</p>
        </div>
      ),
    },
    {
      id: 'duration',
      header: 'Duration',
      hideBelow: 'lg',
      sortValue: (r) => r.durationMs,
      cell: (r) => formatDuration(r.durationMs),
    },
    {
      id: 'cost',
      header: 'Cost',
      hideBelow: 'lg',
      sortValue: (r) => r.costMicroUsd,
      cell: (r) => formatCost(r.costMicroUsd),
    },
    {
      id: 'created',
      header: 'Created',
      hideBelow: 'sm',
      sortValue: (r) => Date.parse(r.createdAt),
      cell: (r) => <time dateTime={r.createdAt}>{formatRelative(r.createdAt)}</time>,
    },
    {
      id: 'actions',
      header: 'Actions',
      hideBelow: 'sm',
      className: 'w-0 text-right',
      cell: (r) => (
        <Button
          variant="ghost"
          size="icon"
          aria-label={`Quick view of run ${r.id}`}
          onClick={() => setQuickView(r)}
        >
          <PanelRightOpenIcon aria-hidden="true" />
        </Button>
      ),
    },
  ];

  return (
    <>
      <PageHeader title="Runs" description="Every execution, with status, duration, tokens and cost." />
      <DataTable
        caption="Runs"
        columns={columns}
        data={data?.items}
        getRowId={(r) => r.id}
        isLoading={isPending}
        error={error}
        onRetry={() => void refetch()}
        searchText={(r) => `${r.id} ${r.target.name} ${r.trigger?.name ?? ''}`}
        searchPlaceholder="Search runs"
        initialSort={{ id: 'created', direction: 'desc' }}
        toolbar={
          <Select
            value={status}
            onValueChange={(value) => setStatus(value as RunStatus | 'all' | 'dead_letter')}
          >
            <SelectTrigger aria-label="Filter by status" className="w-[170px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              <SelectItem value="dead_letter">Dead letters</SelectItem>
              {runStatusSchema.options.map((option) => (
                <SelectItem key={option} value={option}>
                  {RUN_STATUS_LABELS[option]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
        empty={
          <EmptyState
            icon={HistoryIcon}
            title={
              status === 'all'
                ? 'No runs yet'
                : status === 'dead_letter'
                  ? 'No dead letters'
                  : `No ${RUN_STATUS_LABELS[status].toLowerCase()} runs`
            }
            description="Runs appear here when a trigger fires or you run something manually."
            action={
              <Button asChild variant="outline">
                <Link to="/triggers/new">Create a trigger</Link>
              </Button>
            }
          />
        }
      />
      <RunQuickView run={quickView} onClose={() => setQuickView(null)} />
    </>
  );
}

export { RunsPage as Component };
