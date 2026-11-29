// The builder's model (P10-08): node types and their exits, default settings, conversion between
// the saved graph and React Flow, auto-layout and undo history. Pure functions, unit tested.
import type { WorkflowDetail, WorkflowNodeType } from '@triggerx/shared';
import type { Edge, Node } from '@xyflow/react';

export type WorkflowNodeDto = WorkflowDetail['nodes'][number];
export type WorkflowEdgeDto = WorkflowDetail['edges'][number];

export interface NodeOverlay {
  status: 'running' | 'waiting' | 'succeeded' | 'failed' | 'skipped';
  durationMs: number | null;
  /** Several loop iterations ran this node. */
  runs: number;
}

export interface FlowNodeData extends Record<string, unknown> {
  node: WorkflowNodeDto;
  issues: string[];
  overlay: NodeOverlay | null;
}
export type FlowNode = Node<FlowNodeData, 'workflow'>;

export interface NodeTypeInfo {
  label: string;
  /** What the node does, in one line (palette and empty panel). */
  hint: string;
  /** Leaves TriggerX (may repeat after a crash, P10-05). */
  sideEffect: boolean;
  defaults: Record<string, unknown>;
}

export const NODE_INFO: Record<WorkflowNodeType, NodeTypeInfo> = {
  start: {
    label: 'Start',
    hint: 'Where the run begins; its input is the trigger input.',
    sideEffect: false,
    defaults: {},
  },
  prompt: {
    label: 'Prompt',
    hint: 'Send a prompt to an AI model.',
    sideEffect: true,
    defaults: { targetId: '', input: {} },
  },
  browser_task: {
    label: 'Browser task',
    hint: 'Open a website and work through a browser task.',
    sideEffect: true,
    defaults: { targetId: '', input: {} },
  },
  http: {
    label: 'HTTP request',
    hint: 'Call an API.',
    sideEffect: true,
    defaults: { method: 'GET', url: '', headers: [], body: '', timeoutSeconds: 30 },
  },
  transform: {
    label: 'Transform',
    hint: 'Build text or JSON from earlier results with a template.',
    sideEffect: false,
    defaults: { template: '', format: 'text' },
  },
  condition: {
    label: 'Condition',
    hint: 'Continue on the true or the false path.',
    sideEffect: false,
    defaults: { left: '', operator: 'equals', right: '' },
  },
  switch: {
    label: 'Switch',
    hint: 'Pick one path by value.',
    sideEffect: false,
    defaults: { value: '', cases: ['first', 'second'] },
  },
  for_each: {
    label: 'For each',
    hint: 'Repeat the steps on the body path for each item of a list.',
    sideEffect: false,
    defaults: { items: '', max: 10 },
  },
  parallel: { label: 'Parallel', hint: 'Start several paths at once.', sideEffect: false, defaults: {} },
  join: {
    label: 'Join',
    hint: 'Wait for all paths (or the first) to arrive.',
    sideEffect: false,
    defaults: { mode: 'all' },
  },
  delay: {
    label: 'Delay',
    hint: 'Wait, from seconds to days.',
    sideEffect: false,
    defaults: { seconds: 60 },
  },
  set_variable: {
    label: 'Set variable',
    hint: 'Remember a value as {{ vars.name }}.',
    sideEffect: false,
    defaults: { name: '', value: '' },
  },
  notify: {
    label: 'Notify',
    hint: 'Send a webhook or an email.',
    sideEffect: true,
    defaults: { channel: 'webhook', url: '', body: '' },
  },
  end: { label: 'End', hint: 'The run’s output.', sideEffect: false, defaults: { output: '' } },
};

/** Node types offered in the palette (there is always exactly one start). */
export const PALETTE: WorkflowNodeType[] = [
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
];

export interface ExitHandle {
  id: string;
  label: string | null;
}

/** The exits a node offers (React Flow source handles). `error` is offered by nodes that can fail. */
export function exitsOf(node: WorkflowNodeDto): ExitHandle[] {
  switch (node.type) {
    case 'end':
      return [];
    case 'condition':
      return [
        { id: 'true', label: 'true' },
        { id: 'false', label: 'false' },
      ];
    case 'switch': {
      const cases = Array.isArray(node.config.cases) ? (node.config.cases as unknown[]).map(String) : [];
      return [...cases.map((c) => ({ id: `case:${c}`, label: c })), { id: 'default', label: 'default' }];
    }
    case 'for_each':
      return [
        { id: 'body', label: 'each' },
        { id: 'done', label: 'done' },
      ];
    case 'parallel':
      return [{ id: 'branch', label: null }];
    default:
      return [{ id: 'next', label: null }];
  }
}

export const canFail = (type: WorkflowNodeType) =>
  !['start', 'end', 'parallel', 'join', 'delay'].includes(type);

export function newNodeId(type: WorkflowNodeType, existing: Iterable<string>): string {
  const taken = new Set(existing);
  for (let n = 1; ; n += 1) {
    const id = `${type}_${n}`;
    if (!taken.has(id)) return id;
  }
}

