import { TERMINAL_RUN_STATUSES } from '@triggerx/shared';
import { AlertTriangleIcon, RotateCwIcon, SquareIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { JsonViewer } from '@/components/common/json-viewer';
import { LogViewer } from '@/components/common/log-viewer';
import { PageHeader } from '@/components/common/page-header';
import { ErrorState, PageSkeleton } from '@/components/common/states';
import { StatusBadge } from '@/components/common/status-badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useRun } from '@/lib/api/hooks';
import {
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

export function RunDetailPage() {
  const { runId = '' } = useParams();
  const { data: run, isPending, error, refetch } = useRun(runId);

  if (error) {
    return (
      <>
        <PageHeader title={`Run ${runId}`} />
        <ErrorState title="Could not load this run" error={error} onRetry={() => void refetch()} />
      </>
    );
  }
  if (isPending) return <PageSkeleton />;

  const active = !TERMINAL_RUN_STATUSES.includes(run.status);

  return (
    <>
      <PageHeader
        title={run.target.name}
        description={<span className="font-mono">{run.id}</span>}
        actions={
          <>
            <StatusBadge status={run.status} className="text-sm" />
            {active ? (
              <ConfirmDialog
                trigger={
                  <Button variant="outline">
                    <SquareIcon aria-hidden="true" />
                    Cancel run
                  </Button>
                }
                title="Cancel this run?"
                description="The run stops as soon as possible. Work already sent to external services cannot be undone."
                confirmLabel="Cancel run"
                cancelLabel="Keep running"
                destructive
                onConfirm={() => {
                  toast.success('Cancellation requested');
                }}
              />
            ) : (
              <Button variant="outline" onClick={() => toast.success('Re-run queued')}>
                <RotateCwIcon aria-hidden="true" />
                Re-run
              </Button>
            )}
          </>
        }
      />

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
            <Detail label="Target">
              {run.target.name}{' '}
              <span className="text-muted-foreground">· {TARGET_TYPE_LABELS[run.target.type]}</span>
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
          </dl>
        </CardContent>
      </Card>

      <Tabs defaultValue="output">
        <TabsList>
          <TabsTrigger value="output">Output</TabsTrigger>
          <TabsTrigger value="input">Input</TabsTrigger>
          <TabsTrigger value="logs">Logs</TabsTrigger>
          <TabsTrigger value="attempts">Attempts</TabsTrigger>
        </TabsList>
        <TabsContent value="output" className="pt-2">
          {run.output === null ? (
            <p className="text-sm text-muted-foreground">No output yet.</p>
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
          {run.renderedPrompt ? (
            <div className="space-y-2">
              <h2 className="text-sm font-medium">Rendered prompt</h2>
              <pre
                tabIndex={0}
                aria-label="Rendered prompt"
                className="overflow-auto rounded-lg border bg-muted/40 p-3 text-sm whitespace-pre-wrap"
              >
                {run.renderedPrompt}
              </pre>
            </div>
          ) : null}
        </TabsContent>
        <TabsContent value="logs" className="pt-2">
          <LogViewer entries={run.logs} />
        </TabsContent>
        <TabsContent value="attempts" className="pt-2">
          {run.attempts.length === 0 ? (
            <p className="text-sm text-muted-foreground">This run has not started yet.</p>
          ) : (
            <div className="overflow-x-auto rounded-lg border">
              <Table>
                <TableCaption className="sr-only">Attempts</TableCaption>
                <TableHeader>
                  <TableRow>
                    <TableHead>#</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Started</TableHead>
                    <TableHead>Duration</TableHead>
                    <TableHead>Worker</TableHead>
                    <TableHead>Error</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {run.attempts.map((attempt) => (
                    <TableRow key={attempt.number}>
                      <TableCell>{attempt.number}</TableCell>
                      <TableCell>
                        <StatusBadge status={attempt.status} />
                      </TableCell>
                      <TableCell>{formatDateTime(attempt.startedAt)}</TableCell>
                      <TableCell>{formatDuration(attempt.durationMs)}</TableCell>
                      <TableCell className="font-mono text-xs">{attempt.workerId ?? '—'}</TableCell>
                      <TableCell className="max-w-xs text-xs">{attempt.error?.message ?? '—'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>
      </Tabs>
    </>
  );
}

export { RunDetailPage as Component };
