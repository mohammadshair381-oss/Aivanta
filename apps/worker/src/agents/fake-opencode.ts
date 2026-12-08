// A stand-in OpenCode server for automated tests (ADR-039): the OpenCode 2.4.2 endpoints agent tasks
// use, with the same shapes (checked against the real server's OpenAPI document and a live 2.4.2
// server for everything except model calls). A test decides what "the agent" does when a prompt
// arrives — e.g. write a file into the test's workspace folder — and which messages it reports.
// Never used outside tests: real agent tasks need the real OpenCode container.
import { randomUUID } from 'node:crypto';
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeTool {
  name: string;
  input: Record<string, unknown>;
  status?: 'completed' | 'error';
  error?: string;
  /** The tool's text result (e.g. a page snapshot); "ok" when not given. */
  output?: string;
}

export interface FakeReply {
  tools?: FakeTool[];
  text?: string;
  /** The model call failed (e.g. a bad API key): reported on the assistant message. */
  error?: { type: string; message: string };
  /**
   * The turn failed before any model answered (e.g. no usable model): OpenCode 2.4.2 then adds no
   * assistant message, only an `idle` message with the outcome and the error.
   */
  idleError?: { type: string; message: string };
  /** How long the agent stays "running" before its reply appears. */
  runMs?: number;
  /** Permission requests the agent raises while running. */
  permissions?: Array<{ action: string; resources: string[] }>;
}

interface FakeSession {
  id: string;
  body: Record<string, unknown>;
  messages: Array<Record<string, unknown>>;
  running: boolean;
  outcome?: 'succeeded' | 'failed' | 'interrupted';
  pending: Array<{ id: string; action: string; resources: string[] }>;
  timer: NodeJS.Timeout | null;
}

export interface FakeOpenCode {
  url: string;
  password: string;
  sessions: Map<string, FakeSession>;
  /** Every request, as "METHOD /path". */
  requests: string[];
  permissionReplies: Array<{ sessionId: string; requestId: string; decision: string }>;
  interrupts: string[];
  /** MCP servers registered at run time (name → command), and every add/connect/remove call. */
  mcp: Map<string, { command: string[]; codemode: unknown; connected: boolean }>;
  mcpCalls: string[];
  close(): Promise<void>;
}

