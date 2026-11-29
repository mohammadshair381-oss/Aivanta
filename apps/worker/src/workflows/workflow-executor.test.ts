// Workflow engine unit tests (P10-12): every node type, branching, loops, joins, error handling,
// parking, cancellation and resume from checkpoints, against in-memory step storage. The database
// and multi-worker crash tests live in workflow-engine.test.ts.
import type { WorkflowNode } from '@triggerx/core';
import type { RunDoc } from '@triggerx/db';
import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import { ExecutionError, type Executor, RetryLaterError } from '../engine/executor';
import { type StoredStep, type WorkflowSnapshot, createWorkflowExecutor } from './workflow-executor';

const node = (
  id: string,
  type: WorkflowNode['type'],
  config: Record<string, unknown> = {},
  extra: Partial<WorkflowNode> = {},
): WorkflowNode => ({
  id,
  type,
  label: id,
  config,
  retries: 0,
  timeoutSeconds: null,
  continueOnError: false,
  position: { x: 0, y: 0 },
  ...extra,
});
const edge = (source: string, target: string, handle = 'next') => ({
  id: `${source}-${target}-${handle}`,
  source,
  target,
  handle,
});

function harness(
  snapshot: Omit<WorkflowSnapshot, 'timeoutSeconds'> & { timeoutSeconds?: number },
  options: { fetch?: typeof fetch; clock?: { t: number } } = {},
) {
  const steps = new Map<string, StoredStep>();
  let active = 0;
  const calls: string[] = [];
  const prompt: Executor = {
    async execute({ run, signal }) {
      calls.push(`prompt:${JSON.stringify(run.input)}`);
      if (run.input.fail === 'always') throw new ExecutionError('provider_unavailable', 'down', true);
      if (run.input.hang)
        await new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason as Error)),
        );
      const text = String(run.input.text ?? '');
      return {
        output: {
          format: 'json',
          text: '{}',
          json: { urgency: text.includes('!') ? 'high' : 'low', echo: text },
        },
        renderedPrompt: null,
        provider: null,
        model: 'mock',
        inputTokens: 10,
        outputTokens: 5,
        costMicroUsd: 3,
      };
    },
  };
  const requests: { url: string; headers: Record<string, string>; body: unknown }[] = [];
  const fakeFetch: typeof fetch = async (url, init) => {
    requests.push({ url: String(url), headers: init?.headers as Record<string, string>, body: init?.body });
    const status = String(url).includes('/fail') ? 503 : 200;
    return new Response(JSON.stringify({ ok: status === 200 }), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };
  const now = options.clock ? () => new Date(options.clock?.t ?? 0) : () => new Date();
  const executor = createWorkflowExecutor({
    getVersion: async () => ({ timeoutSeconds: 600, ...snapshot }),
    steps: {
      list: async () => [...steps.values()],
      save: async (_ctx, _run, _lease, step) => {
        steps.set(step.key, step);
        return true;
      },
      activeMs: async () => active,
      addActiveMs: async (_ctx, _run, ms) => {
        active += ms;
      },
    },
    secretValues: async (_ctx, names) => Object.fromEntries(names.map((n) => [n, `value-of-${n}`])),
    nodes: {
      executors: {
        prompt,
        browser_task: {
          async execute({ run }) {
            calls.push(
              `browser:${run.target.id.toString()}:v${run.target.version}:${JSON.stringify(run.input)}`,
            );
            return {
              output: { format: 'json', text: '{}', json: { title: `Page for ${String(run.input.q)}` } },
              renderedPrompt: null,
              provider: null,
              model: null,
              inputTokens: null,
              outputTokens: null,
              costMicroUsd: null,
            };
          },
        },
      },
      latestVersion: async () => 1,
      allowPrivate: async () => false,
      resolveHost: async (host) => (host === 'metadata.internal' ? ['169.254.169.254'] : ['93.184.216.34']),
      fetch: options.fetch ?? fakeFetch,
    },
    now,
    retryBaseMs: 1,
  });
  const run = (input: Record<string, unknown> = {}) =>
    ({
      _id: new Types.ObjectId(),
      workspaceId: new Types.ObjectId(),
      target: { type: 'workflow', id: new Types.ObjectId(), version: 1, name: 'wf' },
      input,
      timeoutSeconds: 600,
    }) as unknown as RunDoc;
  const exec = (r: RunDoc, signal = new AbortController().signal) =>
    executor.execute({ run: r, attempt: 1, signal, log: () => undefined, leaseToken: 'lease' });
  return { exec, run, steps, calls, requests };
}

