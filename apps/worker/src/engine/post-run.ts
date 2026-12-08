// What happens after a run finishes (P8-10), as its own idempotent job so a crash right after the
// run's result is saved never loses it:
//  - outbound webhooks become `deliveries`, each POSTed by a `delivery` job with its own retries,
//    the SSRF guard and a stable Idempotency-Key (the same on every attempt);
//  - email output actions (tasks, ADR-044) become `deliveries` too (address `mailto:`), sent
//    through the SMTP server in Settings → Email by the same `delivery` job and retries;
//  - chained runs: `chain` output actions and event triggers listening to this trigger, with
//    deduplicated run creation (one per parent run and target trigger) and a maximum chain depth.
import {
  type ResolveHost,
  UnsafeUrlError,
  assertSafeUrl,
  createGuardedFetch,
  renderTemplate,
  unsafeUrlCause,
} from '@aivanta/core';
import { FiringError, type Repositories, type RunDoc, type TriggerDoc, fireTrigger } from '@aivanta/db';
import { type ClaimedJob, JOB_TYPES, type JobQueue, runJob } from '@aivanta/queue';
import type { Logger } from 'pino';
import { settleSocialPostAfterRun } from '../social/jobs';
import type { Mailer } from '../workflows/nodes';
import type { EngineConfig } from './engine';
import { ExecutionError } from './executor';
import { ensureJob } from './revive';

interface PostRunDependencies {
  config: EngineConfig;
  queue: JobQueue;
  repos: Repositories;
  log: Logger;
  now: () => Date;
  random: () => number;
  resolveHost?: ResolveHost;
  fetch?: typeof fetch;
  /** Sends email output actions; without one they fail with "Email is not configured". */
  mailer?: Mailer;
}

export const DELIVERY_MAX_ATTEMPTS = 5;
export const POST_RUN_MAX_ATTEMPTS = 5;
const DELIVERY_TIMEOUT_MS = 15_000;
const RESERVED_HEADERS = new Set(['content-length', 'host', 'idempotency-key', 'user-agent']);

/** The event conditions a finished run satisfies. */
function conditionsFor(status: RunDoc['status']): Array<'success' | 'failure' | 'completion'> {
  if (status === 'succeeded') return ['success', 'completion'];
  if (status === 'failed' || status === 'timed_out') return ['failure', 'completion'];
  return ['completion'];
}

const outputValue = (run: RunDoc): unknown =>
  run.output ? (run.output.json !== undefined ? run.output.json : run.output.text) : null;

/** The text of a run's result for an email body. */
const outputText = (run: RunDoc): string => {
  const value = outputValue(run);
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
};

const isEmailList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === 'string');