export async function startFakeOpenCode(
  onPrompt: (prompt: { sessionId: string; text: string }) => Promise<FakeReply> | FakeReply,
): Promise<FakeOpenCode> {
  const password = `fake-${randomUUID()}`;
  const sessions = new Map<string, FakeSession>();
  const requests: string[] = [];
  const permissionReplies: FakeOpenCode['permissionReplies'] = [];
  const interrupts: string[] = [];
  const mcp: FakeOpenCode['mcp'] = new Map();
  const mcpCalls: string[] = [];
  const expected = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;

  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const readBody = async (req: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  };
  const info = (s: FakeSession) => ({
    id: s.id,
    projectID: 'global',
    cost: s.outcome ? 0.000123 : 0,
    tokens: {
      input: s.outcome ? 1200 : 0,
      output: s.outcome ? 80 : 0,
      reasoning: 0,
      cache: { read: 0, write: 0 },
    },
    time: { created: 1, updated: 1 },
    location: { directory: String((s.body.location as { directory?: string } | undefined)?.directory ?? '') },
    ...(s.outcome ? { outcome: s.outcome } : {}),
  });

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://fake');
    requests.push(`${req.method} ${url.pathname}`);
    if (req.headers.authorization !== expected) {
      send(res, 401, { _tag: 'UnauthorizedError', message: 'Authentication required' });
      return;
    }
    const parts = url.pathname.split('/').filter(Boolean); // api, session, <id>, ...
    if (req.method === 'GET' && url.pathname === '/api/info') {
      send(res, 200, { version: '2.4.2', pid: 1, hostname: 'fake', urls: [], paths: {}, capabilities: {} });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/session/active') {
      const data = Object.fromEntries(
        [...sessions.values()].filter((s) => s.running).map((s) => [s.id, { type: 'running' }]),
      );
      send(res, 200, { data });
      return;
    }
    if (parts[0] === 'api' && parts[1] === 'experimental' && parts[2] === 'mcp' && parts[3]) {
      const name = decodeURIComponent(parts[3]);
      if (req.method === 'PUT' && parts.length === 4) {
        const config = (await readBody(req)).config as { command?: string[]; codemode?: unknown };
        mcp.set(name, { command: config.command ?? [], codemode: config.codemode, connected: false });
        mcpCalls.push(`add ${name}`);
        send(res, 200, { [name]: { status: 'disabled' } });
        return;
      }
      if (req.method === 'POST' && parts[4] === 'connect' && mcp.has(name)) {
        mcp.get(name)!.connected = true;
        mcpCalls.push(`connect ${name}`);
        send(res, 200, true);
        return;
      }
      if (req.method === 'DELETE' && parts.length === 4) {
        mcp.delete(name);
        mcpCalls.push(`remove ${name}`);
        send(res, 200, true);
        return;
      }
    }
    if (req.method === 'POST' && url.pathname === '/api/session') {
      const session: FakeSession = {
        id: `ses_${randomUUID().replace(/-/g, '').slice(0, 24)}`,
        body: await readBody(req),
        messages: [],
        running: false,
        pending: [],
        timer: null,
      };
      sessions.set(session.id, session);
      send(res, 200, { data: info(session) });
      return;
    }
    const session = parts[0] === 'api' && parts[1] === 'session' ? sessions.get(parts[2] ?? '') : undefined;
    if (!session) {
      send(res, 404, { _tag: 'SessionNotFoundError', message: 'Session not found' });
      return;
    }
    const action = parts.slice(3).join('/');
    if (req.method === 'GET' && action === '') return send(res, 200, { data: info(session) });
    if (req.method === 'GET' && action === 'message') {
      if (Number(url.searchParams.get('limit')) > 200) {
        return send(res, 400, {
          _tag: 'InvalidRequestError',
          message: 'Expected a value less than or equal to 200',
        });
      }
      const ordered =
        url.searchParams.get('order') === 'desc' ? [...session.messages].reverse() : session.messages;
      return send(res, 200, { data: ordered });
    }
    if (req.method === 'GET' && action === 'permission') return send(res, 200, { data: session.pending });
    if (req.method === 'POST' && parts[3] === 'permission' && parts[5] === 'reply') {
      const body = await readBody(req);
      permissionReplies.push({
        sessionId: session.id,
        requestId: parts[4] ?? '',
        decision: String(body.decision),
      });
      session.pending = session.pending.filter((p) => p.id !== parts[4]);
      return send(res, 200, { data: true });
    }
    if (req.method === 'POST' && action === 'interrupt') {
      interrupts.push(session.id);
      const was = session.running;
      if (session.timer) clearTimeout(session.timer);
      session.running = false;
      session.outcome = 'interrupted';
      return send(res, 200, { interrupted: was });
    }
    if (req.method === 'POST' && action === 'prompt') {
      const body = await readBody(req);
      const created = Date.now();
      const userId = `msg_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
      session.messages.push({ type: 'user', id: userId, time: { created }, text: String(body.text) });
      session.running = true;
      send(res, 200, {
        data: { id: userId, sessionID: session.id, time: { created }, type: 'user', payload: {} },
      });
      const reply = await onPrompt({ sessionId: session.id, text: String(body.text) });
      session.pending = (reply.permissions ?? []).map((p) => ({
        id: `per_${randomUUID().slice(0, 8)}`,
        ...p,
      }));
      session.timer = setTimeout(() => {
        if (reply.idleError) {
          session.messages.push({
            type: 'idle',
            id: `msg_${randomUUID().replace(/-/g, '').slice(0, 20)}`,
            time: { created: Date.now() },
            outcome: 'failed',
            error: reply.idleError,
          });
          session.running = false;
          session.outcome = 'failed';
          return;
        }
        session.messages.push({
          type: 'assistant',
          id: `msg_${randomUUID().replace(/-/g, '').slice(0, 20)}`,
          time: { created: Date.now(), completed: Date.now() },
          agent: 'build',
          model: session.body.model ?? { id: 'gemini-3.5-flash-lite', providerID: 'google' },
          content: [
            ...(reply.tools ?? []).map((tool, i) => ({
              type: 'tool',
              id: `call_${i}`,
              name: tool.name,
              time: { created: Date.now() },
              state:
                (tool.status ?? 'completed') === 'completed'
                  ? {
                      status: 'completed',
                      input: tool.input,
                      content: [{ type: 'text', text: tool.output ?? 'ok' }],
                    }
                  : {
                      status: 'error',
                      input: tool.input,
                      error: { type: 'ToolError', message: tool.error ?? 'failed' },
                    },
            })),
            ...(reply.text ? [{ type: 'text', text: reply.text }] : []),
          ],
          finish: reply.error ? 'error' : 'stop',
          ...(reply.error ? { error: reply.error } : {}),
        });
        session.running = false;
        session.outcome = reply.error ? 'failed' : 'succeeded';
      }, reply.runMs ?? 50);
      return;
    }
    send(res, 404, { _tag: 'NotFound', message: `No fake for ${req.method} ${url.pathname}` });
  }

  const server: Server = createServer((req, res) => {
    handle(req, res).catch((err: unknown) => send(res, 500, { _tag: 'UnknownError', message: String(err) }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    password,
    sessions,
    requests,
    permissionReplies,
    interrupts,
    mcp,
    mcpCalls,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sessions.values()) if (s.timer) clearTimeout(s.timer);
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
