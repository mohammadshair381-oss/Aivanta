import type { RunDetail } from '@aivanta/shared';
import { AlertTriangleIcon, CircleStopIcon, InboxIcon, RotateCwIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { JsonViewer } from '@/components/common/json-viewer';
import { LogViewer } from '@/components/common/log-viewer';
import { PageHeader } from '@/components/common/page-header';
import { ErrorState, PageSkeleton } from '@/components/common/states';
import { StatusBadge } from '@/components/common/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { describeError } from '@/lib/api/client';
import { useRun } from '@/lib/api/hooks';
import { useCancelRun, useRerunRun, useRunEvents } from '@/lib/api/run-hooks';
import { usePermissions } from '@/lib/permissions';
import { ArtifactGallery, RunSteps } from './run-browser-sections';
import { RunWorkflowGraph } from './run-workflow-section';
import { RunAttempts, RunDeliveries, RunPrompt, RunTimeline } from './run-sections';
import {
  RUN_SOURCE_LABELS,
  TARGET_TYPE_LABELS,
  TRIGGER_TYPE_LABELS,
  formatCost,
  formatDateTime,
  formatDuration,
  formatNumber,
} from '@/lib/format';

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm break-words">{children}</dd>
    </div>
  );
}

const ACTIVE = new Set(['queued', 'running', 'retry_scheduled']);

function RunActions({ run }: { run: RunDetail }) {
  const navigate = useNavigate();
  const cancel = useCancelRun();
  const rerun = useRerunRun();
  if (ACTIVE.has(run.status)) {
    return (
      <ConfirmDialog
        trigger={
          <Button variant="outline" disabled={run.cancelRequested}>
            <CircleStopIcon aria-hidden="true" />
            {run.cancelRequested ? 'Stopping…' : 'Cancel run'}
          </Button>
        }
        title="Cancel this run?"
        description={
          run.status === 'running'
            ? 'The run stops within a few seconds. A provider call already in progress may still complete (and be billed) at the provider.'
            : 'The run will not start.'
        }
        confirmLabel="Cancel run"
        cancelLabel="Keep it"
        destructive
        onConfirm={() =>
          cancel.mutateAsync(run.id).then(
            (updated) =>
              void toast.success(updated.status === 'cancelled' ? 'Run cancelled' : 'Stopping the run'),
            (err: unknown) => void toast.error(describeError(err)),
          )
        }
      />
    );
  }
  return (
    <Button
      variant="outline"
      disabled={rerun.isPending || run.payloadsPurged}
      title={run.payloadsPurged ? 'The input of this run was removed by retention' : undefined}
      onClick={() =>
        rerun.mutateAsync(run.id).then(
          (copy) => {
            toast.success('Run queued again');
            void navigate(`/runs/${copy.id}`);
          },
          (err: unknown) => void toast.error(describeError(err)),
        )
      }
    >
      <RotateCwIcon aria-hidden="true" />
      Run again
    </Button>
  );
}

