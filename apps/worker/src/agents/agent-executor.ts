// The executor for `agent_task` runs (ADR-039, ADR-040): hands the instruction to the OpenCode
// server (natively on this machine, or in its own container), follows the session until the agent
// is done, records each tool the agent used in the run's log as it happens, then checks the result.
//
// A run succeeds only if OpenCode finished without an error, the agent actually used its tools, and
// (when the task names a file to check) that file exists on the workspace folder with exactly the
// expected text — read by the worker from the host folder, not taken from the agent's word.
//
// Folder tasks (ADR-044) work in the task's own folder instead, under the rules in folder-guard.ts:
// overwrites allowed there, a copy taken first, writes outside fail the run, a failed run restores.
import { lstat, readFile, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { RunDoc } from '@aivanta/db';
import { type AgentFolderRun, type AgentTaskCheck, agentTaskInputSchema } from '@aivanta/shared';
import { type ErrorCategory, ExecutionError, type Executor } from '../engine/executor';
import {
  OutsideWriteError,
  type Snapshot,
  checkFolder,
  folderPrompt,
  isInside,
  realTarget,
  resolveTaskFolder,
  snapshotFolder,
  undoFolderRun,
  writtenPath,
} from './folder-guard';
import {
  type PreparedWebsiteRun,
  WEBSITE_MCP_NAME,
  WEBSITE_PERMISSIONS,
  type WebsiteDeps,
  checkWebsite,
  prepareWebsiteRun,
  screenshotsIn,
  websitePrompt,
} from './website-session';
import {
  type AssistantMessage,
  type IdleMessage,
  type ModelRef,
  type OpenCodeClient,
  OpenCodeError,
  type OpenCodeSession,
  type PermissionRule,
  isAssistant,
  isIdle,
} from './opencode-client';

/**
 * Deny by default; allow only the file tools. No shell, no web access, no sub-agents, nothing
 * outside the workspace. The last matching rule wins. OpenCode enforces these rules itself: in a
 * container the mount is the real boundary; natively they are the only restriction (ADR-040).
 */
export const AGENT_PERMISSIONS: PermissionRule[] = [
  { action: '*', resource: '*', effect: 'deny' },
  ...['read', 'edit', 'write', 'list', 'glob', 'grep'].map((action): PermissionRule => ({
    action,
    resource: '*',
    effect: 'allow',
  })),
  ...['external_directory', 'shell', 'bash', 'webfetch', 'websearch', 'subagent', 'task', 'execute'].map(
    (action): PermissionRule => ({ action, resource: '*', effect: 'deny' }),
  ),
  // Design R-11: OpenCode checks `edit` on a path outside the session folder as an ABSOLUTE
  // resource, and some edit-gated tools (worktree removal) skip `external_directory`. Denying
  // `edit` on absolute resources blocks them, while files inside the folder (relative resources)
  // stay writable. These must stay LAST: OpenCode applies the last matching rule.
  ...['*:*', '/*', '\\*'].map((resource): PermissionRule => ({ action: 'edit', resource, effect: 'deny' })),
];

export interface AgentLogLine {
  level: 'info' | 'warn' | 'error';
  message: string;
  data?: Record<string, unknown>;
}

export interface AgentExecutorDeps {
  client: OpenCodeClient;
  /** The workspace folder on this machine (the worker checks results here). */
  workspaceDir: string;
  /** The same folder as OpenCode sees it: the same path natively, `/workspace` in a container. */
  agentWorkspace: string;
  /** Where folder tasks' pre-run copies go (`.data/agent-runs`); without it they are refused. */
  snapshotDir?: string;
  /** Website tasks (ADR-046); without it they are refused. */
  website?: WebsiteDeps & {
    saveScreenshot(
      run: Pick<RunDoc, '_id' | 'workspaceId'>,
      attempt: number,
      shot: { name: string; data: Buffer; type: string },
    ): Promise<void>;
  };
  /** Records a run that broke a folder rule in the audit log. */
  flag?: (run: Pick<RunDoc, '_id' | 'workspaceId'>, message: string, path: string) => Promise<void>;
  /** Where OpenCode runs: only changes what the agent is told. */
  runtime: 'native' | 'docker';
  /** The model every session is pinned to (OPENCODE_MODEL); null leaves the choice to OpenCode. */
  model?: ModelRef | null;
  /** Writes progress lines to the run's log right away, so the run page shows them while it runs. */
  writeLog: (
    run: Pick<RunDoc, '_id' | 'workspaceId'>,
    attempt: number,
    lines: AgentLogLine[],
  ) => Promise<void>;
  pollMs?: number;
}

export function agentPrompt(
  instruction: string,
  agentWorkspace: string,
  runtime: 'native' | 'docker' = 'native',
): string {
  return [
    runtime === 'docker'
      ? `You are running in an isolated container. Your workspace is ${agentWorkspace}; work only inside it.`
      : `Your workspace is the folder ${agentWorkspace}. Work only inside it: never read or change anything outside it.`,
    'Use your file tools to actually carry out the task: do not only describe the steps.',
    'You cannot run shell commands or use the web. Do not delete files, and do not overwrite a file',
    'that already exists. When you are done, reply with a short summary of what you did and the',
    'result of any check you were asked to make.',
    '',
    'Task:',
    instruction,
  ].join('\n');
}

/** The host path of a workspace-relative path; never outside the workspace. */
export function resolveInWorkspace(workspaceDir: string, relative: string): string {
  const root = path.resolve(workspaceDir);
  const target = path.resolve(root, relative);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new ExecutionError('validation', `The path ${relative} is outside the workspace`, false);
  }
  return target;
}

