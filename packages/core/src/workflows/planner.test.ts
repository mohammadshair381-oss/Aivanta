import { describe, expect, it } from 'vitest';
import type { WorkflowGraph, WorkflowNode } from './graph';
import { bodyIssues } from './graph';
import { type StepState, frameOf, iterationOutput, planFrame } from './planner';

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
const done = (exit = 'next', output: unknown = null): StepState => ({ status: 'succeeded', exit, output });
const keys = (plan: { ready: { key: string }[] }) => plan.ready.map((r) => r.key);

const branching: WorkflowGraph = {
  nodes: [
    node('start', 'start'),
    node('check', 'condition'),
    node('yes', 'transform'),
    node('no', 'transform'),
    node('out', 'end'),
  ],
  edges: [
    edge('start', 'check'),
    edge('check', 'yes', 'true'),
    edge('check', 'no', 'false'),
    edge('yes', 'out'),
    edge('no', 'out'),
  ],
};

describe('workflow planner (P10-05)', () => {
  it('starts at the start node and follows the taken exit, skipping the other branch', () => {
    const top = frameOf(branching, null, '');
    expect(keys(planFrame(branching, top, new Map()))).toEqual(['start']);
    const afterCheck = new Map([
      ['start', done()],
      ['check', done('true')],
    ]);
    const plan = planFrame(branching, top, afterCheck);
    expect(keys(plan)).toEqual(['yes']);
    expect(plan.skip).toEqual(['no']);
    const merged = planFrame(
      branching,
      top,
      new Map([...afterCheck, ['yes', done()], ['no', { status: 'skipped', exit: null }]]),
    );
    expect(keys(merged)).toEqual(['out']);
  });

  it('waits for running steps and reports them in flight; finishes when nothing is left', () => {
    const top = frameOf(branching, null, '');
    const running = planFrame(branching, top, new Map([['start', { status: 'running', exit: null }]]));
    expect(running).toMatchObject({ ready: [], inFlight: ['start'], done: false });
    const all = new Map<string, StepState>([
      ['start', done()],
      ['check', done('false')],
      ['yes', { status: 'skipped', exit: null }],
      ['no', done()],
      ['out', done()],
    ]);
    expect(planFrame(branching, top, all).done).toBe(true);
  });

  it('joins parallel branches in all and any mode', () => {
    const graph = (mode: string): WorkflowGraph => ({
      nodes: [
        node('start', 'start'),
        node('fan', 'parallel'),
        node('a', 'http'),
        node('b', 'http'),
        node('join', 'join', { mode }),
      ],
      edges: [
        edge('start', 'fan'),
        edge('fan', 'a', 'branch'),
        edge('fan', 'b', 'branch'),
        edge('a', 'join'),
        edge('b', 'join'),
      ],
    });
    const fanned = new Map([
      ['start', done()],
      ['fan', done('branch')],
    ]);
    const all = graph('all');
    expect(keys(planFrame(all, frameOf(all, null, ''), fanned))).toEqual(['a', 'b']);
    const oneDone = new Map<string, StepState>([
      ...fanned,
      ['a', done()],
      ['b', { status: 'running', exit: null }],
    ]);
    expect(keys(planFrame(all, frameOf(all, null, ''), oneDone))).toEqual([]);
    const any = graph('any');
    expect(keys(planFrame(any, frameOf(any, null, ''), oneDone))).toEqual(['join']);
  });

  it('takes the error exit when a step fails with an error branch', () => {
    const graph: WorkflowGraph = {
      nodes: [node('start', 'start'), node('call', 'http'), node('ok', 'transform'), node('alert', 'notify')],
      edges: [edge('start', 'call'), edge('call', 'ok'), edge('call', 'alert', 'error')],
    };
    const plan = planFrame(
      graph,
      frameOf(graph, null, ''),
      new Map([
        ['start', done()],
        ['call', { status: 'failed', exit: 'error' }],
      ]),
    );
    expect(keys(plan)).toEqual(['alert']);
    expect(plan.skip).toEqual(['ok']);
  });

  it('runs for-each bodies as frames with prefixed keys', () => {
    const graph: WorkflowGraph = {
      nodes: [
        node('start', 'start'),
        node('each', 'for_each'),
        node('enrich', 'prompt'),
        node('post', 'http'),
        node('out', 'end'),
      ],
      edges: [
        edge('start', 'each'),
        edge('each', 'enrich', 'body'),
        edge('enrich', 'post'),
        edge('each', 'out', 'done'),
      ],
    };
    const top = frameOf(graph, null, '');
    expect([...top.nodes].sort()).toEqual(['each', 'out', 'start']);
    const body = frameOf(graph, 'each', 'each#1/');
    expect([...body.nodes].sort()).toEqual(['enrich', 'post']);
    expect(keys(planFrame(graph, body, new Map()))).toEqual(['each#1/enrich']);
    const finished = new Map([
      ['each#1/enrich', done()],
      ['each#1/post', done('next', { status: 200 })],
    ]);
    expect(planFrame(graph, body, finished).done).toBe(true);
    expect(iterationOutput(graph, body, finished)).toEqual({ status: 200 });
    expect(bodyIssues(graph)).toEqual([]);
    const leaky = { ...graph, edges: [...graph.edges, edge('start', 'post')] };
    expect(bodyIssues(leaky)[0]?.message).toContain('cannot also be reached from outside it');
  });
});
