import { ActivityIcon, CircleDollarSignIcon, PlusIcon, TrendingUpIcon, ZapIcon } from 'lucide-react';
import { Link } from 'react-router';
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';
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

const chartConfig = {
  succeeded: { label: 'Succeeded', color: 'oklch(0.62 0.15 155)' },
  failed: { label: 'Failed', color: 'oklch(0.6 0.2 27)' },
} satisfies ChartConfig;

export function DashboardPage() {
  const { data, isPending, error, refetch } = useDashboardSummary();

  const header = (
    <PageHeader
      title="Dashboard"
      description="A live overview of your automations."
      actions={
        <Button asChild>
          <Link to="/triggers/new">
            <PlusIcon aria-hidden="true" />
            New trigger
          </Link>
        </Button>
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
    label: new Date(point.hour).toLocaleTimeString([], { hour: '2-digit' }),
  }));

  return (
    <>
      {header}
      <section aria-label="Key metrics" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Runs (24 h)"
          value={formatNumber(data.stats.runs24h)}
          hint={`${data.stats.failedRuns24h} failed`}
          icon={ActivityIcon}
        />
        <StatCard
          label="Success rate (24 h)"
          value={formatPercent(data.stats.successRate24h)}
          hint="Finished runs only"
          icon={TrendingUpIcon}
        />
        <StatCard label="Active triggers" value={formatNumber(data.stats.activeTriggers)} icon={ZapIcon} />
        <StatCard
          label="Cost today"
          value={formatCost(data.stats.costTodayMicroUsd)}
          hint="Estimate"
          icon={CircleDollarSignIcon}
        />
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
              <EmptyState title="No runs yet" description="Runs appear here as soon as a trigger fires." />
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
            <CardTitle>Upcoming</CardTitle>
            <CardDescription>Next scheduled fires</CardDescription>
          </CardHeader>
          <CardContent>
            {data.upcomingFires.length === 0 ? (
              <p className="text-sm text-muted-foreground">No schedules are active.</p>
            ) : (
              <ul className="space-y-3">
                {data.upcomingFires.map((fire) => (
                  <li
                    key={`${fire.triggerId}-${fire.fireAt}`}
                    className="flex items-center justify-between gap-2 text-sm"
                  >
                    <Link
                      to={`/triggers/${fire.triggerId}`}
                      className="truncate underline-offset-4 hover:underline"
                    >
                      {fire.triggerName}
                    </Link>
                    <time dateTime={fire.fireAt} className="shrink-0 text-muted-foreground">
                      {formatRelative(fire.fireAt)}
                    </time>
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