const exists = (file: string) =>
  lstat(file).then(
    () => true,
    (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return false;
      throw err;
    },
  );

function matchesExpected(actual: string, expected: string): boolean {
  return actual === expected || actual === `${expected}\n` || actual === `${expected}\r\n`;
}

const preview = (text: string) => JSON.stringify(text.length > 120 ? `${text.slice(0, 120)}…` : text);

/** A short, secret-free description of a tool call: its name and the path or pattern it used. */
function describeTool(name: string, input: unknown): string {
  const fields = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const target = [fields.filePath, fields.path, fields.pattern, fields.url].find(
    (v) => typeof v === 'string',
  );
  return typeof target === 'string' ? `${name} ${target.slice(0, 200)}` : name;
}

function categoryOf(error: OpenCodeError): ErrorCategory {
  if (error.status === null) return 'provider_unavailable';
  if (error.status === 401) return 'auth';
  return 'unknown';
}

interface ToolCall {
  id: string;
  name: string;
  status: string;
  input: unknown;
  error: string | null;
  /** The tool's text result (e.g. a page snapshot). */
  output: string;
}

function toolCalls(message: AssistantMessage): ToolCall[] {
  const calls: ToolCall[] = [];
  for (const part of message.content) {
    if (part.type !== 'tool' || !('state' in part) || !('name' in part) || !('id' in part)) continue;
    const state = part.state as {
      status?: unknown;
      input?: unknown;
      error?: { message?: unknown };
      output?: unknown;
      content?: Array<{ type?: unknown; text?: unknown }>;
    };
    const text = Array.isArray(state.content)
      ? state.content
          .flatMap((c) => (c.type === 'text' && typeof c.text === 'string' ? [c.text] : []))
          .join('\n')
      : typeof state.output === 'string'
        ? state.output
        : '';
    calls.push({
      id: String(part.id),
      name: String(part.name),
      status: typeof state.status === 'string' ? state.status : 'unknown',
      input: state.input,
      error: typeof state.error?.message === 'string' ? state.error.message : null,
      output: text,
    });
  }
  return calls;
}

function replyText(message: AssistantMessage | undefined): string {
  if (!message) return '';
  return message.content
    .flatMap((part) =>
      part.type === 'text' && 'text' in part && typeof part.text === 'string' ? [part.text] : [],
    )
    .join('\n')
    .trim();
}

