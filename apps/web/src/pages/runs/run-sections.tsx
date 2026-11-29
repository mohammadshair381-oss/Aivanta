// Parts of the run page (P8-12): status timeline, attempts, prompt, deliveries.
import type { RunDetail } from '@triggerx/shared';
import { RotateCcwIcon } from 'lucide-react';
import { StatusBadge } from '@/components/common/status-badge';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatDateTime, formatDuration } from '@/lib/format';
import { cn } from '@/lib/utils';

export function RunTimeline({ run }: { run: RunDetail }) {
  if (run.timeline.length === 0) return null;
  return (
    <section aria-labelledby="run-timeline" className="space-y-2">
      <h2 id="run-timeline" className="text-sm font-medium">
        Timeline
      </h2>
      <ol className="relative space-y-3 border-l pl-4">
        {run.timeline.map((entry, index) => (
          <li key={`${entry.at}-${index}`} className="relative text-sm">
            <span
              aria-hidden="true"
              className={cn(
                'absolute top-1 -left-[21px] size-2.5 rounded-full border-2 border-background',
                index === run.timeline.length - 1 ? 'bg-primary' : 'bg-muted-foreground/40',
              )}
            />
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={entry.status} />
              <time dateTime={entry.at} className="text-xs text-muted-foreground tabular-nums">
                {formatDateTime(entry.at)}
              </time>
              {entry.attempt > 0 ? (
                <span className="text-xs text-muted-foreground">attempt {entry.attempt}</span>
              ) : null}
            </div>
            {entry.note ? <p className="mt-1 text-xs text-muted-foreground">{entry.note}</p> : null}
          </li>
        ))}
      </ol>
    </section>
  );
}

export function RunAttempts({ run }: { run: RunDetail }) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Every execution of this run is listed. If a worker stops in the middle of a run, another worker runs
        it again (at least once, never silently lost), so a provider call or webhook can happen more than
        once.
      </p>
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
                  <TableCell>
                    <span className="flex items-center gap-1.5">
                      {attempt.number}
                      {attempt.recovered ? (
                        <Badge variant="outline" title="Ran again after the previous worker was lost">
                          <RotateCcwIcon aria-hidden="true" />
                          Recovery
                        </Badge>
                      ) : null}
                    </span>
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={attempt.status} />
                  </TableCell>
                  <TableCell>{formatDateTime(attempt.startedAt)}</TableCell>
                  <TableCell>{formatDuration(attempt.durationMs)}</TableCell>
                  <TableCell className="font-mono text-xs">{attempt.workerId ?? '—'}</TableCell>
                  <TableCell className="max-w-xs text-xs">
                    {attempt.error
                      ? `${attempt.error.category.replace(/_/g, ' ')}: ${attempt.error.message}`
                      : '—'}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

export function RunPrompt({ run }: { run: RunDetail }) {
  if (!run.renderedPrompt) return null;
  const block = (label: string, text: string) => (
    <div className="space-y-1">
      <h3 className="text-xs text-muted-foreground">{label}</h3>
      <pre
        tabIndex={0}
        aria-label={label}
        className="overflow-auto rounded-lg border bg-muted/40 p-3 text-sm whitespace-pre-wrap"
      >
        {text || '—'}
      </pre>
    </div>
  );
  return (
    <div className="space-y-3">
      <h2 className="text-sm font-medium">Rendered prompt</h2>
      {run.renderedPrompt.system ? block('System prompt', run.renderedPrompt.system) : null}
      {block('Prompt sent', run.renderedPrompt.user)}
    </div>
  );
}

const DELIVERY_STATUS = {
  pending: 'Retrying',
  succeeded: 'Delivered',
  failed: 'Failed',
} as const;

export function RunDeliveries({ run }: { run: RunDetail }) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Results are POSTed with the same Idempotency-Key on every try, so receivers can ignore repeats.
      </p>
      <ul className="space-y-3">
        {run.deliveries.map((delivery) => (
          <li key={delivery.id} className="space-y-2 rounded-lg border p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-xs break-all">{delivery.url}</span>
              <Badge variant={delivery.status === 'failed' ? 'destructive' : 'outline'}>
                {DELIVERY_STATUS[delivery.status]}
              </Badge>
            </div>
            <ol className="space-y-1 text-xs text-muted-foreground">
              {delivery.attempts.map((attempt, index) => (
                <li key={attempt.at}>
                  Try {index + 1}, {formatDateTime(attempt.at)}:{' '}
                  {attempt.httpStatus ? `HTTP ${attempt.httpStatus}` : (attempt.error ?? 'no answer')} (
                  {formatDuration(attempt.durationMs)})
                </li>
              ))}
            </ol>
          </li>
        ))}
      </ul>
    </div>
  );
}
