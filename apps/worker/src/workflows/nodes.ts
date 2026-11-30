// Workflow node handlers (P10-02). Each takes the node's settings and the workflow scope and returns
// the node's output and the exit it takes. Prompt and browser nodes reuse the run executors; HTTP and
// webhook notifications go through the SSRF guard with a stable Idempotency-Key (P10-05, P10-11).
import {
  type ResolveHost,
  UnsafeUrlError,
  assertSafeUrl,
  createGuardedFetch,
  unsafeUrlCause,
  evaluateCondition,
  evaluateItems,
  evaluateSwitch,
  resolveTemplateValue,
} from '@triggerx/core';
import type { RunDoc } from '@triggerx/db';
import type { WorkflowNode } from '@triggerx/core';
import { Types } from 'mongoose';
import { type ExecutionContext, ExecutionError, type ExecutionLog, type Executor } from '../engine/executor';

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: number;
}

export interface NodeResult {
  output: unknown;
  exit: string;
  /** The resolved settings the node ran with (secret values masked), for the run view. */
  input?: unknown;
  usage?: Usage;
}

export interface NodeContext {
  run: RunDoc;
  node: WorkflowNode;
  key: string;
  scope: Record<string, unknown>;
  signal: AbortSignal;
  log: ExecutionLog;
  leaseToken: string;
  /** Time left for this node, in milliseconds. */
  budgetMs: number;
  /** Replace secret values with ●●● before anything is stored. */
  mask: (value: unknown) => unknown;
}

export interface Mailer {
  send(
    ctx: { workspaceId: string },
    message: { to: string[]; subject: string; text: string },
    signal: AbortSignal,
  ): Promise<void>;
}

export interface NodeDependencies {
  executors: { prompt?: Executor; browser_task?: Executor };
  /** Version to run when a node does not pin one. */
  latestVersion: (
    ctx: { workspaceId: string },
    type: 'prompt' | 'browser_task',
    id: string,
  ) => Promise<number | null>;
  resolveHost?: ResolveHost;
  /** Whether `host` may be a private address (admin allowlist, Settings → Network). */
  allowPrivate: (ctx: { workspaceId: string }, host: string) => Promise<boolean>;
  fetch?: typeof fetch;
  mailer?: Mailer;
}

const RESERVED_HEADERS = new Set(['content-length', 'host', 'idempotency-key', 'user-agent']);
const MAX_RESPONSE_BYTES = 1_000_000;
const invalid = (message: string) => new ExecutionError('validation', message, false);

function value(template: unknown, scope: Record<string, unknown>, field: string): unknown {
  const result = resolveTemplateValue(String(template ?? ''), scope);
  if (!result.ok) throw invalid(`${field}: ${result.error}`);
  return result.value;
}

function text(template: unknown, scope: Record<string, unknown>, field: string): string {
  const v = value(template, scope, field);
  return typeof v === 'string' ? v : v === undefined || v === null ? '' : JSON.stringify(v);
}

/** `{ name: template }` settings → resolved values. */
function mapping(config: unknown, scope: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!config || typeof config !== 'object') return out;
  for (const [name, template] of Object.entries(config as Record<string, unknown>))
    out[name] = value(template, scope, name);
  return out;
}

function headerList(config: unknown, scope: Record<string, unknown>): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!Array.isArray(config)) return headers;
  for (const entry of config as Array<{ name?: unknown; value?: unknown }>) {
    const name = String(entry.name ?? '').trim();
    if (!name || RESERVED_HEADERS.has(name.toLowerCase())) continue;
    headers[name] = text(entry.value, scope, `header ${name}`);
  }
  return headers;
}

async function readBody(response: Response): Promise<unknown> {
  const raw = await response.text();
  const body = raw.length > MAX_RESPONSE_BYTES ? raw.slice(0, MAX_RESPONSE_BYTES) : raw;
  if ((response.headers.get('content-type') ?? '').includes('json')) {
    try {
      return JSON.parse(body) as unknown;
    } catch {
      return body;
    }
  }
  return body;
}

