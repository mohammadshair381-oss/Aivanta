// Workflow graphs (P10-02…P10-04): node and edge model, structural validation and reference checks.
// Pure: shared by the API (save-time validation), the worker (execution order) and the builder.
import { type ExpressionNode, parseTemplate } from '../template/parse';

export const NODE_TYPES = [
  'start',
  'prompt',
  'browser_task',
  'http',
  'transform',
  'condition',
  'switch',
  'for_each',
  'parallel',
  'join',
  'delay',
  'set_variable',
  'notify',
  'end',
] as const;
export type NodeType = (typeof NODE_TYPES)[number];

export interface WorkflowNode {
  id: string;
  type: NodeType;
  label: string;
  config: Record<string, unknown>;
  /** Per-node policies (P10-06). */
  retries: number;
  timeoutSeconds: number | null;
  continueOnError: boolean;
  position: { x: number; y: number };
}

/**
 * `handle` says which exit of the source the edge leaves from: `next` for ordinary nodes, `true` /
 * `false` (condition), `case:<value>` / `default` (switch), `body` / `done` (for_each), `branch`
 * (parallel, any number), and `error` (any node: taken when the node fails).
 */
export interface WorkflowEdge {
  id: string;
  source: string;
  target: string;
  handle: string;
}

export interface WorkflowGraph {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export interface GraphIssue {
  /** Node or edge the problem belongs to (shown on the canvas), or null for the whole graph. */
  nodeId: string | null;
  message: string;
}

export const MAX_FOR_EACH_ITEMS = 100;

/** Exits each node type may use (besides `error`). */
export function allowedHandles(node: WorkflowNode): (handle: string) => boolean {
  switch (node.type) {
    case 'end':
      return () => false;
    case 'condition':
      return (h) => h === 'true' || h === 'false';
    case 'switch':
      return (h) => h === 'default' || h.startsWith('case:');
    case 'for_each':
      return (h) => h === 'body' || h === 'done';
    case 'parallel':
      return (h) => h === 'branch';
    default:
      return (h) => h === 'next';
  }
}

/** Template fields per node type (their `{{ … }}` references are checked). */
const TEMPLATE_FIELDS: Partial<Record<NodeType, string[]>> = {
  http: ['url', 'body'],
  transform: ['template'],
  condition: ['left', 'right'],
  switch: ['value'],
  for_each: ['items'],
  set_variable: ['value'],
  notify: ['url', 'body', 'subject', 'to'],
  end: ['output'],
};

/** Fields that must be present (non-empty) per node type (P10-04 "required configuration"). */
const REQUIRED: Partial<Record<NodeType, string[]>> = {
  prompt: ['targetId'],
  browser_task: ['targetId'],
  http: ['url', 'method'],
  transform: ['template'],
  condition: ['left', 'operator'],
  switch: ['value'],
  for_each: ['items'],
  join: ['mode'],
  delay: ['seconds'],
  set_variable: ['name'],
  notify: ['channel'],
};

const ROOTS = new Set(['input', 'vars', 'steps', 'item', 'index', 'secrets']);

export const outgoing = (graph: WorkflowGraph, id: string) => graph.edges.filter((e) => e.source === id);
export const incoming = (graph: WorkflowGraph, id: string) => graph.edges.filter((e) => e.target === id);

/** Nodes reachable from `from` (inclusive). */
export function reachableFrom(graph: WorkflowGraph, from: string): Set<string> {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const edge of outgoing(graph, id)) stack.push(edge.target);
  }
  return seen;
}

/** A cycle as a path of node IDs, or null. Loops are expressed with for_each, never with edges back. */
export function findCycle(graph: WorkflowGraph): string[] | null {
  const state = new Map<string, 'visiting' | 'done'>();
  const path: string[] = [];
  const visit = (id: string): string[] | null => {
    if (state.get(id) === 'done') return null;
    if (state.get(id) === 'visiting') return [...path.slice(path.indexOf(id)), id];
    state.set(id, 'visiting');
    path.push(id);
    for (const edge of outgoing(graph, id)) {
      const cycle = visit(edge.target);
      if (cycle) return cycle;
    }
    path.pop();
    state.set(id, 'done');
    return null;
  };
  for (const node of graph.nodes) {
    const cycle = visit(node.id);
    if (cycle) return cycle;
  }
  return null;
}

/** IDs of steps a template refers to via `{{ steps.<id>… }}`, plus syntax and root errors. */
export function templateReferences(source: string): { steps: string[]; errors: string[] } {
  const parsed = parseTemplate(source);
  const steps: string[] = [];
  const errors = parsed.errors.map((e) => e.message);
  for (const node of parsed.nodes) {
    if (node.kind !== 'expr') continue;
    const path = (node as ExpressionNode).path;
    const root = String(path[0]);
    if (!ROOTS.has(root)) errors.push(`Unknown name "${root}" (use input, vars, steps, item or index)`);
    if (root === 'steps' && path[1] !== undefined) steps.push(String(path[1]));
  }
  return { steps, errors };
}

