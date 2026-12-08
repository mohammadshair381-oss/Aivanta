// A trigger's page (P6-11): what it does at a glance, its runs, and (for webhooks) its URL and
// secret. Editors can switch it on or off, run, edit, duplicate or delete it.
import type { RunSummary, TriggerDetail } from '@aivanta/shared';
import {
  CirclePlayIcon,
  CopyIcon,
  HistoryIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState, ErrorState, PageSkeleton } from '@/components/common/states';
import { StatusBadge } from '@/components/common/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { describeError } from '@/lib/api/client';
import { useRuns, useTrigger } from '@/lib/api/hooks';
import { useRunEvents } from '@/lib/api/run-hooks';
import { useDeleteTrigger, useDuplicateTrigger, useSetTriggerEnabled } from '@/lib/api/trigger-hooks';
import { RUN_SOURCE_LABELS, formatDateTime, formatDuration, formatRelative } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { formatDuration as formatSeconds } from '@/lib/time';
import { RunNowDialog } from './run-now-dialog';
import { WebhookPanel } from './webhook-panel';
import { CONCURRENCY_LABELS } from './wizard/step-policies';
import { MISFIRE_CHOICES, TYPE_CHOICES } from './wizard/step-when';

/** The page of what a trigger runs; agent runs have no page of their own. */
function targetHref(type: string, id: string): string | null {
  const pages: Record<string, string> = {
    prompt: 'prompts',
    browser_task: 'browser-tasks',
    workflow: 'workflows',
    social_post: 'automations',
  };
  return pages[type] ? `/${pages[type]}/${id}` : null;
}

const runColumns: DataTableColumn<RunSummary>[] = [
  {
    id: 'run',
    header: 'Run',
    cell: (r) => (
      <Link to={`/runs/${r.id}`} className="font-mono text-xs underline-offset-4 hover:underline">
        {r.id}
      </Link>
    ),
  },
  {
    id: 'status',
    header: 'Status',
    sortValue: (r) => r.status,
    cell: (r) => <StatusBadge status={r.status} />,
  },
  { id: 'source', header: 'Started by', hideBelow: 'sm', cell: (r) => RUN_SOURCE_LABELS[r.source] },
  {
    id: 'version',
    header: 'Version',
    hideBelow: 'md',
    cell: (r) => (r.target.version ? `v${r.target.version}` : '—'),
  },
  {
    id: 'created',
    header: 'Created',
    sortValue: (r) => Date.parse(r.createdAt),
    cell: (r) => <time dateTime={r.createdAt}>{formatRelative(r.createdAt)}</time>,
  },
  { id: 'duration', header: 'Duration', hideBelow: 'lg', cell: (r) => formatDuration(r.durationMs) },
];

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm break-words">{children}</dd>
    </div>
  );
}

function whenText(trigger: TriggerDetail): string {
  if (trigger.type === 'schedule') return trigger.scheduleDescription ?? 'On a schedule';
  if (trigger.type === 'event' && trigger.event) {
    const verb = { success: 'succeeds', failure: 'fails', completion: 'finishes' }[trigger.event.on];
    return `After "${trigger.event.sourceTriggerName ?? 'a deleted trigger'}" ${verb}`;
  }
  return TYPE_CHOICES.find((c) => c.value === trigger.type)?.label ?? trigger.type;
}

