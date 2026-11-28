import { type TriggerSummary, type TriggerType, triggerTypeSchema } from '@triggerx/shared';
import { PlusIcon, ZapIcon } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState } from '@/components/common/states';
import { EnabledBadge, StatusBadge } from '@/components/common/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useTriggers } from '@/lib/api/hooks';
import { TARGET_TYPE_LABELS, TRIGGER_TYPE_LABELS, formatRelative } from '@/lib/format';

const columns: DataTableColumn<TriggerSummary>[] = [
  {
    id: 'name',
    header: 'Trigger',
    sortValue: (t) => t.name,
    cell: (t) => (
      <div className="min-w-0 max-w-sm">
        <Link to={`/triggers/${t.id}`} className="font-medium underline-offset-4 hover:underline">
          {t.name}
        </Link>
        <p className="truncate text-xs text-muted-foreground">{t.scheduleDescription ?? t.description}</p>
      </div>
    ),
  },
  {
    id: 'type',
    hideBelow: 'sm',
    header: 'Type',
    sortValue: (t) => t.type,
    cell: (t) => <Badge variant="outline">{TRIGGER_TYPE_LABELS[t.type]}</Badge>,
  },
  {
    id: 'target',
    header: 'Target',
    hideBelow: 'md',
    sortValue: (t) => t.target.name,
    cell: (t) => (
      <span>
        {t.target.name}{' '}
        <span className="text-xs text-muted-foreground">· {TARGET_TYPE_LABELS[t.target.type]}</span>
      </span>
    ),
  },
  {
    id: 'next',
    header: 'Next fire',
    hideBelow: 'lg',
    sortValue: (t) => (t.nextFireAt ? Date.parse(t.nextFireAt) : null),
    cell: (t) => (t.nextFireAt ? <time dateTime={t.nextFireAt}>{formatRelative(t.nextFireAt)}</time> : '—'),
  },
  {
    id: 'last',
    header: 'Last run',
    hideBelow: 'sm',
    sortValue: (t) => t.lastRunStatus,
    cell: (t) =>
      t.lastRunStatus ? (
        <StatusBadge status={t.lastRunStatus} />
      ) : (
        <span className="text-muted-foreground">Never</span>
      ),
  },
  {
    id: 'enabled',
    header: 'State',
    sortValue: (t) => (t.enabled ? 1 : 0),
    cell: (t) => <EnabledBadge enabled={t.enabled} />,
  },
];

export function TriggersPage() {
  const { data, isPending, error, refetch } = useTriggers();
  const [type, setType] = useState<TriggerType | 'all'>('all');
  const items = useMemo(() => data?.items.filter((t) => type === 'all' || t.type === type), [data, type]);

  return (
    <>
      <PageHeader
        title="Triggers"
        description="When something runs: schedules, webhooks, events or a manual button."
        actions={
          <Button asChild>
            <Link to="/triggers/new">
              <PlusIcon aria-hidden="true" />
              New trigger
            </Link>
          </Button>
        }
      />
      <DataTable
        caption="Triggers"
        columns={columns}
        data={items}
        getRowId={(t) => t.id}
        isLoading={isPending}
        error={error}
        onRetry={() => void refetch()}
        searchText={(t) => `${t.name} ${t.description} ${t.target.name} ${t.tags.join(' ')}`}
        searchPlaceholder="Search triggers"
        initialSort={{ id: 'name', direction: 'asc' }}
        toolbar={
          <Select value={type} onValueChange={(value) => setType(value as TriggerType | 'all')}>
            <SelectTrigger aria-label="Filter by type" className="w-[150px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All types</SelectItem>
              {triggerTypeSchema.options.map((option) => (
                <SelectItem key={option} value={option}>
                  {TRIGGER_TYPE_LABELS[option]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
        empty={
          <EmptyState
            icon={ZapIcon}
            title={
              type === 'all' ? 'No triggers yet' : `No ${TRIGGER_TYPE_LABELS[type].toLowerCase()} triggers`
            }
            description="Create a trigger to run a prompt, browser task or workflow automatically."
            action={
              <Button asChild>
                <Link to="/triggers/new">
                  <PlusIcon aria-hidden="true" />
                  New trigger
                </Link>
              </Button>
            }
          />
        }
      />
    </>
  );
}

export { TriggersPage as Component };
