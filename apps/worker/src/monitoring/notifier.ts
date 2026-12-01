// Sends one notification to an external channel (P11-04): a webhook with a Slack-, Discord- or
// generic JSON body, or an email through the workspace SMTP server. Each notification is its own
// queued job: retried on network errors and 5xx/429 answers, recorded on the notification, and
// (for test sends) on the channel. At-least-once: a crash after sending may send it again.
import { type ResolveHost, createGuardedFetch, redactText, unsafeUrlCause } from '@aivanta/core';
import type { NotificationChannelDoc, NotificationDoc, Repositories } from '@aivanta/db';
import type { ClaimedJob, JobQueue } from '@aivanta/queue';
import type { Logger } from 'pino';
import type { Mailer } from '../workflows/nodes';

const TIMEOUT_MS = 15_000;
const RETRY_DELAYS_MS = [30_000, 120_000];

export interface NotifierDependencies {
  repos: Repositories;
  queue: JobQueue;
  mailer: Mailer;
  log: Logger;
  now: () => Date;
  resolveHost?: ResolveHost;
  fetch?: typeof fetch;
}

class SendError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

/** The JSON body for each webhook format. */
export function webhookBody(format: NotificationChannelDoc['config']['format'], n: NotificationDoc) {
  const text = `${n.title}\n${n.message}`;
  if (format === 'slack') return { text };
  if (format === 'discord') return { content: text.slice(0, 2_000) };
  return {
    // Receivers may filter on this field; its value keeps the TriggerX name for compatibility (docs/REBRAND.md).
    source: 'triggerx',
    kind: n.kind,
    title: n.title,
    message: n.message,
    ruleId: n.ruleId?.toString() ?? null,
    notificationId: n._id.toString(),
    createdAt: n.createdAt.toISOString(),
  };
}

export function createNotifier(deps: NotifierDependencies) {
  const { repos, queue, log, now } = deps;
  // Channels never reach private addresses; the address is re-checked when connecting.
  const doFetch = deps.fetch ?? createGuardedFetch({ allowPrivate: () => false, resolve: deps.resolveHost });

  async function post(channel: NotificationChannelDoc, n: NotificationDoc) {
    const url = channel.config.url;
    if (!url) throw new SendError('The channel has no URL', false);
    let res: Response;
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'Aivanta-Notifier',
          'idempotency-key': n._id.toString(),
        },
        body: JSON.stringify(webhookBody(channel.config.format, n)),
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const unsafe = unsafeUrlCause(err);
      if (unsafe) throw new SendError(unsafe.message, false);
      throw new SendError(
        `Could not reach the webhook: ${err instanceof Error ? err.message : String(err)}`,
        true,
      );
    }
    await res.body?.cancel().catch(() => undefined);
    if (res.status >= 200 && res.status < 300) return;
    const retryable = res.status === 429 || res.status >= 500;
    throw new SendError(`The webhook answered HTTP ${res.status}`, retryable);
  }

  async function email(channel: NotificationChannelDoc, n: NotificationDoc, ctx: { workspaceId: string }) {
    const to = channel.config.to ?? [];
    if (!to.length) throw new SendError('The channel has no recipients', false);
    try {
      await deps.mailer.send(
        ctx,
        { to, subject: `[Aivanta] ${n.title}`, text: n.message },
        AbortSignal.timeout(60_000),
      );
    } catch (err) {
      const retryable = (err as { retryable?: boolean }).retryable ?? true;
      throw new SendError(err instanceof Error ? err.message : String(err), retryable);
    }
  }

  return {
    async send(job: ClaimedJob): Promise<void> {
      const ctx = { workspaceId: job.workspaceId };
      const id = String(job.payload.notificationId ?? '');
      const n = await repos.alerts.notification(ctx, id).catch(() => null);
      if (!n || !n.channelId) {
        await queue.complete(job.id, job.leaseToken);
        return;
      }
      const channel = await repos.alerts.channel(ctx, n.channelId.toString());
      const at = now();
      let error: SendError | null = null;
      try {
        if (!channel) throw new SendError('The channel was deleted', false);
        if (!channel.enabled && n.kind !== 'test') throw new SendError('The channel is turned off', false);
        if (channel.type === 'webhook') await post(channel, n);
        else if (channel.type === 'email') await email(channel, n, ctx);
      } catch (err) {
        error = err instanceof SendError ? err : new SendError(String(err), true);
      }
      const message = error ? redactText(error.message).slice(0, 500) : null;
      const retry = error?.retryable && job.attempt < job.maxAttempts;
      await repos.alerts.recordDelivery(ctx, n._id, error ? (retry ? 'pending' : 'failed') : 'sent', message);
      if (n.kind === 'test' && channel && !retry) {
        await repos.alerts.setChannelTest(ctx, channel._id, { at, ok: !error, error: message });
      }
      if (!error) {
        await queue.complete(job.id, job.leaseToken);
        return;
      }
      log.warn(
        { notificationId: id, channelType: channel?.type, error: message, retry },
        'notification not sent',
      );
      const delay = RETRY_DELAYS_MS[Math.min(job.attempt - 1, RETRY_DELAYS_MS.length - 1)] ?? 60_000;
      await queue.fail(job.id, job.leaseToken, {
        error: message ?? 'failed',
        retryAt: retry ? new Date(at.getTime() + delay) : null,
      });
    },
  };
}

export type Notifier = ReturnType<typeof createNotifier>;
