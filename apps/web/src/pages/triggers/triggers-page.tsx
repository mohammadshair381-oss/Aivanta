import { type TriggerSummary, type TriggerType, triggerTypeSchema } from '@aivanta/shared';
import { CalendarClockIcon, PlayIcon, PlusIcon, ZapIcon } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState } from '@/components/common/states';
import { EnabledBadge, StatusBadge } from '@/components/common/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { describeError } from '@/lib/api/client';
import { useTriggers } from '@/lib/api/hooks';
import { useRunEvents } from '@/lib/api/run-hooks';
import { useSetTriggerEnabled } from '@/lib/api/trigger-hooks';
import { TARGET_TYPE_LABELS, TRIGGER_TYPE_LABELS, formatRelative, triggerTypeLabel } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { RunNowDialog } from './run-now-dialog';

function EnabledSwitch({ trigger }: { trigger: TriggerSummary }) {
  const setEnabled = useSetTriggerEnabled();
  return (
    <Switch
      checked={trigger.enabled}
      disabled={setEnabled.isPending}
      aria-label={`${trigger.name} is ${trigger.enabled ? 'on' : 'off'}`}
      onCheckedChange={(enabled) =>
        setEnabled.mutateAsync({ id: trigger.id, enabled }).then(
          () => void toast.success(`${trigger.name} turned ${enabled ? 'on' : 'off'}`),
          (error: unknown) => void toast.error(describeError(error)),
        )
      }
    />
  );
}

const baseColumns: DataTableColumn<TriggerSummary>[] = [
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
    sortValue: (t) => triggerTypeLabel(t),
    cell: (t) => <Badge variant="outline">{triggerTypeLabel(t)}</Badge>,
  },
  {
    id: 'target',
    header: 'Runs',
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
    header: 'Next run',
    hideBelow: 'lg',
    sortValue: (t) => (t.nextFireAt ? Date.parse(t.nextFireAt) : null),
    cell: (t) =>
      t.nextFireAt ? (
        <time dateTime={t.nextFireAt}>{formatRelative(t.nextFireAt)}</time>
      ) : t.scheduleKind === 'once' && t.lastFiredAt ? (
        <span className="text-muted-foreground">Done</span>
      ) : (
        '—'
      ),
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
];

const columnsFor = (canEdit: boolean): DataTableColumn<TriggerSummary>[] => [
  ...baseColumns,
  canEdit
    ? {
        id: 'enabled',
        header: 'On',
        className: 'w-0',
        sortValue: (t) => (t.enabled ? 1 : 0),
        cell: (t) => (
          <div className="flex items-center justify-end gap-2">
            <EnabledSwitch trigger={t} />
            <RunNowDialog trigger={t}>
              <Button variant="ghost" size="icon" aria-label={`Run ${t.name} now`}>
                <PlayIcon aria-hidden="true" />
              </Button>
            </RunNowDialog>
          </div>
        ),
      }
    : {
        id: 'enabled',
        header: 'State',
        sortValue: (t) => (t.enabled ? 1 : 0),
        cell: (t) => <EnabledBadge enabled={t.enabled} />,
      },
];

export function TriggersPage() {
  const { data, isPending, error, refetch } = useTriggers();
  // Each row shows its last run's status: refresh as runs start and finish.
  useRunEvents();
  const { canEdit } = usePermissions();
  const [type, setType] = useState<TriggerType | 'all'>('all');
  const items = useMemo(() => data?.items.filter((t) => type === 'all' || t.type === type), [data, type]);

  return (
    <>
      <PageHeader
        title="Triggers"
        description="Triggers decide when a prompt, browser task or workflow runs: once, on a schedule, when another app calls, or when you press Run"
        actions={
          <>
            <Button variant="outline" asChild>
              <Link to="/triggers/upcoming">
                <CalendarClockIcon aria-hidden="true" />
                Upcoming runs
              </Link>
            </Button>
            {canEdit ? (
              <Button asChild>
                <Link to="/triggers/new">
                  <PlusIcon aria-hidden="true" />
                  New trigger
                </Link>
              </Button>
            ) : null}
          </>
        }
      />
      <DataTable
        caption="Triggers"
        columns={columnsFor(canEdit)}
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
              type === 'all' ? 'No triggers yet' : `No triggers of this type: ${TRIGGER_TYPE_LABELS[type]}`
            }
            description="A trigger runs a prompt once at a set time, on a schedule, when another app calls, after another trigger, or when you press Run"
            action={
              canEdit ? (
                <Button asChild>
                  <Link to="/triggers/new">
                    <PlusIcon aria-hidden="true" />
                    New trigger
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

export { TriggersPage as Component };