function Overview({ trigger }: { trigger: TriggerDetail }) {
  const mapping = Object.entries(trigger.inputMapping);
  const webhook = trigger.outputActions.find((a) => a.type === 'webhook');
  const chain = trigger.outputActions.find((a) => a.type === 'chain');
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Details</CardTitle>
        </CardHeader>
        <CardContent>
          {mapping.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing set here. The default values are used.</p>
          ) : (
            <dl className="space-y-2">
              {mapping.map(([name, entry]) => (
                <div key={name} className="grid gap-1 sm:grid-cols-[140px_minmax(0,1fr)]">
                  <dt className="font-mono text-xs">{name}</dt>
                  <dd className="font-mono text-xs break-all text-muted-foreground">
                    {entry.source === 'template' ? entry.template : JSON.stringify(entry.value)}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>If something goes wrong</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-4 sm:grid-cols-2">
            <Fact label="Tries">
              {trigger.retry.maxAttempts > 1
                ? `Up to ${trigger.retry.maxAttempts}, waiting ${formatSeconds(trigger.retry.initialDelaySeconds)} first${trigger.retry.backoff === 'exponential' ? ', then longer each time' : ''}`
                : 'One, not tried again'}
            </Fact>
            <Fact label="Time limit">{formatSeconds(trigger.timeoutSeconds)} per try</Fact>
            <Fact label="If the last run is still going">
              {CONCURRENCY_LABELS[trigger.concurrencyPolicy]}
            </Fact>
            <Fact label="After a run">
              Kept in run history
              {webhook ? (
                <span className="block break-all text-muted-foreground">Sent to {webhook.url}</span>
              ) : null}
              {chain ? <span className="block text-muted-foreground">Then another trigger runs</span> : null}
            </Fact>
          </dl>
        </CardContent>
      </Card>
    </div>
  );
}

/** Problems and missed runs the scheduler recorded (P7-05, P7-12). */
function ScheduleNotes({ trigger }: { trigger: TriggerDetail }) {
  const state = trigger.scheduleState;
  if (!state || (!state.lastError && state.misfireCount === 0)) return null;
  const policy = MISFIRE_CHOICES.find((c) => c.value === trigger.schedule?.misfirePolicy)?.label;
  return (
    <div className="space-y-2">
      {state.lastError ? (
        <div
          role="alert"
          className="flex gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm"
        >
          <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
          <p>
            <span className="font-medium">
              The run for {formatDateTime(state.lastError.slot)} could not start.
            </span>{' '}
            <span className="text-muted-foreground">{state.lastError.message}</span>
          </p>
        </div>
      ) : null}
      {state.misfireCount > 0 ? (
        <p className="text-sm text-muted-foreground">
          {state.misfireCount} scheduled run{state.misfireCount === 1 ? ' was' : 's were'} missed
          {state.lastMisfireAt ? `, the last on ${formatDateTime(state.lastMisfireAt)}` : ''}.
          {policy ? ` Missed runs: ${policy.toLowerCase()}.` : ''}
        </p>
      ) : null}
    </div>
  );
}

/** A trigger an automation owns: it is run from here, and changed on the automation's page. */
function AutomationActions({ trigger }: { trigger: TriggerDetail }) {
  return (
    <>
      <RunNowDialog trigger={trigger}>
        <Button variant="outline">
          <PlayIcon aria-hidden="true" />
          Run now
        </Button>
      </RunNowDialog>
      <Button asChild>
        <Link to={`/automations/${trigger.target.id}`}>Open automation</Link>
      </Button>
    </>
  );
}

function Actions({ trigger }: { trigger: TriggerDetail }) {
  const navigate = useNavigate();
  const setEnabled = useSetTriggerEnabled();
  const duplicate = useDuplicateTrigger();
  const remove = useDeleteTrigger();
  return (
    <>
      {trigger.type === 'schedule' ? (
        <Button
          variant="outline"
          disabled={setEnabled.isPending}
          onClick={() =>
            setEnabled.mutateAsync({ id: trigger.id, enabled: !trigger.enabled }).then(
              () => void toast.success(trigger.enabled ? 'Schedule paused' : 'Schedule resumed'),
              (error: unknown) => void toast.error(describeError(error)),
            )
          }
        >
          {trigger.enabled ? <PauseIcon aria-hidden="true" /> : <CirclePlayIcon aria-hidden="true" />}
          {trigger.enabled ? 'Pause' : 'Resume'}
        </Button>
      ) : (
        <div className="flex items-center gap-2 pr-1">
          <Switch
            id="trigger-enabled"
            checked={trigger.enabled}
            disabled={setEnabled.isPending}
            onCheckedChange={(enabled) =>
              setEnabled.mutateAsync({ id: trigger.id, enabled }).then(
                () => void toast.success(enabled ? 'Trigger turned on' : 'Trigger turned off'),
                (error: unknown) => void toast.error(describeError(error)),
              )
            }
          />
          <Label htmlFor="trigger-enabled">{trigger.enabled ? 'On' : 'Off'}</Label>
        </div>
      )}
      <RunNowDialog trigger={trigger}>
        <Button>
          <PlayIcon aria-hidden="true" />
          Run now
        </Button>
      </RunNowDialog>
      <Button variant="outline" asChild>
        <Link to={`/triggers/${trigger.id}/edit`}>
          <PencilIcon aria-hidden="true" />
          Edit
        </Link>
      </Button>
      <Button
        variant="outline"
        disabled={duplicate.isPending}
        onClick={() =>
          duplicate.mutateAsync(trigger.id).then(
            (copy) => {
              toast.success(`Created "${copy.name}". It stays off until you turn it on.`);
              void navigate(`/triggers/${copy.id}`);
            },
            (error: unknown) => void toast.error(describeError(error)),
          )
        }
      >
        <CopyIcon aria-hidden="true" />
        Duplicate
      </Button>
      <ConfirmDialog
        trigger={
          <Button variant="outline" aria-label={`Delete ${trigger.name}`}>
            <Trash2Icon aria-hidden="true" />
            <span className="sm:sr-only lg:not-sr-only">Delete</span>
          </Button>
        }
        title={`Delete ${trigger.name}?`}
        description="The trigger stops firing and disappears from the list. Its run history is kept."
        confirmLabel="Delete trigger"
        destructive
        onConfirm={() =>
          remove.mutateAsync(trigger.id).then(
            () => {
              toast.success(`Deleted "${trigger.name}"`);
              void navigate('/triggers', { replace: true });
            },
            (error: unknown) => void toast.error(describeError(error)),
          )
        }
      />
    </>
  );
}

/** Mounted only while the Runs tab is open, so opening it always shows the latest runs. */
function TriggerRuns({ trigger }: { trigger: TriggerDetail }) {
  const runs = useRuns({ triggerId: trigger.id }, { live: true });
  return (
    <DataTable
      caption={`Runs of ${trigger.name}`}
      columns={runColumns}
      data={runs.data?.items}
      getRowId={(r) => r.id}
      isLoading={runs.isPending}
      error={runs.error}
      onRetry={() => void runs.refetch()}
      initialSort={{ id: 'created', direction: 'desc' }}
      empty={
        <EmptyState
          icon={HistoryIcon}
          title="No runs yet"
          description={
            trigger.type === 'schedule'
              ? 'Runs show up here when the schedule runs, or when you press Run now'
              : 'Runs show up here each time this trigger runs'
          }
        />
      }
    />
  );
}

export function TriggerDetailPage() {
  const { triggerId = '' } = useParams();
  const { data: trigger, isPending, error, refetch } = useTrigger(triggerId);
  const { canEdit } = usePermissions();
  // "Last run" in the header and the Runs tab follow runs as they start and finish, on every tab.
  useRunEvents();

  if (error) {
    return (
      <>
        <PageHeader title="Trigger" />
        <ErrorState title="Could not load this trigger" error={error} onRetry={() => void refetch()} />
      </>
    );
  }
  if (isPending) return <PageSkeleton />;
  const isAutomation = trigger.target.type === 'social_post';

  return (
    <>
      <PageHeader
        title={trigger.name}
        description={trigger.description || undefined}
        actions={
          !canEdit ? null : isAutomation ? (
            <AutomationActions trigger={trigger} />
          ) : (
            <Actions trigger={trigger} />
          )
        }
      />
      {isAutomation ? (
        <p className="rounded-lg border bg-muted/30 p-3 text-sm">
          This schedule belongs to the automation{' '}
          <Link to={`/automations/${trigger.target.id}`} className="underline underline-offset-4">
            {trigger.target.name}
          </Link>
          . Start, pause, edit or delete it there.
        </p>
      ) : null}
      <dl className="grid grid-cols-2 gap-4 rounded-lg border p-4 md:grid-cols-4">
        <Fact label="When">
          <span className="flex flex-wrap items-center gap-1.5">
            {whenText(trigger)}
            {!trigger.enabled ? <Badge variant="outline">Off</Badge> : null}
          </span>
        </Fact>
        <Fact label="Runs">
          {targetHref(trigger.target.type, trigger.target.id) ? (
            <Link
              to={targetHref(trigger.target.type, trigger.target.id)!}
              className="underline-offset-4 hover:underline"
            >
              {trigger.target.name}
            </Link>
          ) : (
            <span>{trigger.target.name}</span>
          )}
          <span className="text-muted-foreground">
            {trigger.target.versionPolicy === 'pinned'
              ? `, version ${trigger.target.version}`
              : ', latest version'}
          </span>
        </Fact>
        <Fact label="Next run">
          {trigger.scheduleState?.completedAt ? (
            trigger.schedule?.kind === 'once' ? (
              'Done, it has run'
            ) : (
              'Finished, nothing left to run'
            )
          ) : trigger.type === 'schedule' && !trigger.enabled ? (
            'Paused'
          ) : trigger.nextFireAt ? (
            <time dateTime={trigger.nextFireAt} title={formatDateTime(trigger.nextFireAt)}>
              {formatRelative(trigger.nextFireAt)}
            </time>
          ) : (
            '—'
          )}
        </Fact>
        <Fact label="Last run">
          {trigger.lastRunStatus ? (
            <span className="flex flex-wrap items-center gap-1.5">
              <StatusBadge status={trigger.lastRunStatus} />
              {formatRelative(trigger.lastFiredAt)}
            </span>
          ) : (
            'Never'
          )}
        </Fact>
      </dl>
      {trigger.scheduleState ? <ScheduleNotes trigger={trigger} /> : null}
      <Tabs defaultValue="overview">
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="runs">Runs</TabsTrigger>
          {trigger.webhook ? <TabsTrigger value="webhook">Webhook</TabsTrigger> : null}
        </TabsList>
        <TabsContent value="overview" className="pt-2">
          <Overview trigger={trigger} />
        </TabsContent>
        <TabsContent value="runs" className="pt-2">
          <TriggerRuns trigger={trigger} />
        </TabsContent>
        {trigger.webhook ? (
          <TabsContent value="webhook" className="pt-2">
            <WebhookPanel trigger={trigger} canEdit={canEdit} />
          </TabsContent>
        ) : null}
      </Tabs>
    </>
  );
}

export { TriggerDetailPage as Component };
