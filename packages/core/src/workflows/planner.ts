// Workflow execution planning (P10-05): given the graph and the checkpointed steps, which nodes run
// next. Pure and deterministic, so a worker that resumes after a crash computes the same frontier
// from the persisted steps alone.
//
// Edges resolve as "fired" (the source finished and took that exit) or "dead" (the source finished
// on another exit, or was skipped). A node is ready once every incoming edge is resolved and at
// least one fired; when every incoming edge is dead it is skipped and its exits die too. A join in
// `any` mode is ready as soon as one incoming edge fires.
//
// For-each bodies are frames: the body's nodes run once per item under the key prefix
// `<forEachId>#<index>/`, with only the body's own edges in view.
import { type WorkflowGraph, type WorkflowNode, bodyNodes, outgoing } from './graph';

export type StepStatus = 'running' | 'waiting' | 'succeeded' | 'failed' | 'skipped';

export interface StepState {
  status: StepStatus;
  /** The exit taken when the step finished (`next`, `true`, `case:x`, `error`, …). */
  exit: string | null;
  output?: unknown;
}

export type StepMap = ReadonlyMap<string, StepState>;

export interface Frame {
  /** Step-key prefix: '' for the top level, `<forEachId>#<i>/` (nested: concatenated) in bodies. */
  prefix: string;
  /** Nodes that belong to this frame (nested bodies excluded). */
  nodes: Set<string>;
  /** The for-each node whose body this is, or null at the top level. */
  owner: string | null;
}

/** The frame directly inside `owner` (or the top frame when `owner` is null). */
export function frameOf(graph: WorkflowGraph, owner: string | null, prefix: string): Frame {
  const candidate = owner === null ? new Set(graph.nodes.map((n) => n.id)) : bodyNodes(graph, owner);
  for (const node of graph.nodes) {
    if (node.type !== 'for_each' || !candidate.has(node.id)) continue;
    for (const inner of bodyNodes(graph, node.id)) candidate.delete(inner);
  }
  return { prefix, nodes: candidate, owner };
}

export type EdgeState = 'fired' | 'dead' | 'pending';

function edgeState(edge: { source: string; handle: string }, frame: Frame, steps: StepMap): EdgeState {
  // The loop's body edges are the entry of a body frame: they fire for every iteration.
  if (edge.source === frame.owner) return edge.handle === 'body' ? 'fired' : 'dead';
  const step = steps.get(frame.prefix + edge.source);
  if (!step || step.status === 'running' || step.status === 'waiting') return 'pending';
  if (step.status === 'skipped') return 'dead';
  return step.exit === edge.handle ? 'fired' : 'dead';
}

export interface Plan {
  /** Step keys to start now, with their nodes. */
  ready: { key: string; node: WorkflowNode }[];
  /** Step keys to record as skipped (dead path). */
  skip: string[];
  /** Steps still running or parked. */
  inFlight: string[];
  /** No node can make progress any more: the frame is finished. */
  done: boolean;
}

/** The next actions inside one frame. */
export function planFrame(graph: WorkflowGraph, frame: Frame, steps: StepMap): Plan {
  const plan: Plan = { ready: [], skip: [], inFlight: [], done: false };
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  // Skips can cascade, so resolve them against a working copy until nothing changes.
  const view = new Map(steps);
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of frame.nodes) {
      const key = frame.prefix + id;
      if (view.has(key)) continue;
      const node = byId.get(id);
      if (!node) continue;
      const incoming = graph.edges.filter(
        (e) => e.target === id && (frame.nodes.has(e.source) || e.source === frame.owner),
      );
      if (incoming.length === 0) {
        // Only the start node (top frame) and body entries have no incoming edges in view.
        if (frame.owner === null && node.type !== 'start') continue;
        if (!plan.ready.some((r) => r.key === key)) plan.ready.push({ key, node });
        continue;
      }
      const states = incoming.map((e) => edgeState(e, frame, view));
      const anyFired = states.includes('fired');
      if (node.type === 'join' && node.config.mode === 'any' && anyFired) {
        if (!plan.ready.some((r) => r.key === key)) plan.ready.push({ key, node });
        continue;
      }
      if (states.includes('pending')) continue;
      if (anyFired) {
        if (!plan.ready.some((r) => r.key === key)) plan.ready.push({ key, node });
      } else {
        plan.skip.push(key);
        view.set(key, { status: 'skipped', exit: null });
        changed = true;
      }
    }
  }
  for (const id of frame.nodes) {
    const step = view.get(frame.prefix + id);
    if (step && (step.status === 'running' || step.status === 'waiting'))
      plan.inFlight.push(frame.prefix + id);
  }
  plan.done = plan.ready.length === 0 && plan.inFlight.length === 0;
  return plan;
}

/** The output of a finished body iteration: the outputs of its last nodes. */
export function iterationOutput(graph: WorkflowGraph, frame: Frame, steps: StepMap): unknown {
  const leaves = [...frame.nodes].filter((id) => !outgoing(graph, id).some((e) => frame.nodes.has(e.target)));
  const outputs = leaves
    .map((id) => [id, steps.get(frame.prefix + id)] as const)
    .filter(([, s]) => s && s.status !== 'skipped');
  if (outputs.length === 1) return outputs[0]?.[1]?.output ?? null;
  return Object.fromEntries(outputs.map(([id, s]) => [id, s?.output ?? null]));
}

/** Outputs of a frame's finished steps by node ID, for `{{ steps.<id>.output }}`. */
export function frameScope(
  frame: Frame,
  steps: StepMap,
  outer: Record<string, unknown> = {},
): Record<string, unknown> {
  const scoped: Record<string, unknown> = { ...outer };
  for (const id of frame.nodes) {
    const step = steps.get(frame.prefix + id);
    if (step && (step.status === 'succeeded' || step.status === 'failed')) {
      scoped[id] = { output: step.output ?? null, status: step.status };
    }
  }
  return scoped;
}
