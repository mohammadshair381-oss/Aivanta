// Alert rules, notification channels and the in-app notification center (P11-03, P11-04). The
// API only stores definitions: rules are evaluated and external notifications are sent by the
// worker. A channel test is the one send that happens on request, and it too is a queued job.
import { type ResolveHost, UnsafeUrlError, assertSafeUrl } from '@triggerx/core';
import {
  type AlertRuleDoc,
  type NotificationChannelDoc,
  type NotificationDoc,
  type Repositories,
  isObjectId,
} from '@triggerx/db';
import { type JobQueue, notificationJob } from '@triggerx/queue';
import type { AlertRule, Channel, Notification, SaveAlertRule, SaveChannel } from '@triggerx/shared';
import { alertParamsSchema, channelConfigSchema } from '@triggerx/shared';
import type { Request } from 'express';
import { NotFoundError, ValidationError } from '../../errors';
import type { AuthContext } from '../../http/auth-context';
import type { AuditLog } from '../audit';

interface Deps {
  repos: Repositories;
  queue: JobQueue;
  audit: AuditLog;
  resolveHost?: ResolveHost;
  now?: () => Date;
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export const toAlertRule = (doc: AlertRuleDoc): AlertRule => ({
  id: doc._id.toString(),
  name: doc.name,
  params: alertParamsSchema.parse({ ...doc.params, type: doc.type }),
  channelIds: doc.channelIds.map((c) => c.toString()),
  enabled: doc.enabled,
  state: doc.state,
  lastValue: doc.lastValue,
  lastEvaluatedAt: iso(doc.lastEvaluatedAt),
  firedAt: iso(doc.firedAt),
  resolvedAt: iso(doc.resolvedAt),
});

export const toChannel = (doc: NotificationChannelDoc): Channel => ({
  id: doc._id.toString(),
  name: doc.name,
  config: channelConfigSchema.parse({ ...doc.config, type: doc.type }),
  enabled: doc.enabled,
  lastTest: doc.lastTest
    ? { at: doc.lastTest.at.toISOString(), ok: doc.lastTest.ok, error: doc.lastTest.error }
    : null,
});

export const toNotification = (doc: NotificationDoc): Notification => ({
  id: doc._id.toString(),
  kind: doc.kind,
  title: doc.title,
  message: doc.message,
  read: Boolean(doc.readAt),
  createdAt: doc.createdAt.toISOString(),
});

export function createAlertsService({ repos, queue, audit, resolveHost, now = () => new Date() }: Deps) {
  const ctx = (auth: AuthContext) => ({ workspaceId: auth.workspaceId });
  const record = (
    auth: AuthContext,
    req: Request,
    action: string,
    targetType: string,
    targetId: string,
    metadata = {},
  ) =>
    audit.record(auth.workspaceId, req, {
      actorUserId: auth.userId,
      action,
      outcome: 'success',
      targetType,
      targetId,
      metadata,
    });

  async function ruleInput(auth: AuthContext, input: SaveAlertRule) {
    const known = new Set((await repos.alerts.channels(ctx(auth))).map((c) => c._id.toString()));
    const missing = input.channelIds.filter((id) => !known.has(id));
    if (missing.length) {
      throw new ValidationError(
        [{ path: 'channelIds', message: 'Choose channels from the list' }],
        'Some channels do not exist',
      );
    }
    if (input.params.type === 'consecutive_failures' && input.params.triggerId) {
      const trigger = await repos.triggers.get(ctx(auth), input.params.triggerId);
      if (!trigger) {
        throw new ValidationError(
          [{ path: 'params.triggerId', message: 'Choose a trigger' }],
          'Unknown trigger',
        );
      }
    }
    const { type, ...params } = input.params;
    return {
      name: input.name,
      type,
      params,
      enabled: input.enabled,
      channelIds: [...new Set(input.channelIds)],
    };
  }

  async function channelInput(input: SaveChannel) {
    const { type, ...config } = input.config;
    if (input.config.type === 'webhook') {
      try {
        await assertSafeUrl(input.config.url, { allowPrivate: false, resolve: resolveHost });
      } catch (error) {
        if (!(error instanceof UnsafeUrlError)) throw error;
        throw new ValidationError(
          [{ path: 'config.url', message: error.message }],
          'This URL is not allowed',
        );
      }
    }
    return { name: input.name, type, config, enabled: input.enabled };
  }

  const loadChannel = async (auth: AuthContext, id: string) => {
    const doc = isObjectId(id) ? await repos.alerts.channel(ctx(auth), id) : null;
    if (!doc) throw new NotFoundError('Channel not found');
    return doc;
  };

  return {
    // ── Rules ──
    rules: async (auth: AuthContext) => ({ items: (await repos.alerts.rules(ctx(auth))).map(toAlertRule) }),

    async createRule(auth: AuthContext, input: SaveAlertRule, req: Request) {
      const doc = await repos.alerts.createRule(ctx(auth), await ruleInput(auth, input));
      await record(auth, req, 'alert_rule.create', 'alert_rule', doc._id.toString(), { type: doc.type });
      return toAlertRule(doc);
    },

    async updateRule(auth: AuthContext, id: string, input: SaveAlertRule, req: Request) {
      const doc = isObjectId(id)
        ? await repos.alerts.updateRule(ctx(auth), id, await ruleInput(auth, input))
        : null;
      if (!doc) throw new NotFoundError('Alert rule not found');
      await record(auth, req, 'alert_rule.update', 'alert_rule', id, {
        type: doc.type,
        enabled: doc.enabled,
      });
      return toAlertRule(doc);
    },

    async deleteRule(auth: AuthContext, id: string, req: Request) {
      if (!isObjectId(id) || !(await repos.alerts.deleteRule(ctx(auth), id))) {
        throw new NotFoundError('Alert rule not found');
      }
      await record(auth, req, 'alert_rule.delete', 'alert_rule', id);
    },

    // ── Channels ──
    channels: async (auth: AuthContext) => ({
      items: (await repos.alerts.channels(ctx(auth))).map(toChannel),
    }),

    async createChannel(auth: AuthContext, input: SaveChannel, req: Request) {
      const doc = await repos.alerts.createChannel(ctx(auth), await channelInput(input));
      await record(auth, req, 'channel.create', 'channel', doc._id.toString(), { type: doc.type });
      return toChannel(doc);
    },

    async updateChannel(auth: AuthContext, id: string, input: SaveChannel, req: Request) {
      const doc = isObjectId(id)
        ? await repos.alerts.updateChannel(ctx(auth), id, await channelInput(input))
        : null;
      if (!doc) throw new NotFoundError('Channel not found');
      await record(auth, req, 'channel.update', 'channel', id, { type: doc.type, enabled: doc.enabled });
      return toChannel(doc);
    },

    async deleteChannel(auth: AuthContext, id: string, req: Request) {
      if (!isObjectId(id) || !(await repos.alerts.deleteChannel(ctx(auth), id))) {
        throw new NotFoundError('Channel not found');
      }
      await record(auth, req, 'channel.delete', 'channel', id);
    },

    /**
     * Send a test notification (P11-04: external sends happen only when the user acts). In-app
     * tests land in the notification center at once; webhook and email tests are queued for the
     * worker, which records the outcome on the channel.
     */
    async testChannel(auth: AuthContext, id: string, req: Request): Promise<Channel> {
      const channel = await loadChannel(auth, id);
      const at = now();
      const notification = await repos.alerts.createNotification(
        ctx(auth),
        {
          ruleId: null,
          channelId: channel._id,
          channelType: channel.type,
          kind: 'test',
          title: `Test notification for "${channel.name}"`,
          message: `${auth.user.name} sent this test from TriggerX. If you can read it, the channel works.`,
        },
        at,
      );
      if (channel.type === 'in_app') {
        await repos.alerts.setChannelTest(ctx(auth), channel._id, { at, ok: true, error: null });
      } else {
        await queue.enqueue(
          notificationJob({ id: notification._id.toString(), workspaceId: auth.workspaceId }),
        );
      }
      await record(auth, req, 'channel.test', 'channel', id, { type: channel.type });
      return toChannel(await loadChannel(auth, id));
    },

    // ── Notification center ──
    async inbox(auth: AuthContext) {
      const [items, unread] = await Promise.all([
        repos.alerts.inbox(ctx(auth)),
        repos.alerts.unreadCount(ctx(auth)),
      ]);
      return { items: items.map(toNotification), unread };
    },

    async markRead(auth: AuthContext, ids: string[] | 'all') {
      await repos.alerts.markRead(ctx(auth), ids === 'all' ? 'all' : ids.filter(isObjectId), now());
      return this.inbox(auth);
    },
  };
}

export type AlertsService = ReturnType<typeof createAlertsService>;
