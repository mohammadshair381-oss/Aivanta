// Extra workload for the final soak (P12-09): browser task runs against the local fixture site
// (never a third-party site) and workflow runs (transform → prompt → end), each on a schedule.
import type { RunStatusName } from '@triggerx/db';

type Call = <T>(method: string, route: string, body?: unknown) => Promise<{ status: number; body: T }>;

const must = <T>(res: { status: number; body: T }, what: string): T => {
  if (res.status !== 201 && res.status !== 200)
    throw new Error(`${what} failed: ${JSON.stringify(res.body)}`);
  return res.body;
};

const every = (cron: string) => ({
  kind: 'cron',
  cron,
  timezone: 'UTC',
  startAt: null,
  endAt: null,
  maxRuns: null,
  misfirePolicy: 'fire_once',
  catchUpLimit: 10,
  jitterSeconds: 0,
});

export async function setupFinalWorkload(call: Call, siteUrl: string, promptId: string) {
  // Browser tasks may open the local fixture site only (an admin allowlist entry, P9-09).
  must(
    await call('PUT', '/api/settings/network', { allowedPrivateHosts: [new URL(siteUrl).hostname] }),
    'network setting',
  );
  const task = must(
    await call<{ id: string }>('POST', '/api/browser-tasks', {
      name: 'Product list',
      description: 'Final soak: reads the fixture shop',
      tags: ['soak'],
      startUrl: `${siteUrl}/products`,
      steps: [
        {
          id: 's1',
          type: 'extract',
          label: 'Read the table',
          selector: { by: 'css', value: '#products', name: null },
          what: 'table',
          saveAs: 'rows',
        },
      ],
      variables: [],
      viewport: { width: 1280, height: 800 },
      timeoutSeconds: 60,
      stepTimeoutMs: 10_000,
      allowedDomains: [],
      sessionProfileId: null,
      captureHtml: false,
      baseVersion: 0,
      note: '',
    }),
    'browser task',
  );
  const node = (id: string, type: string, config: Record<string, unknown>, y: number) => ({
    id,
    type,
    label: id,
    config,
    position: { x: 0, y },
  });
  const edge = (source: string, target: string) => ({
    id: `${source}-${target}`,
    source,
    target,
    handle: 'next',
  });
  const workflow = must(
    await call<{ id: string }>('POST', '/api/workflows', {
      name: 'Soak flow',
      description: 'Final soak: transform → prompt → end',
      tags: ['soak'],
      nodes: [
        node('start', 'start', {}, 0),
        node('shape', 'transform', { template: 'about {{ input.topic }}' }, 120),
        node('summary', 'prompt', { targetId: promptId, input: { topic: '{{ steps.shape.output }}' } }, 240),
        node('done', 'end', { output: '{{ steps.summary.output }}' }, 360),
      ],
      edges: [edge('start', 'shape'), edge('shape', 'summary'), edge('summary', 'done')],
      variables: [
        { name: 'topic', type: 'string', required: true, defaultValue: null, description: '', options: [] },
      ],
      timeoutSeconds: 300,
      baseVersion: 0,
      note: '',
    }),
    'workflow',
  );
  const trigger = async (body: Record<string, unknown>) =>
    must(await call<{ id: string }>('POST', '/api/triggers', body), `trigger ${String(body.name)}`).id;
  const browserTrigger = await trigger({
    name: 'Browser every 30 s',
    type: 'schedule',
    schedule: every('*/30 * * * * *'),
    target: { type: 'browser_task', id: task.id, versionPolicy: 'latest', version: null },
    inputMapping: {},
  });
  const workflowTrigger = await trigger({
    name: 'Workflow every 20 s',
    type: 'schedule',
    schedule: every('*/20 * * * * *'),
    target: { type: 'workflow', id: workflow.id, versionPolicy: 'latest', version: null },
    inputMapping: { topic: { source: 'static', value: 'the final soak' } },
  });
  return { scheduleIds: [browserTrigger, workflowTrigger], taskId: task.id, workflowId: workflow.id };
}

interface RunLike {
  status: RunStatusName;
  target: { type: string };
  error: { category: string } | null;
}

/** Browser and workflow runs either succeeded or failed only because a killed worker held them last. */
export function finalWorkloadChecks(runs: RunLike[]) {
  const of = (type: string) => runs.filter((r) => r.target.type === type);
  const summary = (type: string) => {
    const list = of(type);
    const succeeded = list.filter((r) => r.status === 'succeeded').length;
    const otherFailures = list.filter(
      (r) => r.status !== 'succeeded' && r.error?.category !== 'worker_lost',
    ).length;
    return { total: list.length, succeeded, otherFailures };
  };
  const browser = summary('browser_task');
  const workflow = summary('workflow');
  return [
    [
      'Browser task runs ran and succeeded (failures only from killed workers)',
      browser.succeeded > 0 && browser.otherFailures === 0,
      `${browser.succeeded} of ${browser.total} succeeded, ${browser.otherFailures} other failures`,
    ],
    [
      'Workflow runs ran and succeeded (failures only from killed workers)',
      workflow.succeeded > 0 && workflow.otherFailures === 0,
      `${workflow.succeeded} of ${workflow.total} succeeded, ${workflow.otherFailures} other failures`,
    ],
  ] as const;
}
