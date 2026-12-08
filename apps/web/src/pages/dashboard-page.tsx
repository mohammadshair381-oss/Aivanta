import { AlarmClockIcon, PlusIcon } from 'lucide-react';
import { Link } from 'react-router';
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { DateTile } from '@/components/common/date-tile';
import { PageHeader } from '@/components/common/page-header';
import { StatCard } from '@/components/common/stat-card';
import { EmptyState, ErrorState, PageSkeleton } from '@/components/common/states';
import { StatusBadge } from '@/components/common/status-badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from '@/components/ui/chart';
import { useDashboardSummary } from '@/lib/api/hooks';
import { formatCost, formatNumber, formatPercent, formatRelative } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { GetStarted } from './dashboard/get-started';

const chartConfig = {
  succeeded: { label: 'Succeeded', color: 'oklch(0.62 0.15 155)' },
  failed: { label: 'Failed', color: 'oklch(0.6 0.2 27)' },
} satisfies ChartConfig;

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export function DashboardPage() {
  const { data, isPending, error, refetch } = useDashboardSummary();
  const { canEdit } = usePermissions();

  const header = (
    <PageHeader
      title="Dashboard"
      description="What ran, what failed and what runs next"
      actions={
        canEdit ? (
          <>
            <Button variant="outline" asChild>
              <Link to="/triggers/new?when=once">
                <AlarmClockIcon aria-hidden="true" />
                Run once later
              </Link>
            </Button>
            <Button asChild>
              <Link to="/triggers/new">
                <PlusIcon aria-hidden="true" />
                New trigger
              </Link>
            </Button>
          </>
        ) : undefined
      }
    />
  );

  if (error)
    return (
      <>
        {header}
        <ErrorState error={error} onRetry={() => void refetch()} />
      </>
    );
  if (isPending) return <PageSkeleton />;

  const chartData = data.runsByHour.map((point) => ({
    ...point,
    label: clock(point.hour),
  }));

  return (
    <>
      {header}
      {canEdit ? <GetStarted /> : null}
      <section aria-label="Key metrics" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Runs, last 24 hours"
          value={formatNumber(data.stats.runs24h)}
          hint={`${data.stats.failedRuns24h} failed`}
        />
        <StatCard
          label="Succeeded, last 24 hours"
          value={formatPercent(data.stats.successRate24h)}
          hint="Of the runs that finished"
        />
        <StatCard label="Triggers switched on" value={formatNumber(data.stats.activeTriggers)} />
        <StatCard label="AI cost today" value={formatCost(data.stats.costTodayMicroUsd)} hint="Estimate" />
      </section>

      <Card>
        <CardHeader>
          <CardTitle>Runs per hour</CardTitle>
          <CardDescription>Last 24 hours, by outcome</CardDescription>
        </CardHeader>
        <CardContent>
          <ChartContainer
            config={chartConfig}
            className="h-64 w-full"
            role="img"
            aria-label="Bar chart of succeeded and failed runs per hour over the last 24 hours"
          >
            <BarChart data={chartData} accessibilityLayer>
              <CartesianGrid vertical={false} />
              <XAxis
                dataKey="label"
                tickLine={false}
                axisLine={false}
                interval="preserveStartEnd"
                minTickGap={16}
              />
              <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={28} />
              <ChartTooltip content={<ChartTooltipContent />} />
              <ChartLegend content={<ChartLegendContent />} />
              <Bar dataKey="succeeded" stackId="runs" fill="var(--color-succeeded)" radius={[0, 0, 0, 0]} />
              <Bar dataKey="failed" stackId="runs" fill="var(--color-failed)" radius={[3, 3, 0, 0]} />
            </BarChart>
          </ChartContainer>
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Recent runs</CardTitle>
            <CardDescription>
              <Link to="/runs" className="underline-offset-4 hover:underline">
                View all runs
              </Link>
            </CardDescription>
          </CardHeader>
          <CardContent>
            {data.recentRuns.length === 0 ? (
              <EmptyState title="No runs yet" description="Runs show up here as soon as something runs" />
            ) : (
              <ul className="divide-y">
                {data.recentRuns.map((run) => (
                  <li key={run.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <div className="min-w-0">
                      <Link to={`/runs/${run.id}`} className="font-medium underline-offset-4 hover:underline">
                        {run.target.name}
                      </Link>
                      <p className="truncate text-xs text-muted-foreground">
                        {run.trigger?.name ?? 'Manual run'} · {formatRelative(run.createdAt)}
                      </p>
                    </div>
                    <StatusBadge status={run.status} />
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Coming up</CardTitle>
            <CardDescription>
              <Link to="/triggers/upcoming" className="underline-offset-4 hover:underline">
                The next scheduled runs
              </Link>
            </CardDescription>
          </CardHeader>
          <CardContent>
            {data.upcomingFires.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing is scheduled</p>
            ) : (
              <ul aria-label="Coming up" className="space-y-3">
                {data.upcomingFires.map((fire, index) => (
                  <li key={`${fire.triggerId}-${fire.fireAt}`} className="flex items-center gap-3 text-sm">
                    <DateTile at={fire.fireAt} highlight={index === 0} />
                    <div className="min-w-0">
                      <Link
                        to={`/triggers/${fire.triggerId}`}
                        className="block truncate underline-offset-4 hover:underline"
                      >
                        {fire.triggerName}
                      </Link>
                      <p className="text-xs text-muted-foreground tabular-nums">
                        <time dateTime={fire.fireAt}>{clock(fire.fireAt)}</time>,{' '}
                        {formatRelative(fire.fireAt)}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}

export { DashboardPage as Component };
