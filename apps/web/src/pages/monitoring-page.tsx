import { PROVIDER_LABELS } from '@triggerx/shared';
import { ClockIcon, LayersIcon, ServerIcon, TimerIcon } from 'lucide-react';
import { PageHeader } from '@/components/common/page-header';
import { StatCard } from '@/components/common/stat-card';
import { ErrorState, PageSkeleton } from '@/components/common/states';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useMonitoringOverview } from '@/lib/api/hooks';
import { formatNumber, formatPercent, formatRelative } from '@/lib/format';
import { cn } from '@/lib/utils';

const WORKER_STATUS = {
  online: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300',
  stale: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
  offline: 'bg-red-500/15 text-red-800 dark:text-red-300',
} as const;

export function MonitoringPage() {
  const { data, isPending, error, refetch } = useMonitoringOverview();
  const header = (
    <PageHeader title="Monitoring" description="Workers, queue, scheduler and provider health." />
  );

  if (error)
    return (
      <>
        {header}
        <ErrorState error={error} onRetry={() => void refetch()} />
      </>
    );
  if (isPending) return <PageSkeleton />;

  const online = data.workers.filter((w) => w.status === 'online').length;

  return (
    <>
      {header}
      <section aria-label="System health" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Workers online" value={`${online} / ${data.workers.length}`} icon={ServerIcon} />
        <StatCard
          label="Queue depth"
          value={formatNumber(data.queue.depth)}
          hint={`${data.queue.deadLettered} dead-lettered`}
          icon={LayersIcon}
        />
        <StatCard
          label="Oldest queued job"
          value={data.queue.oldestAgeSeconds == null ? '—' : `${Math.round(data.queue.oldestAgeSeconds)} s`}
          icon={ClockIcon}
        />
        <StatCard
          label="Scheduler lag"
          value={data.scheduler.lagMs == null ? '—' : `${Math.round(data.scheduler.lagMs)} ms`}
          hint={data.scheduler.leaderId ? `Leader: ${data.scheduler.leaderId}` : 'No leader'}
          icon={TimerIcon}
        />
      </section>

      <Card>
        <CardHeader>
          <CardTitle>Workers</CardTitle>
          <CardDescription>Heartbeats from every worker process.</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableCaption className="sr-only">Workers</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead>Worker</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Runs in flight</TableHead>
                <TableHead className="hidden sm:table-cell">Last heartbeat</TableHead>
                <TableHead className="hidden md:table-cell">Version</TableHead>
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
                  <TableCell>{worker.runsInFlight}</TableCell>
                  <TableCell className="hidden sm:table-cell">
                    {formatRelative(worker.lastHeartbeatAt)}
                  </TableCell>
                  <TableCell className="hidden md:table-cell">{worker.version}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>AI providers</CardTitle>
          <CardDescription>Last 24 hours.</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableCaption className="sr-only">Provider health</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead>Connection</TableHead>
                <TableHead>Requests</TableHead>
                <TableHead>Error rate</TableHead>
                <TableHead className="hidden sm:table-cell">p95 latency</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.providers.map((provider) => (
                <TableRow key={provider.connectionId}>
                  <TableCell>
                    {provider.name}
                    <span className="block text-xs text-muted-foreground">
                      {PROVIDER_LABELS[provider.type]}
                    </span>
                  </TableCell>
                  <TableCell>{formatNumber(provider.requests24h)}</TableCell>
                  <TableCell className={cn(provider.errorRate24h > 0.1 && 'font-medium text-destructive')}>
                    {formatPercent(provider.errorRate24h)}
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">
                    {provider.p95LatencyMs == null ? '—' : `${(provider.p95LatencyMs / 1000).toFixed(1)} s`}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </>
  );
}

export { MonitoringPage as Component };
