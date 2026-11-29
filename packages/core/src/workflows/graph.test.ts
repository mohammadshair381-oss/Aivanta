import { describe, expect, it } from 'vitest';
import { type WorkflowGraph, type WorkflowNode, findCycle, templateReferences, validateGraph } from './graph';

const node = (
  id: string,
  type: WorkflowNode['type'],
  config: Record<string, unknown> = {},
): WorkflowNode => ({
  id,
  type,
  label: id,
  config,
  retries: 0,
  timeoutSeconds: null,
  continueOnError: false,
  position: { x: 0, y: 0 },
});
const edge = (source: string, target: string, handle = 'next') => ({
  id: `${source}-${target}-${handle}`,
  source,
  target,
  handle,
});

const valid: WorkflowGraph = {
  nodes: [
    node('start', 'start'),
    node('classify', 'prompt', { targetId: 'p1' }),
    node('check', 'condition', {
      left: '{{ steps.classify.output.urgency }}',
      operator: 'equals',
      right: 'high',
    }),
    node('page', 'notify', {
      channel: 'webhook',
      url: 'https://hooks.example.com/x',
      body: '{{ steps.classify.output }}',
    }),
    node('done', 'end', { output: '{{ steps.classify.output }}' }),
  ],
  edges: [
    edge('start', 'classify'),
    edge('classify', 'check'),
    edge('check', 'page', 'true'),
    edge('check', 'done', 'false'),
    edge('page', 'done'),
  ],
};

describe('workflow graph validation (P10-04)', () => {
  it('accepts a well-formed graph', () => {
    expect(validateGraph(valid)).toEqual([]);
  });

  it('needs exactly one start node and reachable nodes', () => {
    const noStart = {
      nodes: valid.nodes.filter((n) => n.type !== 'start'),
      edges: valid.edges.filter((e) => e.source !== 'start'),
    };
    expect(validateGraph(noStart).map((i) => i.message)).toContain('Add a start node');
    const orphan = { ...valid, nodes: [...valid.nodes, node('lonely', 'delay', { seconds: 5 })] };
    expect(validateGraph(orphan)).toContainEqual({
      nodeId: 'lonely',
      message: '"lonely" cannot be reached from the start',
    });
  });

  it('rejects cycles and names the loop', () => {
    const looped = { ...valid, edges: [...valid.edges, edge('page', 'classify')] };
    expect(findCycle(looped)).toEqual(['classify', 'check', 'page', 'classify']);
    expect(validateGraph(looped).some((i) => i.message.includes('form a loop'))).toBe(true);
  });

  it('checks exits, required settings and references', () => {
    const bad: WorkflowGraph = {
      nodes: [
        node('start', 'start'),
        node('fetch', 'http', { method: 'GET' }),
        node('use', 'transform', { template: '{{ steps.later.output }} {{ steps.nope }} {{ secretz }}' }),
        node('later', 'set_variable', { name: 'x', value: '1' }),
      ],
      edges: [edge('start', 'fetch'), edge('fetch', 'use', 'true'), edge('use', 'later')],
    };
    const messages = validateGraph(bad).map((i) => `${i.nodeId}: ${i.message}`);
    expect(messages).toEqual(
      expect.arrayContaining([
        'fetch: "fetch" has no "true" exit',
        'fetch: "fetch" needs url',
        'use: template: step "later" does not run before this one',
        'use: template: there is no step "nope"',
        'use: template: Unknown name "secretz" (use input, vars, steps, item or index)',
      ]),
    );
  });

  it('bounds for-each and requires two branches for a join', () => {
    const graph: WorkflowGraph = {
      nodes: [
        node('start', 'start'),
        node('each', 'for_each', { items: '{{ input.rows }}', max: 1000 }),
        node('join', 'join', { mode: 'all' }),
      ],
      edges: [edge('start', 'each'), edge('each', 'join', 'done')],
    };
    const messages = validateGraph(graph).map((i) => i.message);
    expect(messages).toContain('"for each" handles 1 to 100 items');
    expect(messages).toContain('"for each" needs a body');
    expect(messages).toContain('A join waits for at least two branches');
  });

  it('reads step references from templates', () => {
    expect(templateReferences('{{ steps.a.output.x }} and {{ input.y }}')).toEqual({
      steps: ['a'],
      errors: [],
    });
  });
});