export function RunDetailPage() {
  const { runId = '' } = useParams();
  const { data: run, isPending, error, refetch } = useRun(runId);
  const { canEdit } = usePermissions();
  useRunEvents(runId);

  if (error) {
    return (
      <>
        <PageHeader title={`Run ${runId}`} />
        <ErrorState title="Could not load this run" error={error} onRetry={() => void refetch()} />
      </>
    );
  }
  if (isPending) return <PageSkeleton />;

  const isBrowser = run.target.type === 'browser_task';
  const isWorkflow = run.target.type === 'workflow';
  return (
    <>
      <PageHeader
        title={run.target.name}
        description={<span className="font-mono">{run.id}</span>}
        actions={
          <>
            <StatusBadge
              status={run.status}
              label={run.target.type === 'agent_task' && run.status === 'succeeded' ? 'Completed' : undefined}
              className="text-sm"
            />
            {run.deadLettered ? <Badge variant="destructive">Dead letter</Badge> : null}
            {canEdit ? <RunActions run={run} /> : null}
          </>
        }
      />
      {run.status === 'retry_scheduled' && run.nextAttemptAt ? (
        <p className="text-sm text-muted-foreground">
          The last attempt failed; attempt {run.attempt + 1} of {run.maxAttempts} starts{' '}
          {formatDateTime(run.nextAttemptAt)}.
        </p>
      ) : null}
      {run.deadLettered ? (
        <p className="flex gap-2 text-sm text-muted-foreground">
          <InboxIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          All {run.maxAttempts} attempts failed with errors that are usually temporary. Fix the cause (for
          example the provider connection), then run it again.
        </p>
      ) : null}

      {run.error ? (
        <div role="alert" className="flex gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4">
          <AlertTriangleIcon className="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden="true" />
          <div className="space-y-1 text-sm">
            <p className="font-medium">Error: {run.error.category.replace(/_/g, ' ')}</p>
            <p className="text-muted-foreground">{run.error.message}</p>
          </div>
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Summary</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Detail label="Trigger">
              {run.trigger ? (
                <Link to={`/triggers/${run.trigger.id}`} className="underline-offset-4 hover:underline">
                  {run.trigger.name}
                </Link>
              ) : (
                'Manual'
              )}
              {run.trigger ? (
                <span className="text-muted-foreground"> · {TRIGGER_TYPE_LABELS[run.trigger.type]}</span>
              ) : null}
            </Detail>
            <Detail label="Started by">
              {RUN_SOURCE_LABELS[run.source]}
              {run.chainDepth > 0 ? (
                <span className="text-muted-foreground"> · step {run.chainDepth + 1} of a chain</span>
              ) : null}
            </Detail>
            <Detail label="Target">
              {run.target.name}{' '}
              <span className="text-muted-foreground">
                · {TARGET_TYPE_LABELS[run.target.type]}
                {run.target.version ? ` v${run.target.version}` : ''}
              </span>
            </Detail>
            <Detail label="Attempt">
              {run.attempt} of {run.maxAttempts}
            </Detail>
            <Detail label="Provider / model">
              {run.provider ? `${run.provider} · ${run.model ?? '—'}` : '—'}
            </Detail>
            <Detail label="Created">{formatDateTime(run.createdAt)}</Detail>
            <Detail label="Started">{formatDateTime(run.startedAt)}</Detail>
            <Detail label="Finished">{formatDateTime(run.finishedAt)}</Detail>
            <Detail label="Duration">{formatDuration(run.durationMs)}</Detail>
            <Detail label="Tokens">
              {formatNumber(run.inputTokens)} in / {formatNumber(run.outputTokens)} out
            </Detail>
            <Detail label="Cost (estimate)">{formatCost(run.costMicroUsd)}</Detail>
            {run.parentRunId ? (
              <Detail label="Started from">
                <Link
                  to={`/runs/${run.parentRunId}`}
                  className="font-mono text-xs underline-offset-4 hover:underline"
                >
                  {run.parentRunId}
                </Link>
              </Detail>
            ) : null}
          </dl>
        </CardContent>
      </Card>

      <RunTimeline run={run} />

      <Tabs defaultValue={isBrowser ? 'steps' : isWorkflow ? 'graph' : 'output'}>
        <TabsList className="max-w-full justify-start overflow-x-auto">
          {isWorkflow ? <TabsTrigger value="graph">Graph</TabsTrigger> : null}
          {isBrowser ? <TabsTrigger value="steps">Steps</TabsTrigger> : null}
          {isBrowser ? <TabsTrigger value="files">Files ({run.artifacts.length})</TabsTrigger> : null}
          <TabsTrigger value="output">Output</TabsTrigger>
          <TabsTrigger value="input">Input</TabsTrigger>
          <TabsTrigger value="logs">Logs</TabsTrigger>
          <TabsTrigger value="attempts">Attempts ({run.attempts.length})</TabsTrigger>
          {run.deliveries.length ? <TabsTrigger value="deliveries">Deliveries</TabsTrigger> : null}
        </TabsList>
        {isWorkflow ? (
          <TabsContent value="graph" className="pt-2">
            <RunWorkflowGraph run={run} />
          </TabsContent>
        ) : null}
        <TabsContent value="steps" className="pt-2">
          <RunSteps steps={run.steps} />
        </TabsContent>
        <TabsContent value="files" className="pt-2">
          <ArtifactGallery artifacts={run.artifacts} />
        </TabsContent>
        <TabsContent value="output" className="pt-2">
          {run.output === null ? (
            <p className="text-sm text-muted-foreground">
              {run.payloadsPurged ? 'The output was removed by retention.' : 'No output yet.'}
            </p>
          ) : run.output.format === 'json' ? (
            <JsonViewer value={run.output.json} label="Run output" />
          ) : (
            <pre
              tabIndex={0}
              aria-label="Run output"
              className="overflow-auto rounded-lg border bg-muted/40 p-3 text-sm whitespace-pre-wrap"
            >
              {run.output.text}
            </pre>
          )}
        </TabsContent>
        <TabsContent value="input" className="space-y-4 pt-2">
          <JsonViewer value={run.input} label="Run input" />
          <RunPrompt run={run} />
        </TabsContent>
        <TabsContent value="logs" className="pt-2">
          <LogViewer entries={run.logs} />
        </TabsContent>
        <TabsContent value="attempts" className="pt-2">
          <RunAttempts run={run} />
        </TabsContent>
        <TabsContent value="deliveries" className="pt-2">
          <RunDeliveries run={run} />
        </TabsContent>
      </Tabs>
    </>
  );
}

export { RunDetailPage as Component };