export function newNode(
  type: WorkflowNodeType,
  existing: Iterable<string>,
  position: { x: number; y: number },
): WorkflowNodeDto {
  return {
    id: type === 'start' ? 'start' : newNodeId(type, existing),
    type,
    label: NODE_INFO[type].label,
    config: structuredClone(NODE_INFO[type].defaults),
    retries: 0,
    timeoutSeconds: null,
    continueOnError: false,
    position,
  };
}

export const toFlowNodes = (
  nodes: WorkflowNodeDto[],
  issues: Map<string, string[]> = new Map(),
  overlays: Map<string, NodeOverlay> = new Map(),
): FlowNode[] =>
  nodes.map((node) => ({
    id: node.id,
    type: 'workflow',
    position: node.position,
    data: { node, issues: issues.get(node.id) ?? [], overlay: overlays.get(node.id) ?? null },
    deletable: node.type !== 'start',
  }));

export const toFlowEdges = (edges: WorkflowEdgeDto[]): Edge[] =>
  edges.map((edge) => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    sourceHandle: edge.handle,
    label: ['next', 'branch'].includes(edge.handle) ? undefined : edge.handle.replace(/^case:/, ''),
    className: edge.handle === 'error' ? 'workflow-edge-error' : undefined,
  }));

export const fromFlow = (
  nodes: FlowNode[],
  edges: Edge[],
): { nodes: WorkflowNodeDto[]; edges: WorkflowEdgeDto[] } => ({
  nodes: nodes.map((n) => ({
    ...n.data.node,
    position: { x: Math.round(n.position.x), y: Math.round(n.position.y) },
  })),
  edges: edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    handle: e.sourceHandle ?? 'next',
  })),
});

export const edgeId = (source: string, handle: string, target: string) => `${source}:${handle}->${target}`;

/**
 * Auto-layout (P10-08): rows by longest distance from the start, top to bottom; nodes in a row
 * keep their left-to-right order. Unreachable nodes go in a last row.
 */
export function autoLayout(
  nodes: WorkflowNodeDto[],
  edges: WorkflowEdgeDto[],
  gap = { x: 240, y: 130 },
): WorkflowNodeDto[] {
  const depth = new Map<string, number>();
  const start = nodes.find((n) => n.type === 'start');
  if (start) {
    // Longest path in a DAG by relaxation (graphs are small; validation rejects cycles).
    depth.set(start.id, 0);
    for (let round = 0; round < nodes.length; round += 1) {
      let changed = false;
      for (const edge of edges) {
        const d = depth.get(edge.source);
        if (d === undefined) continue;
        if ((depth.get(edge.target) ?? -1) < d + 1) {
          depth.set(edge.target, d + 1);
          changed = true;
        }
      }
      if (!changed) break;
    }
  }
  const lastRow = Math.max(0, ...depth.values()) + 1;
  const rows = new Map<number, WorkflowNodeDto[]>();
  for (const node of nodes) {
    const row = depth.get(node.id) ?? lastRow;
    rows.set(row, [...(rows.get(row) ?? []), node]);
  }
  const placed = new Map<string, { x: number; y: number }>();
  for (const [row, members] of rows) {
    members.sort((a, b) => a.position.x - b.position.x);
    members.forEach((node, i) => {
      placed.set(node.id, { x: Math.round((i - (members.length - 1) / 2) * gap.x), y: row * gap.y });
    });
  }
  return nodes.map((n) => ({ ...n, position: placed.get(n.id) ?? n.position }));
}

/** Undo/redo over snapshots of the graph (P10-08). */
export interface History<T> {
  past: T[];
  present: T;
  future: T[];
}
export const historyOf = <T>(present: T): History<T> => ({ past: [], present, future: [] });
export function record<T>(h: History<T>, next: T, limit = 100): History<T> {
  return { past: [...h.past, h.present].slice(-limit), present: next, future: [] };
}
export function undo<T>(h: History<T>): History<T> {
  const previous = h.past.at(-1);
  return previous === undefined
    ? h
    : { past: h.past.slice(0, -1), present: previous, future: [h.present, ...h.future] };
}
export function redo<T>(h: History<T>): History<T> {
  const [next, ...rest] = h.future;
  return next === undefined ? h : { past: [...h.past, h.present], present: next, future: rest };
}

/**
 * Paste (P10-08): copies of the given nodes with fresh IDs, offset so they do not cover the
 * originals, plus the edges between them.
 */
export function pasteNodes(
  copied: { nodes: WorkflowNodeDto[]; edges: WorkflowEdgeDto[] },
  existing: Iterable<string>,
  offset = 40,
): { nodes: WorkflowNodeDto[]; edges: WorkflowEdgeDto[] } {
  const taken = new Set(existing);
  const ids = new Map<string, string>();
  const nodes: WorkflowNodeDto[] = [];
  for (const node of copied.nodes) {
    if (node.type === 'start') continue;
    const id = newNodeId(node.type, taken);
    taken.add(id);
    ids.set(node.id, id);
    nodes.push({
      ...structuredClone(node),
      id,
      position: { x: node.position.x + offset, y: node.position.y + offset },
    });
  }
  const edges = copied.edges
    .filter((e) => ids.has(e.source) && ids.has(e.target))
    .map((e) => {
      const source = ids.get(e.source) as string;
      const target = ids.get(e.target) as string;
      return { id: edgeId(source, e.handle, target), source, target, handle: e.handle };
    });
  return { nodes, edges };
}
