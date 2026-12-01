// A small Prometheus registry (P11-02): counters, gauges and histograms with labels, rendered in
// the text exposition format (version 0.0.4). Enough for the API and worker; no extra dependency.

type Labels = Record<string, string>;

const labelKey = (labels: Labels) =>
  Object.keys(labels)
    .sort()
    .map((k) => `${k}=${labels[k]}`)
    .join(',');

const escapeLabel = (value: string) =>
  value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');

const renderLabels = (labels: Labels, extra: Labels = {}) => {
  const all = { ...labels, ...extra };
  const keys = Object.keys(all);
  return keys.length ? `{${keys.map((k) => `${k}="${escapeLabel(all[k] as string)}"`).join(',')}}` : '';
};

const NAME = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;

abstract class Metric {
  constructor(
    readonly name: string,
    readonly help: string,
    readonly type: 'counter' | 'gauge' | 'histogram',
  ) {
    if (!NAME.test(name)) throw new Error(`Invalid metric name "${name}"`);
  }
  abstract lines(): string[];
}

export class Counter extends Metric {
  private values = new Map<string, { labels: Labels; value: number }>();
  constructor(name: string, help: string) {
    super(name, help, 'counter');
  }
  inc(labels: Labels = {}, by = 1) {
    const key = labelKey(labels);
    const entry = this.values.get(key) ?? { labels, value: 0 };
    entry.value += by;
    this.values.set(key, entry);
  }
  lines() {
    return [...this.values.values()].map((e) => `${this.name}${renderLabels(e.labels)} ${e.value}`);
  }
}

export class Gauge extends Metric {
  private values = new Map<string, { labels: Labels; value: number }>();
  /** Optional callback run at render time (e.g. read the queue depth). */
  collect?: (gauge: Gauge) => void | Promise<void>;
  constructor(name: string, help: string) {
    super(name, help, 'gauge');
  }
  set(value: number, labels: Labels = {}) {
    this.values.set(labelKey(labels), { labels, value });
  }
  reset() {
    this.values.clear();
  }
  lines() {
    return [...this.values.values()].map((e) => `${this.name}${renderLabels(e.labels)} ${e.value}`);
  }
}

export class Histogram extends Metric {
  private values = new Map<string, { labels: Labels; counts: number[]; sum: number; count: number }>();
  constructor(
    name: string,
    help: string,
    readonly buckets: readonly number[] = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  ) {
    super(name, help, 'histogram');
  }
  observe(value: number, labels: Labels = {}) {
    const key = labelKey(labels);
    const entry = this.values.get(key) ?? { labels, counts: this.buckets.map(() => 0), sum: 0, count: 0 };
    this.buckets.forEach((bound, i) => {
      if (value <= bound) entry.counts[i] = (entry.counts[i] ?? 0) + 1;
    });
    entry.sum += value;
    entry.count += 1;
    this.values.set(key, entry);
  }
  lines() {
    const out: string[] = [];
    for (const e of this.values.values()) {
      this.buckets.forEach((bound, i) =>
        out.push(`${this.name}_bucket${renderLabels(e.labels, { le: String(bound) })} ${e.counts[i]}`),
      );
      out.push(`${this.name}_bucket${renderLabels(e.labels, { le: '+Inf' })} ${e.count}`);
      out.push(`${this.name}_sum${renderLabels(e.labels)} ${e.sum}`);
      out.push(`${this.name}_count${renderLabels(e.labels)} ${e.count}`);
    }
    return out;
  }
}

/** Series are prefixed `triggerx_`; the prefix keeps the TriggerX name for compatibility (docs/REBRAND.md): dashboards and alert rules query it. */
export class MetricsRegistry {
  private metrics: Metric[] = [];
  constructor(private readonly prefix = 'triggerx_') {}

  private add<T extends Metric>(metric: T): T {
    this.metrics.push(metric);
    return metric;
  }
  counter(name: string, help: string) {
    return this.add(new Counter(this.prefix + name, help));
  }
  gauge(name: string, help: string, collect?: Gauge['collect']) {
    const gauge = this.add(new Gauge(this.prefix + name, help));
    if (collect) gauge.collect = collect;
    return gauge;
  }
  histogram(name: string, help: string, buckets?: readonly number[]) {
    return this.add(new Histogram(this.prefix + name, help, buckets));
  }

  /** Process metrics every service reports. */
  withProcessMetrics(startedAt = Date.now()) {
    this.gauge('process_resident_memory_bytes', 'Resident memory of the process.', (g) =>
      g.set(process.memoryUsage().rss),
    );
    this.gauge('process_heap_used_bytes', 'V8 heap in use.', (g) => g.set(process.memoryUsage().heapUsed));
    this.gauge('process_uptime_seconds', 'Seconds since the process started.', (g) =>
      g.set(Math.round((Date.now() - startedAt) / 1000)),
    );
    return this;
  }

  async render(): Promise<string> {
    const out: string[] = [];
    for (const metric of this.metrics) {
      if (metric instanceof Gauge && metric.collect) {
        try {
          await metric.collect(metric);
        } catch {
          // A failing collector leaves the last value; metrics never break the endpoint.
        }
      }
      out.push(
        `# HELP ${metric.name} ${metric.help.replace(/\n/g, ' ')}`,
        `# TYPE ${metric.name} ${metric.type}`,
        ...metric.lines(),
      );
    }
    return `${out.join('\n')}\n`;
  }
}

export const PROMETHEUS_CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8';
