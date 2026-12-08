// A small client for the OpenCode server API (ADR-039), written against OpenCode 2.4.2's own OpenAPI
// document (`GET /openapi.json` on the server). Only the operations agent tasks need: server info,
// sessions, prompts, messages, permission requests and interrupt. Every response is checked with zod;
// the password is only ever placed in the Authorization header (never logged or put in errors).
import { z } from 'zod';

export class OpenCodeError extends Error {
  constructor(
    message: string,
    /** HTTP status, or null when the server could not be reached. */
    readonly status: number | null,
  ) {
    super(message);
    this.name = 'OpenCodeError';
  }
}

export interface OpenCodeClientOptions {
  baseUrl: string;
  password: string;
  /** Per-request limit; a run's own timeout and cancellation come through `signal`. */
  requestTimeoutMs?: number;
  fetch?: typeof fetch;
}

const structuredError = z.object({ type: z.string(), message: z.string() }).loose();

const toolState = z
  .object({
    status: z.enum(['streaming', 'running', 'completed', 'error']),
    input: z.unknown().optional(),
    content: z.array(z.object({ type: z.string(), text: z.string().optional() }).loose()).optional(),
    error: structuredError.optional(),
  })
  .loose();

const assistantContent = z.union([
  z.object({ type: z.literal('text'), text: z.string() }).loose(),
  z.object({ type: z.literal('reasoning'), text: z.string() }).loose(),
  z
    .object({
      type: z.literal('tool'),
      id: z.string(),
      name: z.string(),
      state: toolState,
    })
    .loose(),
  // Content kinds added by later OpenCode versions are kept but not interpreted.
  z.object({ type: z.string() }).loose(),
]);

const tokens = z.object({ input: z.number(), output: z.number() }).loose();

export const openCodeMessageSchema = z.union([
  z
    .object({
      type: z.literal('assistant'),
      id: z.string(),
      time: z.object({ created: z.number(), completed: z.number().optional() }).loose(),
      model: z.object({ id: z.string(), providerID: z.string() }).loose().optional(),
      content: z.array(assistantContent),
      finish: z.string().optional(),
      error: structuredError.optional(),
      cost: z.number().optional(),
      tokens: tokens.optional(),
    })
    .loose(),
  // The session went idle after a turn: `outcome` and, when it failed, why (seen on 2.4.2, e.g.
  // `provider.no-route` when no model is usable). Not in the OpenAPI document's message types.
  z
    .object({
      type: z.literal('idle'),
      id: z.string(),
      time: z.object({ created: z.number() }).loose(),
      outcome: z.string().optional(),
      error: structuredError.optional(),
    })
    .loose(),
  z.object({ type: z.string(), id: z.string(), time: z.object({ created: z.number() }).loose() }).loose(),
]);
export type OpenCodeMessage = z.infer<typeof openCodeMessageSchema>;
export type AssistantMessage = Extract<OpenCodeMessage, { content: unknown }>;
export type IdleMessage = Extract<OpenCodeMessage, { type: 'idle' }>;

export function isIdle(message: OpenCodeMessage): message is IdleMessage {
  return message.type === 'idle' && 'outcome' in message;
}

const sessionInfo = z
  .object({
    id: z.string(),
    outcome: z.enum(['succeeded', 'failed', 'interrupted']).optional(),
    cost: z.number().optional(),
    tokens: tokens.optional(),
  })
  .loose();
export type OpenCodeSession = z.infer<typeof sessionInfo>;

const permissionRequest = z
  .object({ id: z.string(), action: z.string(), resources: z.array(z.string()).default([]) })
  .loose();
export type OpenCodePermissionRequest = z.infer<typeof permissionRequest>;

export interface PermissionRule {
  action: string;
  resource: string;
  effect: 'allow' | 'deny' | 'ask';
}

/** A model in OpenCode's catalog, e.g. `{ providerID: 'google', id: 'gemini-3.5-flash-lite' }`. */
export interface ModelRef {
  providerID: string;
  id: string;
}

/** `google/gemini-3.5-flash-lite` → its model reference (the model ID may itself contain "/"). */
export function parseModelRef(value: string): ModelRef {
  const separator = value.indexOf('/');
  return { providerID: value.slice(0, separator), id: value.slice(separator + 1) };
}

const data = <T extends z.ZodType>(schema: T) => z.object({ data: schema });

