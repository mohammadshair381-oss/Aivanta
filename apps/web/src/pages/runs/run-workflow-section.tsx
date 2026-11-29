// Workflow runs (P10-09): the graph of the version that ran, with each node's status and duration
// on top, updated live with the run (SSE). Selecting a node shows what it received and returned.
import type { RunDetail } from '@triggerx/shared';
import { useMemo, useState } from 'react';
import { JsonViewer } from '@/components/common/json-viewer';
import { Skeleton } from '@/components/ui/skeleton';
import { useWorkflowVersion } from '@/lib/api/workflow-hooks';
import { formatDuration } from '@/lib/format';
import type { NodeOverlay } from '../workflows/builder/graph-model';
import { WorkflowCanvas } from '../workflows/builder/workflow-canvas';

type Step = RunDetail['workflowSteps'][number];

/** One overlay per node; loop bodies run a node several times (keys "<loop>#<i>/<node>"). */
export function overlaysOf(steps: Step[]): Map<string, NodeOverlay> {
  const byNode = new Map<string, Step[]>();
  for (const step of steps) byNode.set(step.nodeId, [...(byNode.get(step.nodeId) ?? []), step]);
  const rank = { failed: 5, running: 4, waiting: 3, succeeded: 2, skipped: 1 } as const;
  const overlays = new Map<string, NodeOverlay>();
  for (const [nodeId, list] of byNode) {
    const worst = list.reduce((a, b) => (rank[b.status] > rank[a.status] ? b : a));
    const ran = list.filter((s) => s.status !== 'skipped');
    const total = ran.reduce((sum, s) => sum + (s.durationMs ?? 0), 0);
    overlays.set(nodeId, {
      status: worst.status,
      durationMs: ran.some((s) => s.durationMs !== null) ? total : null,
      runs: Math.max(1, ran.length),
    });
  }
  return overlays;
}

export function RunWorkflowGraph({ run }: { run: RunDetail }) {
  const version = useWorkflowVersion(run.target.id, run.target.version);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const overlays = useMemo(() => overlaysOf(run.workflowSteps), [run.workflowSteps]);
  // `isLoading`, not `isPending`: without a version number the query never runs.
  if (version.isLoading) return <Skeleton className="h-96 w-full" />;
  if (!version.data)
    return (
      <p className="text-sm text-muted-foreground">
        The workflow version of this run is no longer available.
      </p>
    );
  const nodeId = selected.size === 1 ? [...selected][0] : undefined;
  const steps = run.workflowSteps.filter((s) => s.nodeId === nodeId);
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <WorkflowCanvas
        label="Workflow run"
        graph={{ nodes: version.data.nodes, edges: version.data.edges }}
        selected={selected}
        onSelect={setSelected}
        overlays={overlays}
      />
      <section aria-label="Step details" className="space-y-3 text-sm">
        {nodeId === undefined ? (
          <p className="text-muted-foreground">Select a step to see what it received and returned.</p>
        ) : steps.length === 0 ? (
          <p className="text-muted-foreground">This step has not run.</p>
        ) : (
          steps.map((step) => (
            <div key={step.key} className="space-y-2 rounded-lg border p-3">
              <p className="font-medium">
                {step.label}
                {step.key !== step.nodeId ? (
                  <span className="ml-1 font-mono text-xs text-muted-foreground">{step.key}</span>
                ) : null}
              </p>
              <p className="text-xs text-muted-foreground">
                {step.status}
                {step.attempt > 1 ? ` · attempt ${step.attempt}` : ''}
                {step.durationMs !== null ? ` · ${formatDuration(step.durationMs)}` : ''}
                {step.exit && step.exit !== 'next' ? ` · took “${step.exit.replace(/^case:/, '')}”` : ''}
                {step.resumeAt ? ` · continues ${new Date(step.resumeAt).toLocaleString()}` : ''}
              </p>
              {step.error ? <p className="text-xs text-destructive">{step.error}</p> : null}
              {step.input !== null ? <JsonViewer value={step.input} label={`Input of ${step.key}`} /> : null}
              {step.output !== null ? (
                <JsonViewer value={step.output} label={`Output of ${step.key}`} />
              ) : null}
            </div>
          ))
        )}
      </section>
    </div>
  );
}
