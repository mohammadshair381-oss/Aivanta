// Monitoring (P11-01): runs over time by status, success rate, p50/p95 duration, tokens and cost by
// provider/model/trigger, top failing triggers, queue depth and age, re-executions, the worker
// fleet and scheduler lag, all for a chosen time range.
import { type MonitoringRange, type RunStatus, monitoringRangeSchema } from '@triggerx/shared';
import { ActivityIcon, CircleDollarSignIcon, RepeatIcon, TimerIcon, TrendingUpIcon } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { useSearchParams } from 'react-router';
import { PageHeader } from '@/components/common/page-header';
import { StatCard } from '@/components/common/stat-card';
import { ErrorState, PageSkeleton } from '@/components/common/states';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from '@/components/ui/chart';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useMonitoringOverview } from '@/lib/api/monitoring-hooks';
import { formatCost, formatDuration, formatNumber, formatPercent } from '@/lib/format';
import {
  CostBreakdown,
  FailingTriggers,
  QueueAndScheduler,
  WorkerFleet,
  successHint,
} from './monitoring/monitoring-sections';

const RANGES: Array<{ value: MonitoringRange; label: string; long: string }> = [
  { value: '1h', label: '1 h', long: 'last hour' },
  { value: '24h', label: '24 h', long: 'last 24 hours' },
  { value: '7d', label: '7 d', long: 'last 7 days' },
  { value: '30d', label: '30 d', long: 'last 30 days' },
];

/** The statuses drawn in the chart, bottom to top. */
const SERIES: Array<{ key: RunStatus; label: string; color: string }> = [
  { key: 'succeeded', label: 'Succeeded', color: 'oklch(0.62 0.15 155)' },
  { key: 'failed', label: 'Failed', color: 'oklch(0.6 0.2 27)' },
  { key: 'timed_out', label: 'Timed out', color: 'oklch(0.7 0.16 55)' },
  { key: 'cancelled', label: 'Cancelled', color: 'oklch(0.65 0.02 260)' },
  { key: 'running', label: 'Running', color: 'oklch(0.6 0.14 250)' },
  { key: 'queued', label: 'Queued', color: 'oklch(0.75 0.08 250)' },
  { key: 'retry_scheduled', label: 'Retrying', color: 'oklch(0.72 0.12 85)' },
];
const chartConfig = Object.fromEntries(
  SERIES.map((s) => [s.key, { label: s.label, color: s.color }]),
) satisfies ChartConfig;

function tickLabel(at: string, range: MonitoringRange) {
  const date = new Date(at);
  if (range === '1h' || range === '24h')
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (range === '7d') return date.toLocaleDateString([], { weekday: 'short', hour: '2-digit' });
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function MonitoringPage() {
  const [params, setParams] = useSearchParams();
  const range = monitoringRangeSchema.catch('24h').parse(params.get('range') ?? '24h');
  const { data, isPending, error, refetch, isFetching } = useMonitoringOverview(range);
  const rangeInfo = RANGES.find((r) => r.value === range) ?? RANGES[1];

  const header = (
    <PageHeader
      title="Monitoring"
      description="Runs, cost, queue, workers and scheduler health."
      actions={
        <ToggleGroup
          type="single"
          variant="outline"
          value={range}
          onValueChange={(value) => {
            if (value)
              setParams((prev) => ({ ...Object.fromEntries(prev), range: value }), { replace: true });
          }}
          aria-label="Time range"
        >
          {RANGES.map((r) => (
            <ToggleGroupItem key={r.value} value={r.value} aria-label={`Show the ${r.long}`} className="px-3">
              {r.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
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

  const present = SERIES.filter((s) => data.series.some((point) => point.counts[s.key] > 0));
  const chartData = data.series.map((point) => ({ ...point.counts, label: tickLabel(point.at, range) }));

  return (
    <>
      {header}
      <section
        aria-label={`Key metrics for the ${rangeInfo?.long ?? ''}`}
        aria-busy={isFetching}
        className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5"
      >
        <StatCard
          label="Runs"
          value={formatNumber(data.totals.runs)}
          hint={successHint(data)}
          icon={ActivityIcon}
        />
        <StatCard
          label="Success rate"
          value={formatPercent(data.totals.successRate)}
          hint="Finished runs only"
          icon={TrendingUpIcon}
        />
        <StatCard
          label="Duration p50 / p95"
          value={`${formatDuration(data.totals.p50DurationMs)} / ${formatDuration(data.totals.p95DurationMs)}`}
          icon={TimerIcon}
        />
        <StatCard
          label="Cost"
          value={formatCost(data.totals.costMicroUsd)}
          hint={`${formatNumber(data.totals.inputTokens + data.totals.outputTokens)} tokens`}
          icon={CircleDollarSignIcon}
        />
        <StatCard
          label="Re-executions"
          value={formatNumber(data.totals.reExecutions)}
          hint="Ran again after a worker was lost"
          icon={RepeatIcon}
        />
      </section>

      <Card>
        <CardHeader>
          <CardTitle>Runs over time</CardTitle>
          <CardDescription>By status, {rangeInfo?.long}.</CardDescription>
        </CardHeader>
        <CardContent>
          {data.totals.runs === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">No runs in this range.</p>
          ) : (
            <ChartContainer
              config={chartConfig}
              className="h-64 w-full"
              role="img"
              aria-label={`Stacked bar chart of runs by status over the ${rangeInfo?.long ?? ''}`}
            >
              <BarChart data={chartData} accessibilityLayer>
                <CartesianGrid vertical={false} />
                <XAxis
                  dataKey="label"
                  tickLine={false}
                  axisLine={false}
                  interval="preserveStartEnd"
                  minTickGap={24}
                />
                <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={32} />
                <ChartTooltip content={<ChartTooltipContent />} />
                <ChartLegend content={<ChartLegendContent />} />
                {present.map((s, i) => (
                  <Bar
                    key={s.key}
                    dataKey={s.key}
                    stackId="runs"
                    fill={`var(--color-${s.key})`}
                    radius={i === present.length - 1 ? [3, 3, 0, 0] : [0, 0, 0, 0]}
                  />
                ))}
              </BarChart>
            </ChartContainer>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <CostBreakdown data={data} />
        </div>
        <FailingTriggers data={data} />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <QueueAndScheduler data={data} />
        <div className="lg:col-span-2">
          <WorkerFleet data={data} />
        </div>
      </div>
    </>
  );
}

export { MonitoringPage as Component };
