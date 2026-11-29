// The workflow executor (P10-05…P10-07). Walks the graph frame by frame, starting every ready node
// (parallel branches run concurrently) and persisting each step's result before anything that
// depends on it starts, so a resumed run continues from its checkpoints:
//  - finished steps are never re-run; a step that was running when a worker died runs again;
//  - long delays park the run (the job goes back to the queue until `resumeAt`) instead of holding
//    a worker slot;
//  - per-node retries, timeouts, continue-on-error and `error` exits; a workflow-wide time limit
//    counts only the time spent running, not parked.
import {
  type Frame,
  type StepState,
  type WorkflowGraph,
  type WorkflowNode,
  frameOf,
  frameScope,
  iterationOutput,
  planFrame,
} from '@triggerx/core';
import {
  type ExecutionContext,
  ExecutionError,
  type ExecutionResult,
  type Executor,
  RetryLaterError,
} from '../engine/executor';
import {
  type NodeContext,
  type NodeDependencies,
  type NodeResult,
  type Usage,
  createNodeHandlers,
} from './nodes';

export interface StoredStep extends StepState {
  key: string;
  nodeId: string;
  type: string;
  label: string;
  attempt: number;
  startedAt: Date | null;
  finishedAt: Date | null;
  resumeAt: Date | null;
  input: unknown;
  error: string | null;
  usage: Usage | null;
}

export interface WorkflowSnapshot {
  nodes: WorkflowNode[];
  edges: WorkflowGraph['edges'];
  timeoutSeconds: number;
}

export interface WorkflowExecutorDependencies {
  getVersion: (
    ctx: { workspaceId: string },
    workflowId: string,
    version: number,
  ) => Promise<WorkflowSnapshot | null>;
  steps: {
    list: (ctx: { workspaceId: string }, runId: string) => Promise<StoredStep[]>;
    /** Upsert by key; refused (false) when `leaseToken` no longer holds the run. */
    save: (
      ctx: { workspaceId: string },
      runId: string,
      leaseToken: string,
      step: StoredStep,
    ) => Promise<boolean>;
    /** Running time used by earlier segments (parked time excluded). */
    activeMs: (ctx: { workspaceId: string }, runId: string) => Promise<number>;
    addActiveMs: (ctx: { workspaceId: string }, runId: string, ms: number) => Promise<void>;
  };
  secretValues: (ctx: { workspaceId: string }, names: string[]) => Promise<Record<string, string>>;
  nodes: NodeDependencies;
  now?: () => Date;
  /** Delays up to this long are waited out in place; longer ones park the run. */
  inlineDelayMs?: number;
  /** Base backoff between node retries (doubled each retry, capped at 30 s). */
  retryBaseMs?: number;
}

/** Parks the run until `at`. */
class Park extends Error {
  constructor(readonly at: Date) {
    super('park');
  }
}

/** The worker lost the run: stop without writing anything else. */
class Fenced extends Error {}

const SECRET_REF = /secrets\.([A-Z][A-Z0-9_]{1,63})/g;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason as Error);
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason as Error);
      },
      { once: true },
    );
  });
}

