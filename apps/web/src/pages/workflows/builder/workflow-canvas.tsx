// The React Flow canvas (P10-08, P10-09): editable in the builder, read-only with run status in
// the run view. Zoom, pan, minimap and controls come from React Flow.
import {
  Background,
  type Connection,
  Controls,
  type Edge,
  EdgeChangeset,
  MiniMap,
  NodeChangeset,
  ReactFlow,
  ReactFlowProvider,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useTheme } from 'next-themes';
import { useMemo } from 'react';
import {
  type FlowNode,
  type NodeOverlay,
  type WorkflowEdgeDto,
  type WorkflowNodeDto,
  edgeId,
  fromFlow,
  toFlowEdges,
  toFlowNodes,
} from './graph-model';
import { WorkflowNode } from './workflow-node';

export interface Graph {
  nodes: WorkflowNodeDto[];
  edges: WorkflowEdgeDto[];
}

const nodeTypes = { workflow: WorkflowNode };

interface CanvasProps {
  graph: Graph;
  selected: ReadonlySet<string>;
  onSelect: (ids: Set<string>) => void;
  /** Editing; `record` is false for intermediate states (a drag in progress). */
  onChange?: (graph: Graph, record: boolean) => void;
  issues?: Map<string, string[]>;
  overlays?: Map<string, NodeOverlay>;
  label: string;
}

function Canvas({ graph, selected, onSelect, onChange, issues, overlays, label }: CanvasProps) {
  const { resolvedTheme } = useTheme();
  const readOnly = !onChange;
  const nodes = useMemo(
    () => toFlowNodes(graph.nodes, issues, overlays).map((n) => ({ ...n, selected: selected.has(n.id) })),
    [graph.nodes, issues, overlays, selected],
  );
  const edges = useMemo(() => toFlowEdges(graph.edges), [graph.edges]);

  const onNodesChange = (changeset: NodeChangeset<FlowNode>) => {
    const changes = changeset.toArray();
    const selection = changes.filter((c) => c.type === 'select');
    if (selection.length) {
      const next = new Set(selected);
      for (const c of selection) {
        if (c.selected) next.add(c.id);
        else next.delete(c.id);
      }
      onSelect(next);
    }
    if (!onChange) return;
    const meaningful = changes.filter((c) => c.type === 'position' || c.type === 'remove');
    if (!meaningful.length) return;
    const nextNodes = new NodeChangeset<FlowNode>(meaningful).applyTo(nodes);
    const removed = new Set(changes.filter((c) => c.type === 'remove').map((c) => c.id));
    const nextEdges = edges.filter((e) => !removed.has(e.source) && !removed.has(e.target));
    const dragging = changes.some((c) => c.type === 'position' && c.dragging);
    onChange(fromFlow(nextNodes, nextEdges), !dragging);
  };

  const onEdgesChange = (changeset: EdgeChangeset) => {
    if (!onChange) return;
    const removals = changeset.toArray().filter((c) => c.type === 'remove');
    if (!removals.length) return;
    onChange(fromFlow(nodes, new EdgeChangeset(removals).applyTo(edges)), true);
  };

  const onConnect = (connection: Connection) => {
    if (!onChange || !connection.source || !connection.target || connection.source === connection.target)
      return;
    const handle = connection.sourceHandle ?? 'next';
    const id = edgeId(connection.source, handle, connection.target);
    if (graph.edges.some((e) => e.id === id)) return;
    const next: Edge = { id, source: connection.source, target: connection.target, sourceHandle: handle };
    onChange(fromFlow(nodes, [...edges, next]), true);
  };

  return (
    <div
      className="h-[min(70vh,44rem)] min-h-[28rem] w-full overflow-hidden rounded-lg border bg-muted/20"
      role="group"
      aria-label={label}
    >
      <ReactFlow<FlowNode>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        nodesDraggable={!readOnly}
        nodesConnectable={!readOnly}
        edgesFocusable={!readOnly}
        deleteKeyCode={readOnly ? null : ['Backspace', 'Delete']}
        forceColorMode={resolvedTheme === 'dark' ? 'dark' : 'light'}
        fitView
        fitViewOptions={{ padding: 0.2, maxZoom: 1.1 }}
        minZoom={0.2}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={20} size={1} />
        <Controls showInteractive={false} />
        <MiniMap
          pannable
          zoomable
          className="!hidden sm:!block"
          style={{ width: 120, height: 80 }}
          ariaLabel="Workflow overview"
        />
      </ReactFlow>
    </div>
  );
}

export function WorkflowCanvas(props: CanvasProps) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}