export function createOpenCodeClient(options: OpenCodeClientOptions) {
  const doFetch = options.fetch ?? fetch;
  const authorization = `Basic ${Buffer.from(`opencode:${options.password}`).toString('base64')}`;
  const requestTimeoutMs = options.requestTimeoutMs ?? 15_000;

  async function request<T extends z.ZodType>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    schema: T,
    { body, signal }: { body?: unknown; signal?: AbortSignal } = {},
  ): Promise<z.infer<T>> {
    const timeout = AbortSignal.timeout(requestTimeoutMs);
    let response: Response;
    try {
      response = await doFetch(`${options.baseUrl}${path}`, {
        method,
        headers: {
          authorization,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : error;
      const reason = timeout.aborted ? `no answer within ${requestTimeoutMs / 1000} s` : 'connection failed';
      throw new OpenCodeError(`OpenCode is not reachable at ${options.baseUrl} (${reason})`, null);
    }
    const text = await response.text();
    if (!response.ok) {
      if (response.status === 401) {
        throw new OpenCodeError('OpenCode refused the server password (check OPENCODE_SERVER_PASSWORD)', 401);
      }
      let message = text.slice(0, 300);
      try {
        const parsed = z.object({ message: z.string() }).loose().safeParse(JSON.parse(text));
        if (parsed.success) message = parsed.data.message;
      } catch {
        // Not JSON: keep the raw text.
      }
      throw new OpenCodeError(
        `OpenCode answered ${response.status} to ${method} ${path}: ${message}`,
        response.status,
      );
    }
    let json: unknown = null;
    try {
      if (text.trim()) json = JSON.parse(text);
    } catch {
      throw new OpenCodeError(
        `OpenCode sent a response that is not JSON for ${method} ${path}`,
        response.status,
      );
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new OpenCodeError(
        `OpenCode sent an unexpected response for ${method} ${path} (is it version 2.4.x?): ${parsed.error.issues[0]?.message ?? 'invalid'}`,
        response.status,
      );
    }
    return parsed.data;
  }

  const session = (id: string) => `/api/session/${encodeURIComponent(id)}`;

  return {
    info: (signal?: AbortSignal) =>
      request('GET', '/api/info', z.object({ version: z.string() }).loose(), { signal }),

    async createSession(
      input: {
        directory: string;
        permissions: PermissionRule[];
        metadata: Record<string, string>;
        /** Pins the session's model; otherwise OpenCode picks its own default. */
        model?: ModelRef | null;
      },
      signal?: AbortSignal,
    ): Promise<OpenCodeSession> {
      const body = {
        location: { directory: input.directory },
        permissions: input.permissions,
        metadata: input.metadata,
        ...(input.model ? { model: input.model } : {}),
      };
      return (await request('POST', '/api/session', data(sessionInfo), { body, signal })).data;
    },

    async getSession(id: string, signal?: AbortSignal): Promise<OpenCodeSession> {
      return (await request('GET', session(id), data(sessionInfo), { signal })).data;
    },

    /** Queues the message; returns once it is queued, not when the agent is done. */
    async prompt(id: string, text: string, signal?: AbortSignal): Promise<{ id: string; created: number }> {
      const queued = z.object({ id: z.string(), time: z.object({ created: z.number() }).loose() }).loose();
      const result = await request('POST', `${session(id)}/prompt`, data(queued), { body: { text }, signal });
      return { id: result.data.id, created: result.data.time.created };
    },

    /** Session IDs whose agent is running right now. */
    async active(signal?: AbortSignal): Promise<Set<string>> {
      const result = await request('GET', '/api/session/active', data(z.record(z.string(), z.unknown())), {
        signal,
      });
      return new Set(Object.keys(result.data));
    },

    /** The newest messages (at most 200, the server's page limit), oldest first. */
    async messages(id: string, signal?: AbortSignal): Promise<OpenCodeMessage[]> {
      const page = await request(
        'GET',
        `${session(id)}/message?order=desc&limit=200`,
        data(z.array(openCodeMessageSchema)),
        {
          signal,
        },
      );
      return page.data.reverse();
    },

    async pendingPermissions(id: string, signal?: AbortSignal): Promise<OpenCodePermissionRequest[]> {
      return (await request('GET', `${session(id)}/permission`, data(z.array(permissionRequest)), { signal }))
        .data;
    },

    async rejectPermission(id: string, requestId: string, message: string, signal?: AbortSignal) {
      await request('POST', `${session(id)}/permission/${encodeURIComponent(requestId)}/reply`, z.unknown(), {
        body: { decision: 'reject', message },
        signal,
      });
    },

    /**
     * Register (or replace) a local MCP server at run time, then start it (OpenCode 2.4.2's
     * experimental MCP API, verified in the Phase 1 spike). `codemode: false` offers each tool by
     * name, so session permission rules apply to each one (R-2).
     */
    async addMcp(name: string, command: string[], signal?: AbortSignal): Promise<void> {
      const path = `/api/experimental/mcp/${encodeURIComponent(name)}`;
      await request('PUT', path, z.unknown(), {
        body: { config: { type: 'local', command, codemode: false } },
        signal,
      });
      await request('POST', `${path}/connect`, z.unknown(), { signal });
    },

    /** Remove an MCP server: OpenCode stops its process (and so the browser). */
    async removeMcp(name: string): Promise<void> {
      await request('DELETE', `/api/experimental/mcp/${encodeURIComponent(name)}`, z.unknown());
    },

    async interrupt(id: string): Promise<boolean> {
      const result = await request(
        'POST',
        `${session(id)}/interrupt`,
        z.object({ interrupted: z.boolean() }).loose(),
      );
      return result.interrupted;
    },
  };
}

export type OpenCodeClient = ReturnType<typeof createOpenCodeClient>;

export function isAssistant(message: OpenCodeMessage): message is AssistantMessage {
  return message.type === 'assistant' && 'content' in message;
}
