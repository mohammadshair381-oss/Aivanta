// Sections of the monitoring page (P11-01): cost breakdowns, failing triggers, the queue and
// scheduler, and the worker fleet.
import { type MonitoringOverview, PROVIDER_LABELS } from '@triggerx/shared';
import { Link } from 'react-router';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatCost, formatNumber, formatRelative } from '@/lib/format';
import { cn } from '@/lib/utils';

type CostRow = MonitoringOverview['costByModel'][number];

const WORKER_STATUS = {
  online: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300',
  stale: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
  offline: 'bg-red-500/15 text-red-800 dark:text-red-300',
} as const;

function CostTable({ rows, label, caption }: { rows: CostRow[]; label: string; caption: string }) {
  if (rows.length === 0) return <p className="py-6 text-sm text-muted-foreground">No runs in this range.</p>;
  const total = rows.reduce((n, r) => n + r.costMicroUsd, 0);
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableCaption className="sr-only">{caption}</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>{label}</TableHead>
            <TableHead className="text-right">Runs</TableHead>
            <TableHead className="hidden text-right sm:table-cell">Tokens in / out</TableHead>
            <TableHead className="text-right">Cost</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.key}>
              <TableCell className="max-w-56 truncate">
                {row.label}
                {total > 0 ? (
                  <div className="mt-1 h-1 rounded-full bg-muted" aria-hidden="true">
                    <div
                      className="h-1 rounded-full bg-primary"
                      style={{ width: `${(row.costMicroUsd / total) * 100}%` }}
                    />
                  </div>
                ) : null}
              </TableCell>
              <TableCell className="text-right tabular-nums">{formatNumber(row.runs)}</TableCell>
              <TableCell className="hidden text-right tabular-nums sm:table-cell">
                {formatNumber(row.inputTokens)} / {formatNumber(row.outputTokens)}
              </TableCell>
              <TableCell className="text-right tabular-nums">{formatCost(row.costMicroUsd)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function CostBreakdown({ data }: { data: MonitoringOverview }) {
  const providers = data.costByProvider.map((r) => ({
    ...r,
    label: r.type ? `${r.label} (${PROVIDER_LABELS[r.type]})` : r.label,
  }));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Tokens and cost</CardTitle>
        <CardDescription>Estimated from your pricing table, top 10 in this range.</CardDescription>
      </CardHeader>
      <CardContent>
        <Tabs defaultValue="provider">
          <TabsList>
            <TabsTrigger value="provider">By provider</TabsTrigger>
            <TabsTrigger value="model">By model</TabsTrigger>
            <TabsTrigger value="trigger">By trigger</TabsTrigger>
          </TabsList>
          <TabsContent value="provider">
            <CostTable rows={providers} label="Provider" caption="Cost by provider" />
          </TabsContent>
          <TabsContent value="model">
            <CostTable rows={data.costByModel} label="Model" caption="Cost by model" />
          </TabsContent>
          <TabsContent value="trigger">
            <CostTable rows={data.costByTrigger} label="Trigger" caption="Cost by trigger" />
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}

export function FailingTriggers({ data }: { data: MonitoringOverview }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Top failing triggers</CardTitle>
        <CardDescription>Most failed runs in this range.</CardDescription>
      </CardHeader>
      <CardContent>
        {data.topFailingTriggers.length === 0 ? (
          <p className="text-sm text-muted-foreground">No trigger failed in this range.</p>
        ) : (
          <ul className="divide-y">
            {data.topFailingTriggers.map((t) => (
              <li key={t.triggerId} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <Link
                  to={`/runs?triggerId=${t.triggerId}&status=failed`}
                  className="min-w-0 truncate underline-offset-4 hover:underline"
                >
                  {t.name}
                </Link>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  <span className="font-medium text-destructive">{t.failed}</span> of {t.total} failed
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function QueueAndScheduler({ data }: { data: MonitoringOverview }) {
  const { queue, scheduler } = data;
  const rows: Array<[string, string, boolean?]> = [
    ['Ready to run', formatNumber(queue.depth)],
    ['Running', formatNumber(queue.running)],
    [
      'Oldest waiting',
      queue.oldestAgeSeconds == null ? 'Nothing waiting' : `${Math.round(queue.oldestAgeSeconds)} s`,
      (queue.oldestAgeSeconds ?? 0) > 300,
    ],
    ['Dead-lettered', formatNumber(queue.deadLettered), queue.deadLettered > 0],
    ['Scheduler', scheduler.healthy ? 'Ticking' : 'Not ticking', !scheduler.healthy],
    ['Scheduler leader', scheduler.leaderId ?? 'None'],
    [
      'Scheduler lag',
      scheduler.lagMs == null ? '—' : `${(scheduler.lagMs / 1000).toFixed(1)} s`,
      (scheduler.lagMs ?? 0) > 5_000,
    ],
    ['Last tick', scheduler.lastTickAt ? formatRelative(scheduler.lastTickAt) : 'Never'],
  ];
  return (
    <Card>
      <CardHeader>
        <CardTitle>Queue and scheduler</CardTitle>
        <CardDescription>Right now, across all workers.</CardDescription>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
          {rows.map(([label, value, warn]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className={cn('text-right tabular-nums', warn && 'font-medium text-destructive')}>
                {value}
              </dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}

export function WorkerFleet({ data }: { data: MonitoringOverview }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Workers</CardTitle>
        <CardDescription>
          Heartbeats from every worker process. Online: heard from in the last 45 s; offline: silent for over
          2 min.
        </CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        {data.workers.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No worker has reported in. Start one with pnpm dev:worker.
          </p>
        ) : (
          <Table>
            <TableCaption className="sr-only">Workers</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead>Worker</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Jobs</TableHead>
                <TableHead className="hidden sm:table-cell">Last heartbeat</TableHead>
                <TableHead className="hidden md:table-cell">Host</TableHead>
                <TableHead className="hidden text-right md:table-cell">Memory</TableHead>
                <TableHead className="hidden lg:table-cell">Version</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.workers.map((worker) => (
                <TableRow key={worker.id}>
                  <TableCell className="font-mono text-xs">{worker.id}</TableCell>
                  <TableCell>
                    <span
                      className={cn(
                        'rounded-full px-2 py-0.5 text-xs font-medium capitalize',
                        WORKER_STATUS[worker.status],
                      )}
                    >
                      {worker.status}
                    </span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{worker.activeJobs}</TableCell>
                  <TableCell className="hidden sm:table-cell">
                    {formatRelative(worker.lastHeartbeatAt)}
                  </TableCell>
                  <TableCell className="hidden md:table-cell">{worker.hostname}</TableCell>
                  <TableCell className="hidden text-right tabular-nums md:table-cell">
                    {worker.rssMb} MB
                  </TableCell>
                  <TableCell className="hidden lg:table-cell">{worker.version}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

export const successHint = (data: MonitoringOverview) =>
  `${formatNumber(data.totals.succeeded)} succeeded, ${formatNumber(data.totals.failed)} failed`;