/** Full save-time validation (P10-04). An empty list means the graph can run. */
export function validateGraph(graph: WorkflowGraph): GraphIssue[] {
  const issues: GraphIssue[] = [];
  const ids = new Set<string>();
  for (const node of graph.nodes) {
    if (ids.has(node.id)) issues.push({ nodeId: node.id, message: `Two nodes share the ID "${node.id}"` });
    ids.add(node.id);
  }
  const starts = graph.nodes.filter((n) => n.type === 'start');
  if (starts.length !== 1)
    issues.push({
      nodeId: null,
      message: starts.length ? 'A workflow has exactly one start node' : 'Add a start node',
    });
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));

  for (const edge of graph.edges) {
    const source = byId.get(edge.source);
    if (!source || !byId.has(edge.target)) {
      issues.push({ nodeId: edge.source, message: 'A connection points to a node that does not exist' });
      continue;
    }
    if (edge.target === edge.source)
      issues.push({ nodeId: edge.source, message: 'A node cannot connect to itself' });
    if (edge.handle !== 'error' && !allowedHandles(source)(edge.handle)) {
      issues.push({
        nodeId: source.id,
        message: `"${source.label || source.type}" has no "${edge.handle}" exit`,
      });
    }
    if (byId.get(edge.target)?.type === 'start')
      issues.push({ nodeId: edge.target, message: 'Nothing can lead into the start node' });
  }

  issues.push(...bodyIssues(graph));
  const cycle = findCycle(graph);
  if (cycle)
    issues.push({
      nodeId: cycle[0] ?? null,
      message: `These nodes form a loop: ${cycle.join(' → ')}. Use a "for each" node to repeat steps.`,
    });

  const start = starts[0];
  const reachable = start ? reachableFrom(graph, start.id) : new Set<string>();
  for (const node of graph.nodes) {
    if (start && !reachable.has(node.id))
      issues.push({
        nodeId: node.id,
        message: `"${node.label || node.type}" cannot be reached from the start`,
      });
    for (const field of REQUIRED[node.type] ?? []) {
      const value = node.config[field];
      if (value === undefined || value === null || value === '') {
        issues.push({ nodeId: node.id, message: `"${node.label || node.type}" needs ${field}` });
      }
    }
    if (node.type === 'for_each') {
      const max = Number(node.config.max ?? MAX_FOR_EACH_ITEMS);
      if (!Number.isInteger(max) || max < 1 || max > MAX_FOR_EACH_ITEMS) {
        issues.push({ nodeId: node.id, message: `"for each" handles 1 to ${MAX_FOR_EACH_ITEMS} items` });
      }
      if (!outgoing(graph, node.id).some((e) => e.handle === 'body'))
        issues.push({ nodeId: node.id, message: '"for each" needs a body' });
    }
    if (node.type === 'join' && incoming(graph, node.id).length < 2) {
      issues.push({ nodeId: node.id, message: 'A join waits for at least two branches' });
    }
    if (node.type === 'delay') {
      const seconds = Number(node.config.seconds);
      if (!Number.isFinite(seconds) || seconds < 1 || seconds > 30 * 86_400)
        issues.push({ nodeId: node.id, message: 'Delays are 1 second to 30 days' });
    }
    // References must point to nodes that run before this one (P10-03).
    const before = new Set(
      graph.nodes.filter((n) => n.id !== node.id && reachableFrom(graph, n.id).has(node.id)).map((n) => n.id),
    );
    for (const field of TEMPLATE_FIELDS[node.type] ?? []) {
      const value = node.config[field];
      if (typeof value !== 'string' || !value) continue;
      const refs = templateReferences(value);
      for (const message of refs.errors) issues.push({ nodeId: node.id, message: `${field}: ${message}` });
      for (const ref of refs.steps) {
        if (!byId.has(ref)) issues.push({ nodeId: node.id, message: `${field}: there is no step "${ref}"` });
        else if (!before.has(ref))
          issues.push({ nodeId: node.id, message: `${field}: step "${ref}" does not run before this one` });
      }
    }
  }
  return issues;
}

/** Nodes of each for-each body (nested bodies included in the outer one). */
export function bodyNodes(graph: WorkflowGraph, forEachId: string): Set<string> {
  const nodes = new Set<string>();
  for (const edge of outgoing(graph, forEachId)) {
    if (edge.handle === 'body') for (const id of reachableFrom(graph, edge.target)) nodes.add(id);
  }
  return nodes;
}

/** Structural problems with for-each bodies, for save-time validation. */
export function bodyIssues(graph: WorkflowGraph): { nodeId: string; message: string }[] {
  const issues: { nodeId: string; message: string }[] = [];
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  for (const node of graph.nodes) {
    if (node.type !== 'for_each') continue;
    const body = bodyNodes(graph, node.id);
    for (const id of body) {
      // Every edge into a body node must come from the body itself or from the loop's body exit.
      for (const edge of graph.edges) {
        if (edge.target !== id) continue;
        const inside = body.has(edge.source) || (edge.source === node.id && edge.handle === 'body');
        if (!inside) {
          issues.push({
            nodeId: id,
            message: `"${byId.get(id)?.label || id}" is inside the loop "${node.label || node.id}" and cannot also be reached from outside it`,
          });
        }
      }
      if (byId.get(id)?.type === 'end') {
        issues.push({ nodeId: id, message: 'An end node cannot be inside a loop' });
      }
    }
  }
  return issues;
}