export function createWorkflowExecutor(deps: WorkflowExecutorDependencies): Executor {
  const now = deps.now ?? (() => new Date());
  const inlineDelayMs = deps.inlineDelayMs ?? 5_000;
  const retryBaseMs = deps.retryBaseMs ?? 1_000;
  const handlers = createNodeHandlers(deps.nodes);

  return {
    async execute({ run, signal, log, leaseToken }: ExecutionContext): Promise<ExecutionResult> {
      const ctx = { workspaceId: run.workspaceId.toString() };
      const runId = run._id.toString();
      const found = await deps.getVersion(ctx, run.target.id.toString(), run.target.version ?? 0);
      if (!found)
        throw new ExecutionError(
          'validation',
          `Version ${run.target.version} of the workflow no longer exists`,
          false,
        );
      const snapshot: WorkflowSnapshot = found;
      const graph: WorkflowGraph = { nodes: snapshot.nodes, edges: snapshot.edges };
      const byKey = new Map<string, StoredStep>();
      for (const step of await deps.steps.list(ctx, runId)) byKey.set(step.key, step);
      // Planning view: finished, skipped and parked steps. Steps left running (a lost worker) or
      // failed without a handled exit (an earlier attempt) run again.
      const plan = new Map<string, StepState>();
      for (const [key, step] of byKey) {
        if (step.status === 'running' || (step.status === 'failed' && step.exit === null)) continue;
        plan.set(key, step);
      }

      const names = [
        ...new Set(Array.from(JSON.stringify(snapshot.nodes).matchAll(SECRET_REF), (m) => m[1] as string)),
      ];
      const secrets = names.length ? await deps.secretValues(ctx, names) : {};
      const secretList = Object.values(secrets).filter((v) => v.length >= 4);
      const mask = (value: unknown): unknown => {
        if (!secretList.length || value === undefined) return value;
        let json = JSON.stringify(value);
        for (const secret of secretList) json = json.split(JSON.stringify(secret).slice(1, -1)).join('●●●');
        return JSON.parse(json) as unknown;
      };

      const segmentStart = now().getTime();
      const remainingMs = snapshot.timeoutSeconds * 1000 - (await deps.steps.activeMs(ctx, runId));
      if (remainingMs <= 0)
        throw new ExecutionError(
          'timeout',
          `The workflow ran longer than ${snapshot.timeoutSeconds} s`,
          false,
        );
      const deadline = segmentStart + remainingMs;
      const workflowTimeout = AbortSignal.timeout(remainingMs);
      const workflowSignal = AbortSignal.any([signal, workflowTimeout]);
      const timeLeft = () => Math.max(1, deadline - now().getTime());

      async function save(step: StoredStep) {
        byKey.set(step.key, step);
        if (step.status !== 'running') plan.set(step.key, step);
        const stored = {
          ...step,
          input: mask(step.input),
          output: mask(step.output),
          error: step.error === null ? null : String(mask(step.error)),
        };
        if (!(await deps.steps.save(ctx, runId, leaseToken, stored))) throw new Fenced();
      }

      /** Variables: the latest value of each `set variable` step that finished. */
      function vars(): Record<string, unknown> {
        const out: Record<string, unknown> = {};
        const sets = [...byKey.values()]
          .filter((s) => s.type === 'set_variable' && s.status === 'succeeded')
          .sort((a, b) => (a.finishedAt?.getTime() ?? 0) - (b.finishedAt?.getTime() ?? 0));
        const nodes = new Map(snapshot.nodes.map((n) => [n.id, n]));
        for (const s of sets) out[String(nodes.get(s.nodeId)?.config.name ?? s.nodeId)] = s.output;
        return out;
      }

      function scopeFor(frame: Frame, outer: Record<string, unknown>): Record<string, unknown> {
        return {
          ...outer,
          input: run.input,
          secrets,
          vars: vars(),
          steps: frameScope(frame, plan, (outer.steps as Record<string, unknown> | undefined) ?? {}),
        };
      }

      async function runNode(
        frame: Frame,
        key: string,
        node: WorkflowNode,
        outer: Record<string, unknown>,
        frameSignal: AbortSignal,
      ) {
        const previous = byKey.get(key);
        const base = {
          key,
          nodeId: node.id,
          type: node.type,
          label: node.label || node.id,
          resumeAt: null,
          input: null,
          error: null,
          usage: null,
        };

        if (node.type === 'delay') {
          const resumeAt =
            previous?.status === 'waiting' && previous.resumeAt
              ? previous.resumeAt
              : new Date(now().getTime() + Math.max(1, Number(node.config.seconds ?? 1)) * 1000);
          const startedAt = previous?.startedAt ?? now();
          const waitMs = resumeAt.getTime() - now().getTime();
          if (waitMs > inlineDelayMs) {
            if (previous?.status !== 'waiting') {
              await save({
                ...base,
                status: 'waiting',
                exit: null,
                attempt: 1,
                startedAt,
                finishedAt: null,
                resumeAt,
              });
              log('info', `"${base.label}" waits until ${resumeAt.toISOString()}`);
            }
            throw new Park(resumeAt);
          }
          if (waitMs > 0) await sleep(waitMs, frameSignal);
          await save({
            ...base,
            status: 'succeeded',
            exit: 'next',
            output: null,
            attempt: 1,
            startedAt,
            finishedAt: now(),
          });
          return;
        }

        const attemptBase = previous?.attempt ?? 0;
        const startedAt = now();
        await save({
          ...base,
          status: 'running',
          exit: null,
          attempt: attemptBase + 1,
          startedAt,
          finishedAt: null,
        });
        let tries = 0;
        for (;;) {
          tries += 1;
          const scope = scopeFor(frame, outer);
          if (node.type === 'join') {
            scope.joined = Object.fromEntries(
              graph.edges
                .filter((e) => e.target === node.id)
                .map((e) => [e.source, plan.get(frame.prefix + e.source)?.output ?? null]),
            );
          }
          const nodeSignal = node.timeoutSeconds
            ? AbortSignal.any([frameSignal, AbortSignal.timeout(node.timeoutSeconds * 1000)])
            : frameSignal;
          const nodeContext: NodeContext = {
            run,
            node,
            key,
            scope,
            signal: nodeSignal,
            log,
            leaseToken,
            budgetMs: Math.min(timeLeft(), node.timeoutSeconds ? node.timeoutSeconds * 1000 : Infinity),
            mask,
          };
          try {
            let result: NodeResult;
            if (node.type === 'for_each')
              result = await runLoop(frame, key, node, nodeContext, outer, frameSignal);
            else result = await handlers[node.type](nodeContext);
            if (nodeSignal.aborted && !frameSignal.aborted)
              throw new ExecutionError(
                'timeout',
                `"${base.label}" took longer than ${node.timeoutSeconds} s`,
                true,
              );
            await save({
              ...base,
              status: 'succeeded',
              exit: result.exit,
              output: result.output,
              input: result.input ?? null,
              usage: result.usage ?? null,
              attempt: attemptBase + tries,
              startedAt,
              finishedAt: now(),
            });
            return;
          } catch (err) {
            if (err instanceof Park || err instanceof Fenced || frameSignal.aborted) throw err;
            const failure =
              err instanceof ExecutionError
                ? err
                : nodeSignal.aborted
                  ? new ExecutionError(
                      'timeout',
                      `"${base.label}" took longer than ${node.timeoutSeconds} s`,
                      true,
                    )
                  : new ExecutionError('unknown', err instanceof Error ? err.message : String(err), true);
            if (failure.retryable && tries <= node.retries && node.type !== 'for_each') {
              log('warn', `"${base.label}" failed (${failure.message}); retrying`, { attempt: tries });
              await sleep(Math.min(30_000, retryBaseMs * 2 ** (tries - 1)), frameSignal);
              continue;
            }
            const hasErrorExit = graph.edges.some((e) => e.source === node.id && e.handle === 'error');
            const exit = hasErrorExit ? 'error' : node.continueOnError ? 'next' : null;
            await save({
              ...base,
              status: 'failed',
              exit,
              output: exit ? { error: failure.message } : null,
              error: failure.message,
              attempt: attemptBase + tries,
              startedAt,
              finishedAt: now(),
            });
            log(
              exit ? 'warn' : 'error',
              `"${base.label}" failed: ${failure.message}`,
              exit ? { handled: exit } : undefined,
            );
            if (!exit) throw failure;
            return;
          }
        }
      }

      async function runLoop(
        frame: Frame,
        key: string,
        node: WorkflowNode,
        c: NodeContext,
        outer: Record<string, unknown>,
        frameSignal: AbortSignal,
      ): Promise<NodeResult> {
        const { output: items } = await handlers.for_each(c);
        const list = items as unknown[];
        const results: unknown[] = [];
        for (let index = 0; index < list.length; index += 1) {
          const body = frameOf(graph, node.id, `${key}#${index}/`);
          const bodyOuter = {
            ...outer,
            item: list[index],
            index,
            steps: frameScope(frame, plan, (outer.steps as Record<string, unknown>) ?? {}),
          };
          await runFrame(body, bodyOuter, frameSignal);
          results.push(iterationOutput(graph, body, plan));
        }
        return { output: results, exit: 'done' };
      }

      async function runFrame(
        frame: Frame,
        outer: Record<string, unknown>,
        parentSignal: AbortSignal,
      ): Promise<void> {
        const controller = new AbortController();
        const frameSignal = AbortSignal.any([parentSignal, controller.signal]);
        const running = new Map<string, Promise<void>>();
        let failure: unknown = null;
        let parkAt = null as Date | null;
        for (;;) {
          if (failure === null) {
            const next = planFrame(graph, frame, plan);
            for (const key of next.skip) {
              const node = graph.nodes.find((n) => frame.prefix + n.id === key);
              await save({
                key,
                nodeId: node?.id ?? key,
                type: node?.type ?? 'unknown',
                label: node?.label || node?.id || key,
                status: 'skipped',
                exit: null,
                attempt: 0,
                startedAt: null,
                finishedAt: now(),
                resumeAt: null,
                input: null,
                error: null,
                usage: null,
              });
            }
            for (const { key, node } of next.ready) {
              if (running.has(key)) continue;
              const task = runNode(frame, key, node, outer, frameSignal)
                .catch((err: unknown) => {
                  if (err instanceof Park) {
                    parkAt = parkAt && parkAt < err.at ? parkAt : err.at;
                    return;
                  }
                  if (failure === null) {
                    failure = err;
                    controller.abort(err);
                  }
                })
                .finally(() => running.delete(key));
              running.set(key, task);
            }
            // Parked steps from an earlier segment stay parked until their time.
            for (const key of next.inFlight) {
              const step = byKey.get(key);
              if (step?.status === 'waiting' && step.resumeAt && !running.has(key)) {
                const node = graph.nodes.find((n) => n.id === step.nodeId);
                if (!node) continue;
                if (step.resumeAt.getTime() - now().getTime() <= inlineDelayMs) {
                  running.set(
                    key,
                    runNode(frame, key, node, outer, frameSignal)
                      .catch((err: unknown) => {
                        if (failure === null) {
                          failure = err;
                          controller.abort(err);
                        }
                      })
                      .finally(() => running.delete(key)),
                  );
                } else parkAt = parkAt && parkAt < step.resumeAt ? parkAt : step.resumeAt;
              }
            }
          }
          if (running.size === 0) break;
          await Promise.race(running.values());
        }
        if (failure !== null) throw failure;
        if (parkAt) throw new Park(parkAt);
      }

      try {
        await runFrame(frameOf(graph, null, ''), {}, workflowSignal);
      } catch (err) {
        if (err instanceof Park) {
          await deps.steps.addActiveMs(ctx, runId, now().getTime() - segmentStart);
          throw new RetryLaterError(
            Math.max(0, err.at.getTime() - now().getTime()),
            `Waiting until ${err.at.toISOString()}`,
          );
        }
        if (err instanceof Fenced)
          throw new ExecutionError('worker_lost', 'Another worker took over this run', false);
        if (workflowTimeout.aborted && !signal.aborted) {
          throw new ExecutionError(
            'timeout',
            `The workflow ran longer than ${snapshot.timeoutSeconds} s`,
            false,
          );
        }
        if (signal.aborted) throw signal.reason ?? err;
        throw err;
      }

      // Output: the end node that ran (the last one, when branches reach several), else the last steps.
      const ends = [...byKey.values()]
        .filter((s) => s.type === 'end' && s.status === 'succeeded' && !s.key.includes('/'))
        .sort((a, b) => (a.finishedAt?.getTime() ?? 0) - (b.finishedAt?.getTime() ?? 0));
      const output = ends.length
        ? ends[ends.length - 1]?.output
        : iterationOutput(graph, frameOf(graph, null, ''), plan);
      const usage = [...byKey.values()].reduce(
        (sum, s) => ({
          inputTokens: sum.inputTokens + (s.usage?.inputTokens ?? 0),
          outputTokens: sum.outputTokens + (s.usage?.outputTokens ?? 0),
          costMicroUsd: sum.costMicroUsd + (s.usage?.costMicroUsd ?? 0),
        }),
        { inputTokens: 0, outputTokens: 0, costMicroUsd: 0 },
      );
      await deps.steps.addActiveMs(ctx, runId, now().getTime() - segmentStart);
      const json = output === undefined ? null : output;
      return {
        output: { format: 'json', text: JSON.stringify(json, null, 2), json },
        renderedPrompt: null,
        provider: null,
        model: null,
        inputTokens: usage.inputTokens || null,
        outputTokens: usage.outputTokens || null,
        costMicroUsd: usage.costMicroUsd || null,
      };
    },
  };
}
