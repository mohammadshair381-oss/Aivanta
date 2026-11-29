// The workflow executor wired to the database (P10-05): versions, fenced per-node steps, running
// time, secrets, the SSRF setting for HTTP and webhook nodes, and child executors for prompt and
// browser task nodes.
import type { Keyring, ResolveHost } from '@triggerx/core';
import type { Repositories, RunStepDoc } from '@triggerx/db';
import { BROWSER_NETWORK_SETTING, workflowNodeSchema } from '@triggerx/shared';
import type { Executor } from '../engine/executor';
import { createSecretLoader } from '../engine/secrets';
import { createSmtpMailer } from './mailer';
import type { Mailer, NodeDependencies } from './nodes';
import { type StoredStep, createWorkflowExecutor } from './workflow-executor';

export interface WorkflowRunDependencies {
  repos: Repositories;
  keyring: Keyring | null;
  retentionDays: number;
  executors: NodeDependencies['executors'];
  resolveHost?: ResolveHost;
  fetch?: typeof fetch;
  mailer?: Mailer;
  now?: () => Date;
  inlineDelayMs?: number;
  retryBaseMs?: number;
}

const toStored = (doc: RunStepDoc): StoredStep => ({
  key: doc.key ?? '',
  nodeId: doc.nodeId ?? '',
  type: doc.type,
  label: doc.label,
  status: doc.status,
  exit: doc.exit,
  output: doc.output,
  attempt: doc.attempt,
  startedAt: doc.startedAt,
  finishedAt: doc.finishedAt,
  resumeAt: doc.resumeAt,
  input: doc.input,
  error: doc.error,
  usage: doc.usage,
});

export function createWorkflowRunExecutor(deps: WorkflowRunDependencies): Executor {
  const { repos } = deps;
  const now = deps.now ?? (() => new Date());
  const secrets = createSecretLoader({ repos, keyring: deps.keyring });
  return createWorkflowExecutor({
    async getVersion(ctx, workflowId, version) {
      const doc = await repos.workflows.getVersion(ctx, workflowId, version);
      if (!doc) return null;
      return {
        // Saved graphs were validated; parsing again applies defaults to older documents.
        nodes: doc.snapshot.nodes.map((n) => workflowNodeSchema.parse(n)),
        edges: doc.snapshot.edges as Array<{ id: string; source: string; target: string; handle: string }>,
        timeoutSeconds: doc.snapshot.timeoutSeconds,
      };
    },
    steps: {
      list: async (ctx, runId) => (await repos.workflows.steps(ctx, runId)).map(toStored),
      save: (ctx, runId, leaseToken, step) =>
        repos.workflows.saveStep(
          ctx,
          runId,
          leaseToken,
          { ...step, output: step.output ?? null },
          deps.retentionDays,
          now(),
        ),
      activeMs: (ctx, runId) => repos.workflows.activeMs(ctx, runId),
      addActiveMs: async (ctx, runId, ms) => {
        await repos.workflows.addActiveMs(ctx, runId, ms);
      },
    },
    secretValues: (ctx, names) => secrets.load(ctx, names),
    nodes: {
      executors: deps.executors,
      latestVersion: async (ctx, type, id) => {
        const doc =
          type === 'prompt' ? await repos.prompts.get(ctx, id) : await repos.browserTasks.get(ctx, id);
        return doc && !doc.archivedAt ? doc.latestVersion : null;
      },
      // Private hosts only when an admin listed them under Settings → Network (as for browser tasks).
      allowPrivate: async (ctx, host) =>
        (
          await repos.settings.get(ctx, BROWSER_NETWORK_SETTING, { allowedPrivateHosts: [] as string[] })
        ).allowedPrivateHosts.includes(host.toLowerCase()),
      resolveHost: deps.resolveHost,
      fetch: deps.fetch,
      mailer: deps.mailer ?? createSmtpMailer({ repos, secrets, resolveHost: deps.resolveHost }),
    },
    now: deps.now,
    inlineDelayMs: deps.inlineDelayMs,
    retryBaseMs: deps.retryBaseMs,
  });
}