export function createNodeHandlers(deps: NodeDependencies) {
  async function guardedRequest(
    c: NodeContext,
    request: {
      method: string;
      url: string;
      headers: Record<string, string>;
      body: string | null;
      timeoutMs: number;
    },
  ) {
    const ctx = { workspaceId: c.run.workspaceId.toString() };
    const allowed = await deps.allowPrivate(ctx, new URL(request.url).hostname);
    try {
      await assertSafeUrl(request.url, {
        allowPrivate: allowed,
        resolve: deps.resolveHost,
      });
    } catch (err) {
      if (err instanceof UnsafeUrlError)
        throw new ExecutionError('invalid_request', `The URL is not allowed: ${err.message}`, false);
      throw err;
    }
    // Re-checked at connect time, so the name cannot point somewhere else by then (DNS rebinding).
    const doFetch =
      deps.fetch ?? createGuardedFetch({ allowPrivate: () => allowed, resolve: deps.resolveHost });
    let response: Response;
    try {
      response = await doFetch(request.url, {
        method: request.method,
        redirect: 'manual',
        signal: AbortSignal.any([c.signal, AbortSignal.timeout(Math.min(request.timeoutMs, c.budgetMs))]),
        headers: {
          ...(request.body !== null ? { 'content-type': 'application/json' } : {}),
          ...request.headers,
          'idempotency-key': `${c.run._id.toString()}:${c.key}`,
          'user-agent': 'TriggerX-Workflow/1.0',
        },
        body: request.body,
      });
    } catch (err) {
      if (c.signal.aborted) throw c.signal.reason ?? err;
      const unsafe = unsafeUrlCause(err);
      if (unsafe)
        throw new ExecutionError('invalid_request', `The URL is not allowed: ${unsafe.message}`, false);
      const timedOut = err instanceof Error && err.name === 'TimeoutError';
      throw new ExecutionError(
        timedOut ? 'timeout' : 'network',
        timedOut
          ? 'The request timed out'
          : `Request failed: ${err instanceof Error ? err.message : String(err)}`,
        true,
      );
    }
    const body = await readBody(response);
    if (response.status < 200 || response.status >= 300) {
      const retryable = response.status >= 500 || response.status === 429 || response.status === 408;
      throw new ExecutionError(
        retryable ? 'network' : 'invalid_request',
        `HTTP ${response.status} from ${new URL(request.url).host}`,
        retryable,
      );
    }
    return { status: response.status, body };
  }

  /** Run a prompt or browser task as a child of the workflow run, through its own executor. */
  async function child(c: NodeContext, type: 'prompt' | 'browser_task'): Promise<NodeResult> {
    const executor = deps.executors[type];
    if (!executor) throw invalid(`This worker cannot run ${type === 'prompt' ? 'prompts' : 'browser tasks'}`);
    const ctx = { workspaceId: c.run.workspaceId.toString() };
    const id = String(c.node.config.targetId ?? '');
    if (!Types.ObjectId.isValid(id)) throw invalid('Choose what this step runs');
    const pinned = Number(c.node.config.version);
    const version = Number.isInteger(pinned) && pinned > 0 ? pinned : await deps.latestVersion(ctx, type, id);
    if (!version) throw invalid(`The ${type === 'prompt' ? 'prompt' : 'browser task'} no longer exists`);
    const input = mapping(c.node.config.input, c.scope);
    const childRun: RunDoc = {
      ...c.run,
      target: { type, id: new Types.ObjectId(id), version, name: c.node.label },
      input,
      timeoutSeconds: Math.max(1, Math.ceil(c.budgetMs / 1000)),
    };
    const context: ExecutionContext = {
      run: childRun,
      attempt: 1,
      signal: c.signal,
      log: c.log,
      leaseToken: `${c.leaseToken}:${c.key}`,
    };
    const result = await executor.execute(context);
    const output = result.output.json !== undefined ? result.output.json : result.output.text;
    return {
      output,
      exit: 'next',
      input: c.mask({ version, input }),
      usage: {
        inputTokens: result.inputTokens ?? 0,
        outputTokens: result.outputTokens ?? 0,
        costMicroUsd: result.costMicroUsd ?? 0,
      },
    };
  }

  const handlers: Record<WorkflowNode['type'], (c: NodeContext) => Promise<NodeResult>> = {
    start: async (c) => ({ output: c.scope.input ?? {}, exit: 'next' }),
    prompt: (c) => child(c, 'prompt'),
    browser_task: (c) => child(c, 'browser_task'),
    http: async (c) => {
      const method = String(c.node.config.method ?? 'GET').toUpperCase();
      if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method))
        throw invalid(`Unsupported method ${method}`);
      const url = text(c.node.config.url, c.scope, 'url');
      const headers = headerList(c.node.config.headers, c.scope);
      const body =
        method === 'GET' || method === 'DELETE' || !c.node.config.body
          ? null
          : text(c.node.config.body, c.scope, 'body');
      const timeoutMs = Math.min(120, Math.max(1, Number(c.node.config.timeoutSeconds ?? 30))) * 1000;
      const result = await guardedRequest(c, { method, url, headers, body, timeoutMs });
      return { output: result, exit: 'next', input: c.mask({ method, url, headers, body }) };
    },
    transform: async (c) => {
      let output = value(c.node.config.template, c.scope, 'template');
      if (c.node.config.format === 'json' && typeof output === 'string') {
        try {
          output = JSON.parse(output) as unknown;
        } catch {
          throw invalid('The template did not produce valid JSON');
        }
      }
      return { output, exit: 'next' };
    },
    condition: async (c) => {
      const result = evaluateCondition(c.node.config, c.scope);
      if (!result.ok) throw invalid(result.error);
      return { output: result.value, exit: result.value ? 'true' : 'false' };
    },
    switch: async (c) => {
      const cases = Array.isArray(c.node.config.cases) ? (c.node.config.cases as unknown[]).map(String) : [];
      const result = evaluateSwitch(c.node.config, cases, c.scope);
      if (!result.ok) throw invalid(result.error);
      return { output: result.value.replace(/^case:/, ''), exit: result.value };
    },
    // Loops, delays and joins are driven by the workflow executor itself.
    for_each: async (c) => {
      const items = evaluateItems(c.node.config, c.scope);
      if (!items.ok) throw invalid(items.error);
      return { output: items.value, exit: 'done' };
    },
    parallel: async () => ({ output: null, exit: 'branch' }),
    join: async (c) => ({ output: c.scope.joined ?? null, exit: 'next' }),
    delay: async () => ({ output: null, exit: 'next' }),
    set_variable: async (c) => {
      const name = String(c.node.config.name ?? '');
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name))
        throw invalid('Variable names use letters, digits and _');
      return { output: value(c.node.config.value, c.scope, 'value'), exit: 'next' };
    },
    notify: async (c) => {
      if (c.node.config.channel === 'email') {
        if (!deps.mailer) throw invalid('Email is not configured (Settings → Email)');
        const to = text(c.node.config.to, c.scope, 'to')
          .split(/[,;\s]+/)
          .filter(Boolean);
        if (!to.length || to.some((a) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a)))
          throw invalid('Enter valid recipient addresses');
        const subject = text(c.node.config.subject, c.scope, 'subject').slice(0, 200);
        const body = text(c.node.config.body, c.scope, 'body');
        await deps.mailer.send(
          { workspaceId: c.run.workspaceId.toString() },
          { to, subject, text: body },
          c.signal,
        );
        return {
          output: { sent: to.length },
          exit: 'next',
          input: c.mask({ channel: 'email', to, subject }),
        };
      }
      const url = text(c.node.config.url, c.scope, 'url');
      const body = c.node.config.body
        ? text(c.node.config.body, c.scope, 'body')
        : JSON.stringify({ runId: c.run._id.toString(), node: c.node.id });
      const headers = headerList(c.node.config.headers, c.scope);
      const result = await guardedRequest(c, { method: 'POST', url, headers, body, timeoutMs: 15_000 });
      return { output: { status: result.status }, exit: 'next', input: c.mask({ channel: 'webhook', url }) };
    },
    end: async (c) => ({
      output: c.node.config.output ? value(c.node.config.output, c.scope, 'output') : null,
      exit: 'next',
    }),
  };
  return handlers;
}