const classify = node('classify', 'prompt', {
  targetId: new Types.ObjectId().toString(),
  input: { text: '{{ input.text }}' },
});

describe('workflow executor (P10-05/06/12)', () => {
  it('passes data between steps, branches on a condition and returns the end output', async () => {
    const h = harness({
      nodes: [
        node('start', 'start'),
        classify,
        node('check', 'condition', {
          left: '{{ steps.classify.output.urgency }}',
          operator: 'equals',
          right: 'high',
        }),
        node('page', 'notify', {
          channel: 'webhook',
          url: 'https://hooks.example.com/page',
          body: '{"text":"{{ steps.classify.output.echo }}"}',
        }),
        node('note', 'set_variable', { name: 'routed', value: 'quietly' }),
        node('done', 'end', { output: '{{ steps.classify.output }}' }),
      ],
      edges: [
        edge('start', 'classify'),
        edge('classify', 'check'),
        edge('check', 'page', 'true'),
        edge('check', 'note', 'false'),
        edge('page', 'done'),
        edge('note', 'done'),
      ],
    });
    const r = h.run({ text: 'help!' });
    const result = await h.exec(r);
    expect(result.output.json).toEqual({ urgency: 'high', echo: 'help!' });
    expect(result).toMatchObject({ inputTokens: 10, outputTokens: 5, costMicroUsd: 3 });
    expect(h.steps.get('note')?.status).toBe('skipped');
    expect(h.steps.get('check')).toMatchObject({ status: 'succeeded', exit: 'true' });
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0]?.headers['idempotency-key']).toBe(`${r._id.toString()}:page`);
    expect(h.requests[0]?.body).toBe('{"text":"help!"}');
  });

  it('switches, sets variables and transforms', async () => {
    const h = harness({
      nodes: [
        node('start', 'start'),
        node('route', 'switch', { value: '{{ input.kind }}', cases: ['a', 'b'] }),
        node('va', 'set_variable', { name: 'picked', value: 'A' }),
        node('vb', 'set_variable', { name: 'picked', value: 'B' }),
        node('other', 'set_variable', { name: 'picked', value: '?' }),
        node('shape', 'transform', {
          template: '{"picked":"{{ vars.picked }}","n":{{ input.n }}}',
          format: 'json',
        }),
        node('done', 'end', { output: '{{ steps.shape.output }}' }),
      ],
      edges: [
        edge('start', 'route'),
        edge('route', 'va', 'case:a'),
        edge('route', 'vb', 'case:b'),
        edge('route', 'other', 'default'),
        edge('va', 'shape'),
        edge('vb', 'shape'),
        edge('other', 'shape'),
        edge('shape', 'done'),
      ],
    });
    expect((await h.exec(h.run({ kind: 'b', n: 2 }))).output.json).toEqual({ picked: 'B', n: 2 });
  });

  it('runs parallel branches and joins them', async () => {
    const h = harness({
      nodes: [
        node('start', 'start'),
        node('fan', 'parallel'),
        node('a', 'transform', { template: 'A' }),
        node('b', 'transform', { template: 'B' }),
        node('join', 'join', { mode: 'all' }),
        node('done', 'end', { output: '{{ steps.join.output }}' }),
      ],
      edges: [
        edge('start', 'fan'),
        edge('fan', 'a', 'branch'),
        edge('fan', 'b', 'branch'),
        edge('a', 'join'),
        edge('b', 'join'),
        edge('join', 'done'),
      ],
    });
    expect((await h.exec(h.run())).output.json).toEqual({ a: 'A', b: 'B' });
  });

  it('loops over items with a bounded for-each and calls HTTP per item', async () => {
    const h = harness({
      nodes: [
        node('start', 'start'),
        node('each', 'for_each', { items: '{{ input.rows }}', max: 2 }),
        node('post', 'http', {
          method: 'POST',
          url: 'https://api.example.com/rows/{{ index }}',
          body: '{{ item }}',
        }),
        node('done', 'end', { output: '{{ steps.each.output }}' }),
      ],
      edges: [edge('start', 'each'), edge('each', 'post', 'body'), edge('each', 'done', 'done')],
    });
    const result = await h.exec(h.run({ rows: ['x', 'y', 'z'] }));
    expect(h.requests.map((r) => r.url)).toEqual([
      'https://api.example.com/rows/0',
      'https://api.example.com/rows/1',
    ]);
    expect(result.output.json).toEqual([
      { status: 200, body: { ok: true } },
      { status: 200, body: { ok: true } },
    ]);
    expect(h.steps.has('each#1/post')).toBe(true);
  });

  it('retries a node, then takes its error exit; continue-on-error keeps going', async () => {
    const h = harness({
      nodes: [
        node('start', 'start'),
        node('call', 'http', { method: 'GET', url: 'https://api.example.com/fail' }, { retries: 2 }),
        node('ok', 'transform', { template: 'fine' }),
        node('alert', 'transform', { template: 'handled: {{ steps.call.output.error }}' }),
        node(
          'soft',
          'http',
          { method: 'GET', url: 'https://api.example.com/fail' },
          { continueOnError: true },
        ),
        node('after', 'end', { output: '{{ steps.alert.output }}' }),
      ],
      edges: [
        edge('start', 'call'),
        edge('call', 'ok'),
        edge('call', 'alert', 'error'),
        edge('alert', 'soft'),
        edge('soft', 'after'),
      ],
    });
    const result = await h.exec(h.run());
    expect(h.requests.filter((r) => r.url.endsWith('/fail'))).toHaveLength(4);
    expect(h.steps.get('call')).toMatchObject({ status: 'failed', exit: 'error', attempt: 3 });
    expect(h.steps.get('ok')?.status).toBe('skipped');
    expect(h.steps.get('soft')).toMatchObject({ status: 'failed', exit: 'next' });
    expect(result.output.json).toBe('handled: HTTP 503 from api.example.com');
  });

  it('fails the run on an unhandled error and blocks unsafe URLs', async () => {
    const h = harness({
      nodes: [
        node('start', 'start'),
        node('steal', 'http', { method: 'GET', url: 'http://metadata.internal/latest' }),
      ],
      edges: [edge('start', 'steal')],
    });
    await expect(h.exec(h.run())).rejects.toMatchObject({ category: 'invalid_request', retryable: false });
    expect(h.requests).toHaveLength(0);
  });

  it('parks long delays and resumes from checkpoints without re-running finished steps', async () => {
    const clock = { t: Date.parse('2026-11-29T10:00:00Z') };
    const h = harness(
      {
        nodes: [
          node('start', 'start'),
          classify,
          node('wait', 'delay', { seconds: 3_600 }),
          node('again', 'prompt', classify.config),
          node('done', 'end'),
        ],
        edges: [
          edge('start', 'classify'),
          edge('classify', 'wait'),
          edge('wait', 'again'),
          edge('again', 'done'),
        ],
      },
      { clock },
    );
    const r = h.run({ text: 'hi' });
    const parked = await h.exec(r).catch((err: unknown) => err);
    expect(parked).toBeInstanceOf(RetryLaterError);
    expect((parked as RetryLaterError).delayMs).toBe(3_600_000);
    expect(h.steps.get('wait')).toMatchObject({
      status: 'waiting',
      resumeAt: new Date('2026-11-29T11:00:00Z'),
    });
    clock.t += 1_000;
    await expect(h.exec(r)).rejects.toBeInstanceOf(RetryLaterError);
    clock.t = Date.parse('2026-11-29T11:00:00Z');
    await h.exec(r);
    expect(h.calls).toHaveLength(2);
    expect(h.steps.get('again')?.status).toBe('succeeded');
  });

  it('re-runs the step that was in progress when a worker died, and only that one', async () => {
    const h = harness({
      nodes: [
        node('start', 'start'),
        classify,
        node('second', 'prompt', classify.config),
        node('done', 'end'),
      ],
      edges: [edge('start', 'classify'), edge('classify', 'second'), edge('second', 'done')],
    });
    const r = h.run({ text: 'x' });
    const at = new Date();
    const base = { input: null, error: null, usage: null, resumeAt: null, startedAt: at, attempt: 1 };
    h.steps.set('start', {
      ...base,
      key: 'start',
      nodeId: 'start',
      type: 'start',
      label: 'start',
      status: 'succeeded',
      exit: 'next',
      output: {},
      finishedAt: at,
    });
    h.steps.set('classify', {
      ...base,
      key: 'classify',
      nodeId: 'classify',
      type: 'prompt',
      label: 'classify',
      status: 'succeeded',
      exit: 'next',
      output: { urgency: 'low' },
      finishedAt: at,
    });
    h.steps.set('second', {
      ...base,
      key: 'second',
      nodeId: 'second',
      type: 'prompt',
      label: 'second',
      status: 'running',
      exit: null,
      finishedAt: null,
    });
    await h.exec(r);
    expect(h.calls).toHaveLength(1);
    expect(h.steps.get('second')).toMatchObject({ status: 'succeeded', attempt: 2 });
  });

  it('stops in-flight steps on cancellation and on the workflow time limit', async () => {
    const graph = {
      nodes: [
        node('start', 'start'),
        node('slow', 'prompt', { targetId: classify.config.targetId, input: { hang: 'yes' } }),
      ],
      edges: [edge('start', 'slow')],
    };
    const h = harness(graph);
    const controller = new AbortController();
    const pending = h.exec(h.run(), controller.signal);
    setTimeout(() => controller.abort(new Error('cancelled')), 20);
    await expect(pending).rejects.toThrow('cancelled');
    const limited = harness({ ...graph, timeoutSeconds: 1 });
    await expect(limited.exec(limited.run())).rejects.toMatchObject({ category: 'timeout' });
  });

  it('runs browser task nodes through the browser executor with the mapped input', async () => {
    const taskId = new Types.ObjectId().toString();
    const h = harness({
      nodes: [
        node('start', 'start'),
        node('read', 'browser_task', { targetId: taskId, version: 4, input: { q: '{{ input.query }}' } }),
        node('done', 'end', { output: '{{ steps.read.output.title }}' }),
      ],
      edges: [edge('start', 'read'), edge('read', 'done')],
    });
    const result = await h.exec(h.run({ query: 'lamps' }));
    expect(h.calls).toEqual([`browser:${taskId}:v4:{"q":"lamps"}`]);
    expect(result.output.json).toBe('Page for lamps');
  });

  it('stops a node at its own time limit and takes its error exit', async () => {
    const h = harness({
      nodes: [
        node('start', 'start'),
        node(
          'slow',
          'prompt',
          { targetId: classify.config.targetId, input: { hang: 'yes' } },
          { timeoutSeconds: 1 },
        ),
        node('fallback', 'transform', { template: 'gave up: {{ steps.slow.output.error }}' }),
      ],
      edges: [edge('start', 'slow'), edge('slow', 'fallback', 'error')],
    });
    const result = await h.exec(h.run());
    expect(h.steps.get('slow')).toMatchObject({ status: 'failed', exit: 'error' });
    expect(String(result.output.json)).toMatch(/^gave up: "slow" took longer than 1 s/);
  });

  it('masks secret values in stored step inputs', async () => {
    const h = harness({
      nodes: [
        node('start', 'start'),
        node('call', 'http', {
          method: 'GET',
          url: 'https://api.example.com/x',
          headers: [{ name: 'Authorization', value: 'Bearer {{ secrets.API_TOKEN }}' }],
        }),
      ],
      edges: [edge('start', 'call')],
    });
    await h.exec(h.run());
    expect(h.requests[0]?.headers.Authorization).toBe('Bearer value-of-API_TOKEN');
    expect(JSON.stringify(h.steps.get('call')?.input)).toContain('Bearer ●●●');
  });
});