export function createPostRunHandlers(deps: PostRunDependencies) {
  const { queue, repos, log, now, config } = deps;
  const ex = repos.execution;
  // Deliveries never go to private addresses; the address is re-checked when connecting.
  const doFetch = deps.fetch ?? createGuardedFetch({ allowPrivate: () => false, resolve: deps.resolveHost });

  async function fireChained(run: RunDoc, target: TriggerDoc, kind: 'chain' | 'event') {
    const ctx = { workspaceId: run.workspaceId.toString() };
    const lines: Parameters<typeof ex.log>[3] = [];
    if (run.chainDepth + 1 > config.maxChainDepth) {
      lines.push({
        level: 'warn',
        message: `Did not start "${target.name}": the chain is already ${run.chainDepth + 1} runs deep (limit ${config.maxChainDepth})`,
      });
    } else {
      try {
        const { run: child, duplicate } = await fireTrigger(repos, ctx, {
          trigger: target,
          source: 'event',
          idempotencyKey: `${kind}:${target._id.toString()}:${run._id.toString()}`,
          firedAt: now(),
          upstream: { runId: run._id.toString(), status: run.status, output: outputValue(run) },
          chainDepth: run.chainDepth + 1,
          parentRunId: run._id,
        });
        await queue.enqueue(
          runJob({
            id: child._id.toString(),
            workspaceId: ctx.workspaceId,
            maxAttempts: child.maxAttempts,
            targetType: child.target.type,
          }),
        );
        if (!duplicate)
          lines.push({
            level: 'info',
            message: `Started "${target.name}"`,
            data: { runId: child._id.toString() },
          });
      } catch (err) {
        if (!(err instanceof FiringError)) throw err;
        lines.push({ level: 'error', message: `Could not start "${target.name}": ${err.message}` });
      }
    }
    await ex.log(ctx, run._id, run.attempt, lines, now(), config.retentionDays);
  }

  return {
    async postRun(job: ClaimedJob) {
      const ctx = { workspaceId: job.workspaceId };
      const run = await ex.get(ctx, job.id.replace(/^post:/, ''));
      if (!run || run.postProcessedAt || !run.finishedAt) {
        await queue.complete(job.id, job.leaseToken);
        return;
      }
      // The trigger's last run, again from the stored run: the copy made right after its final
      // status change is lost if the worker stopped in between (idempotent; never goes backwards).
      if (run.triggerId) await repos.triggers.syncLastRun(ctx, run.triggerId, run);
      // The list pages show each browser task's and workflow's last run.
      if (run.target.type === 'browser_task')
        await repos.browserTasks.setLastRunStatus(ctx, run.target.id, run.status);
      if (run.target.type === 'workflow')
        await repos.workflows.setLastRunStatus(ctx, run.target.id, run.status);
      // A publishing run that did not succeed must not leave its post "in progress".
      await settleSocialPostAfterRun(repos, run, now());
      if (run.status === 'succeeded') {
        for (const [index, action] of run.outputActions.entries()) {
          const address =
            action.type === 'webhook' && typeof action.url === 'string'
              ? action.url
              : action.type === 'email' && isEmailList(action.to)
                ? `mailto:${action.to.join(',')}`.slice(0, 2_000)
                : null;
          if (address) {
            const delivery = await ex.ensureDelivery(
              ctx,
              {
                runId: run._id,
                actionIndex: index,
                url: address,
                idempotencyKey: `${run._id.toString()}:${index}`,
              },
              config.retentionDays,
              now(),
            );
            // Repeated after-run steps reuse the same delivery (one per run and action) and its
            // job: a webhook that was sent or given up is never sent again, and one whose job
            // ended without a result (its worker stopped) gets that job back.
            if (delivery.status === 'pending')
              await ensureJob(queue, {
                id: `delivery:${delivery._id.toString()}`,
                workspaceId: ctx.workspaceId,
                type: JOB_TYPES.delivery,
                maxAttempts: DELIVERY_MAX_ATTEMPTS,
              });
          }
          if (action.type === 'chain' && typeof action.triggerId === 'string') {
            const target = await repos.triggers.get(ctx, action.triggerId);
            if (target?.enabled) await fireChained(run, target, 'chain');
          }
        }
      }
      if (run.triggerId) {
        const conditions = conditionsFor(run.status);
        const listeners = (await repos.triggers.all(ctx)).filter(
          (t) =>
            t.type === 'event' &&
            t.enabled &&
            t.event?.sourceTriggerId.equals(run.triggerId as NonNullable<RunDoc['triggerId']>) &&
            conditions.includes(t.event.on),
        );
        for (const listener of listeners) await fireChained(run, listener, 'event');
      }
      await ex.markPostProcessed(ctx, run._id, now());
      await queue.complete(job.id, job.leaseToken);
    },

    async deliver(job: ClaimedJob) {
      const ctx = { workspaceId: job.workspaceId };
      const delivery = await ex.getDelivery(ctx, job.id.replace(/^delivery:/, ''));
      if (!delivery || delivery.status !== 'pending') {
        await queue.complete(job.id, job.leaseToken);
        return;
      }
      const run = await ex.get(ctx, delivery.runId);
      const action = run?.outputActions[delivery.actionIndex] as
        | {
            type?: string;
            url?: string;
            to?: unknown;
            headers?: Record<string, string>;
            bodyTemplate?: string | null;
          }
        | undefined;
      const started = now();
      const attempt = {
        at: started,
        httpStatus: null as number | null,
        error: null as string | null,
        durationMs: 0,
      };
      let retryable: boolean;
      try {
        if (action?.type === 'email') {
          if (!run || !isEmailList(action.to))
            throw new ExecutionError('validation', 'The email action has no recipients', false);
          if (!deps.mailer)
            throw new ExecutionError('validation', 'Email is not configured (Settings → Email)', false);
          await deps.mailer.send(
            ctx,
            {
              to: action.to,
              subject: `[Aivanta] ${run.triggerName ?? 'Task'}: ${run.status}`,
              text: outputText(run),
            },
            AbortSignal.timeout(60_000),
          );
          attempt.durationMs = now().getTime() - started.getTime();
          await ex.recordDeliveryAttempt(ctx, delivery._id, attempt, 'succeeded');
          await queue.complete(job.id, job.leaseToken);
          return;
        }
        await assertSafeUrl(delivery.url, { allowPrivate: false, resolve: deps.resolveHost });
        const output = run ? outputValue(run) : null;
        const body = action?.bodyTemplate
          ? renderTemplate(action.bodyTemplate, {
              output,
              run: {
                id: run?._id.toString(),
                status: run?.status,
                finishedAt: run?.finishedAt?.toISOString(),
              },
              trigger: { id: run?.triggerId?.toString() ?? null, name: run?.triggerName ?? null },
            }).text
          : JSON.stringify({
              runId: delivery.runId.toString(),
              triggerId: run?.triggerId?.toString() ?? null,
              status: run?.status ?? null,
              output,
              finishedAt: run?.finishedAt?.toISOString() ?? null,
            });
        const headers: Record<string, string> = {};
        for (const [name, value] of Object.entries(action?.headers ?? {})) {
          if (!RESERVED_HEADERS.has(name.toLowerCase())) headers[name] = value;
        }
        const response = await doFetch(delivery.url, {
          method: 'POST',
          redirect: 'manual',
          signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
          headers: {
            'content-type': action?.bodyTemplate ? 'text/plain; charset=utf-8' : 'application/json',
            ...headers,
            'idempotency-key': delivery.idempotencyKey,
            'user-agent': 'Aivanta-Webhook/1.0',
          },
          body,
        });
        attempt.httpStatus = response.status;
        await response.body?.cancel().catch(() => undefined);
        if (response.status >= 200 && response.status < 300) {
          attempt.durationMs = now().getTime() - started.getTime();
          await ex.recordDeliveryAttempt(ctx, delivery._id, attempt, 'succeeded');
          await queue.complete(job.id, job.leaseToken);
          return;
        }
        attempt.error = `HTTP ${response.status}`;
        retryable = response.status >= 500 || response.status === 429 || response.status === 408;
      } catch (err) {
        attempt.error = err instanceof Error ? err.message : String(err);
        const unsafe = err instanceof UnsafeUrlError ? err : unsafeUrlCause(err);
        if (unsafe) attempt.error = unsafe.message;
        // A mail server that is not configured or not allowed will not be fixed by retrying.
        retryable = !unsafe && (err as { retryable?: unknown }).retryable !== false;
      }
      attempt.durationMs = now().getTime() - started.getTime();
      const again = retryable && job.attempt < job.maxAttempts;
      await ex.recordDeliveryAttempt(ctx, delivery._id, attempt, again ? 'pending' : 'failed');
      const retryAt = again
        ? new Date(
            now().getTime() +
              Math.min(600_000, 10_000 * 2 ** (job.attempt - 1)) * (0.8 + deps.random() * 0.4),
          )
        : null;
      if (!again) log.warn({ deliveryId: delivery._id.toString(), error: attempt.error }, 'delivery failed');
      await queue.fail(job.id, job.leaseToken, { error: attempt.error ?? 'delivery failed', retryAt });
    },
  };
}