export function createAgentTaskExecutor(deps: AgentExecutorDeps): Executor {
  const pollMs = deps.pollMs ?? 1_000;

  async function verifyCheck(check: AgentTaskCheck): Promise<string> {
    const file = resolveInWorkspace(deps.workspaceDir, check.path);
    let stat;
    try {
      stat = await lstat(file);
    } catch {
      throw new ExecutionError(
        'validation',
        `OpenCode reported it was done, but ${check.path} does not exist in the workspace`,
        false,
      );
    }
    if (!stat.isFile()) {
      throw new ExecutionError('validation', `${check.path} exists but is not a regular file`, false);
    }
    const actual = await readFile(file, 'utf8');
    if (!matchesExpected(actual, check.content)) {
      throw new ExecutionError(
        'validation',
        `${check.path} exists but contains ${preview(actual)}, not the expected ${preview(check.content)}`,
        false,
      );
    }
    return `Verified by Aivanta: ${check.path} exists in the workspace and contains exactly ${preview(check.content)}.`;
  }

  return {
    async execute({ run, attempt, signal, log }) {
      const runId = run._id.toString();
      const parsed = agentTaskInputSchema.safeParse(run.input);
      if (!parsed.success)
        throw new ExecutionError('validation', 'This agent task has no valid instruction', false);
      const { instruction, check, folder, website } = parsed.data;
      const progress = async (
        level: AgentLogLine['level'],
        message: string,
        data?: Record<string, unknown>,
      ) => {
        try {
          await deps.writeLog(run, attempt, [{ level, message, ...(data ? { data } : {}) }]);
        } catch {
          // The line still reaches the run's log at the end of the attempt.
          log(level, message, data);
        }
      };

      // Older agent tasks never overwrite: the file to check must not exist before the agent starts.
      if (!folder && check && (await exists(resolveInWorkspace(deps.workspaceDir, check.path)))) {
        throw new ExecutionError(
          'validation',
          `${check.path} already exists in the workspace. Agent tasks never overwrite an existing file: move or rename it, or check a different path.`,
          false,
        );
      }

      // A folder task works in its own folder, protected by a copy taken first.
      const startedAt = new Date();
      let sessionDir = deps.agentWorkspace;
      let guarded: { host: string; copyDir: string; snapshot: Snapshot; run: AgentFolderRun } | null = null;
      if (folder) {
        if (!deps.snapshotDir) {
          throw new ExecutionError('validation', 'This worker is not set up to protect folder tasks', false);
        }
        const host = await resolveTaskFolder(deps.workspaceDir, folder.path);
        const runDir = path.join(deps.snapshotDir, `${runId}-${attempt}`);
        const copyDir = path.join(runDir, 'before');
        const snapshot = await snapshotFolder(host, copyDir).catch(async (error: unknown) => {
          await rm(runDir, { recursive: true, force: true });
          throw error;
        });
        guarded = { host, copyDir, snapshot, run: folder };
        if (deps.runtime === 'docker') {
          const relative = path.relative(await realpath(deps.workspaceDir), host).split(path.sep);
          sessionDir = path.posix.join(deps.agentWorkspace, ...relative.filter(Boolean));
        } else {
          sessionDir = host;
        }
        await progress(
          'info',
          `Copied ${snapshot.size} file${snapshot.size === 1 ? '' : 's'} from ${folder.path} before starting; changed files are restored if the run fails`,
        );
      }
      // A website task gets its own proxy, browser and empty session folder (website-session.ts).
      let site: PreparedWebsiteRun | null = null;
      if (website) {
        if (!deps.website) {
          throw new ExecutionError('validation', 'This worker is not set up for website tasks', false);
        }
        if (deps.runtime === 'docker') {
          throw new ExecutionError(
            'validation',
            'Website tasks need the native OpenCode runtime on this PC (OPENCODE_RUNTIME=native)',
            false,
          );
        }
        site = await prepareWebsiteRun(deps.website, {
          workspaceId: run.workspaceId.toString(),
          runId,
          attempt,
          website,
        });
        sessionDir = site.folder;
      }
      /** A path from a tool call, on the host (container paths are mapped back to the folder). */
      const onHost = (raw: string, host: string): string => {
        const base = deps.agentWorkspace.replace(/\/+$/, '');
        if (deps.runtime === 'docker' && (raw === base || raw.startsWith(`${base}/`))) {
          return path.join(deps.workspaceDir, ...raw.slice(base.length).split('/').filter(Boolean));
        }
        return path.resolve(host, raw);
      };

      let sessionId: string | null = null;
      try {
        const info = await deps.client.info(signal);
        await progress('info', `Task accepted; OpenCode ${info.version} is ready`);
        if (site) {
          await deps.client.addMcp(WEBSITE_MCP_NAME, site.command, signal);
          await progress(
            'info',
            `Browser started for ${new URL(website!.url).host} (this run only, behind its own proxy)`,
          );
        }
        const session = await deps.client.createSession(
          {
            directory: sessionDir,
            permissions: site ? WEBSITE_PERMISSIONS : AGENT_PERMISSIONS,
            metadata: { aivantaRunId: runId },
            model: deps.model ?? null,
          },
          signal,
        );
        sessionId = session.id;
        const prompt = site
          ? websitePrompt(instruction, website!)
          : guarded
            ? folderPrompt(instruction, sessionDir, guarded.run)
            : agentPrompt(instruction, deps.agentWorkspace, deps.runtime);
        await deps.client.prompt(session.id, prompt, signal);
        await progress(
          'info',
          `OpenCode execution started (session ${session.id}${deps.model ? `, model ${deps.model.providerID}/${deps.model.id}` : ''})`,
          { sessionId: session.id },
        );

        // Follow the session until the agent is idle again. The session is this task's own, with
        // this one prompt, so every assistant message in it answers the task.
        const logged = new Map<string, string>();
        let replies: AssistantMessage[] = [];
        let idleError: IdleMessage['error'];
        let final: OpenCodeSession;
        for (;;) {
          await sleep(pollMs, undefined, { signal });
          const [active, messages, permissions, current] = await Promise.all([
            deps.client.active(signal),
            deps.client.messages(session.id, signal),
            deps.client.pendingPermissions(session.id, signal),
            deps.client.getSession(session.id, signal),
          ]);
          final = current;
          for (const request of permissions) {
            await deps.client.rejectPermission(
              session.id,
              request.id,
              site
                ? 'Website tasks only allow the browser tools for this website'
                : 'Agent tasks only allow file tools inside the workspace',
              signal,
            );
            await progress(
              'warn',
              `OpenCode asked to ${request.action} ${request.resources.join(', ')}: refused`,
            );
          }
          replies = messages.filter(isAssistant);
          idleError = messages.filter(isIdle).at(-1)?.error;
          for (const call of replies.flatMap(toolCalls)) {
            if (call.status !== 'completed' && call.status !== 'error') continue;
            if (logged.get(call.id) === call.status) continue;
            logged.set(call.id, call.status);
            const what = describeTool(call.name, call.input);
            if (call.status === 'completed') await progress('info', `Tool used: ${what}`);
            else
              await progress(
                'warn',
                `Tool failed: ${what}${call.error ? ` (${call.error.slice(0, 300)})` : ''}`,
              );
            // OpenCode's own rules are the first line; this host check is the one that holds.
            const written =
              guarded && call.status === 'completed' ? writtenPath(call.name, call.input) : null;
            if (guarded && written) {
              const real = await realTarget(onHost(written, guarded.host));
              if (!isInside(guarded.host, real)) throw new OutsideWriteError(real);
            }
          }
          if (active.has(session.id)) continue;
          const last = replies.at(-1);
          if (current.outcome || (last && (last.time.completed || last.finish || last.error))) break;
        }

        const last = replies.at(-1);
        // The model(s) that actually answered, as OpenCode reports them on its replies.
        const used = [
          ...new Set(replies.flatMap((m) => (m.model ? [`${m.model.providerID}/${m.model.id}`] : []))),
        ];
        if (used.length) await progress('info', `Model used: ${used.join(', ')}`);
        const failure = replies.find((m) => m.error)?.error ?? idleError;
        if (failure || final.outcome === 'failed' || last?.finish === 'error') {
          const hint =
            failure?.type === 'provider.no-route'
              ? ' (OpenCode has no usable model: check OPENCODE_MODEL in .env and the model key (the Aivanta provider connection or OPENCODE_MODEL_API_KEY), then run `pnpm opencode:stop` and `pnpm opencode:start`)'
              : '';
          throw new ExecutionError(
            'unknown',
            `OpenCode could not finish the task: ${failure ? `${failure.type}: ${failure.message}` : 'the session failed'}${hint}`,
            false,
          );
        }
        if (final.outcome === 'interrupted') {
          throw new ExecutionError('unknown', 'OpenCode stopped the session before it finished', false);
        }
        const toolsUsed = replies.flatMap(toolCalls).filter((c) => c.status === 'completed').length;
        if (toolsUsed === 0) {
          throw new ExecutionError(
            'validation',
            'OpenCode answered without using any tools, so nothing was done in the workspace',
            false,
          );
        }

        if (site && deps.website) {
          for (const shot of await screenshotsIn(site.outputDir)) {
            await deps.website.saveScreenshot(run, attempt, shot);
          }
        }
        const verdicts = site
          ? checkWebsite(replies.flatMap(toolCalls), website!.checks)
          : guarded
            ? await checkFolder(guarded.host, guarded.run.checks, guarded.snapshot, startedAt)
            : check
              ? [await verifyCheck(check)]
              : [];
        if (!verdicts.length)
          verdicts.push(`Not checked by Aivanta: the task named no ${site ? 'page text' : 'file'} to check.`);
        for (const line of verdicts) await progress('info', line);
        const verdict = verdicts.join('\n');

        const reply = replyText(last);
        const tokens = final.tokens ?? null;
        return {
          output: {
            format: 'markdown',
            text: `${reply || '(OpenCode sent no summary.)'}\n\n---\n\n${verdict}\n\nOpenCode session ${session.id} · ${toolsUsed} tool call${toolsUsed === 1 ? '' : 's'}`,
          },
          renderedPrompt: { system: '', user: prompt },
          provider: null,
          model: last?.model ? `${last.model.providerID}/${last.model.id}` : null,
          inputTokens: tokens ? Math.round(tokens.input) : null,
          outputTokens: tokens ? Math.round(tokens.output) : null,
          costMicroUsd: typeof final.cost === 'number' ? Math.round(final.cost * 1_000_000) : null,
        };
      } catch (error) {
        // Timed out, cancelled or the lease was lost (or, for a folder task, any failure): stop the
        // agent too, before its folder is restored.
        if ((signal.aborted || guarded) && sessionId) {
          const stopped = await deps.client.interrupt(sessionId).catch(() => false);
          log('warn', stopped ? 'OpenCode session interrupted' : 'Could not interrupt the OpenCode session');
        }
        if (guarded) await undoFolderRun(guarded, error, { run, flag: deps.flag, note: progress });
        if (error instanceof OpenCodeError) throw new ExecutionError(categoryOf(error), error.message, false);
        throw error;
      } finally {
        // Whatever happened: the browser goes, the proxy stops, the sign-in file is deleted.
        if (site) {
          await deps.client.removeMcp(WEBSITE_MCP_NAME).catch(() => undefined);
          await site.close().catch(() => undefined);
          const decisions = site.proxy.decisions();
          const refused = [...new Set(decisions.filter((d) => !d.allowed).map((d) => d.target))];
          await progress(
            refused.length ? 'warn' : 'info',
            `Browser closed. Network: ${decisions.filter((d) => d.allowed).length} requests allowed, ${refused.length} blocked${refused.length ? ` (${refused.slice(0, 5).join(', ')}${refused.length > 5 ? ', …' : ''})` : ''}`,
          );
        }
      }
    },
  };
}
