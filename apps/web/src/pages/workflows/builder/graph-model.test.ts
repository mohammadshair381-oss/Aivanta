// The builder's model (P10-08): exits, auto-layout, undo/redo and paste.
import { describe, expect, it } from 'vitest';
import {
  autoLayout,
  edgeId,
  exitsOf,
  fromFlow,
  historyOf,
  newNode,
  pasteNodes,
  record,
  redo,
  toFlowEdges,
  toFlowNodes,
  undo,
} from './graph-model';

const at = { x: 0, y: 0 };

describe('workflow builder model', () => {
  it('offers the exits each node type has', () => {
    const condition = newNode('condition', [], at);
    expect(exitsOf(condition).map((e) => e.id)).toEqual(['true', 'false']);
    const sw = { ...newNode('switch', [], at), config: { value: 'x', cases: ['a', 'b'] } };
    expect(exitsOf(sw).map((e) => e.id)).toEqual(['case:a', 'case:b', 'default']);
    expect(exitsOf(newNode('for_each', [], at)).map((e) => e.id)).toEqual(['body', 'done']);
    expect(exitsOf(newNode('end', [], at))).toEqual([]);
  });

  it('names new nodes uniquely and starts from the type defaults', () => {
    const node = newNode('http', ['http_1'], at);
    expect(node).toMatchObject({
      id: 'http_2',
      label: 'HTTP request',
      config: { method: 'GET' },
      retries: 0,
    });
    expect(newNode('start', [], at).id).toBe('start');
  });

  it('round-trips through React Flow nodes and edges', () => {
    const nodes = [newNode('start', [], at), newNode('end', [], { x: 0, y: 100 })];
    const edges = [
      { id: edgeId('start', 'next', 'end_1'), source: 'start', target: 'end_1', handle: 'next' },
    ];
    expect(fromFlow(toFlowNodes(nodes), toFlowEdges(edges))).toEqual({ nodes, edges });
  });

  it('lays nodes out in rows by distance from the start', () => {
    const start = newNode('start', [], { x: 500, y: 500 });
    const check = { ...newNode('condition', [], at), id: 'check' };
    const yes = { ...newNode('transform', [], { x: -10, y: 0 }), id: 'yes' };
    const no = { ...newNode('transform', [], { x: 10, y: 0 }), id: 'no' };
    const done = { ...newNode('end', [], at), id: 'done' };
    const laid = autoLayout(
      [start, check, yes, no, done],
      [
        { id: '1', source: 'start', target: 'check', handle: 'next' },
        { id: '2', source: 'check', target: 'yes', handle: 'true' },
        { id: '3', source: 'check', target: 'no', handle: 'false' },
        { id: '4', source: 'yes', target: 'done', handle: 'next' },
        { id: '5', source: 'no', target: 'done', handle: 'next' },
      ],
    );
    const pos = Object.fromEntries(laid.map((n) => [n.id, n.position]));
    expect(pos.start).toEqual({ x: 0, y: 0 });
    expect(pos.check?.y).toBe(130);
    expect(pos.yes).toEqual({ x: -120, y: 260 });
    expect(pos.no).toEqual({ x: 120, y: 260 });
    expect(pos.done?.y).toBe(390);
  });

  it('undoes and redoes', () => {
    let h = historyOf(1);
    h = record(h, 2);
    h = record(h, 3);
    h = undo(undo(h));
    expect(h.present).toBe(1);
    h = redo(h);
    expect(h.present).toBe(2);
    expect(record(h, 9).future).toEqual([]);
    expect(undo(historyOf(1))).toEqual(historyOf(1));
  });

  it('pastes copies with fresh IDs, keeping the edges between them', () => {
    const a = { ...newNode('http', [], at), id: 'http_1' };
    const b = { ...newNode('transform', [], { x: 0, y: 100 }), id: 'transform_1' };
    const pasted = pasteNodes(
      {
        nodes: [a, b, newNode('start', [], at)],
        edges: [{ id: 'e', source: 'http_1', target: 'transform_1', handle: 'next' }],
      },
      ['start', 'http_1', 'transform_1'],
    );
    expect(pasted.nodes.map((n) => [n.id, n.position])).toEqual([
      ['http_2', { x: 40, y: 40 }],
      ['transform_2', { x: 40, y: 140 }],
    ]);
    expect(pasted.edges).toEqual([
      { id: 'http_2:next->transform_2', source: 'http_2', target: 'transform_2', handle: 'next' },
    ]);
  });
});
