// Monitoring (P11-01), alerts and notifications (P11-03/04) and the audit log (P11-05). Everyone
// can see the dashboards and the notification center; admins manage alert rules and channels
// (channels point at external systems) and read the audit log.
import {
  alertRuleListSchema,
  alertRuleSchema,
  apiRoutes,
  auditPageSchema,
  auditQuerySchema,
  channelListSchema,
  channelSchema,
  dashboardSummarySchema,
  markNotificationsReadSchema,
  monitoringOverviewSchema,
  monitoringRangeSchema,
  notificationListSchema,
  routePattern,
  saveAlertRuleSchema,
  saveChannelSchema,
} from '@triggerx/shared';
import { z } from 'zod';
import { type AnyRoute, defineRoute, mustAuth } from '../../http/route';
import type { AlertsService } from './alerts.service';
import type { AuditLogService } from './audit-log.service';
import type { MonitoringService } from './monitoring.service';

const ADMIN = { roles: ['admin'] } as const;
const idParams = z.object({ id: z.string().min(1).max(64) });
const rangeQuery = z.object({ range: monitoringRangeSchema.default('24h') });
const exportQuery = auditQuerySchema.omit({ page: true, pageSize: true });

export function monitoringRoutes(
  monitoring: MonitoringService,
  alerts: AlertsService,
  auditLog: AuditLogService,
): AnyRoute[] {
  return [
    defineRoute({
      method: 'get',
      path: apiRoutes.dashboard,
      summary: 'Dashboard summary: the last 24 hours, recent runs and upcoming fires',
      tag: 'Monitoring',
      access: 'authenticated',
      response: { status: 200, schema: dashboardSummarySchema },
      handler: async ({ auth }) => ({ body: await monitoring.dashboard(mustAuth(auth)) }),
    }),
    defineRoute({
      method: 'get',
      path: apiRoutes.monitoring,
      summary: 'Runs, cost, queue, workers and scheduler for a time range',
      tag: 'Monitoring',
      access: 'authenticated',
      query: rangeQuery,
      response: { status: 200, schema: monitoringOverviewSchema },
      handler: async ({ query, auth }) => ({ body: await monitoring.overview(mustAuth(auth), query.range) }),
    }),

    // ── Alert rules ──
    defineRoute({
      method: 'get',
      path: apiRoutes.alertRules,
      summary: 'Alert rules and their current state',
      tag: 'Alerts',
      access: 'authenticated',
      response: { status: 200, schema: alertRuleListSchema },
      handler: async ({ auth }) => ({ body: await alerts.rules(mustAuth(auth)) }),
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.alertRules,
      summary: 'Create an alert rule',
      tag: 'Alerts',
      access: ADMIN,
      body: saveAlertRuleSchema,
      response: { status: 201, schema: alertRuleSchema },
      handler: async ({ body, auth, req }) => ({ body: await alerts.createRule(mustAuth(auth), body, req) }),
    }),
    defineRoute({
      method: 'put',
      path: routePattern(apiRoutes.alertRule),
      summary: 'Change an alert rule',
      tag: 'Alerts',
      access: ADMIN,
      params: idParams,
      body: saveAlertRuleSchema,
      response: { status: 200, schema: alertRuleSchema },
      handler: async ({ params, body, auth, req }) => ({
        body: await alerts.updateRule(mustAuth(auth), params.id, body, req),
      }),
    }),
    defineRoute({
      method: 'delete',
      path: routePattern(apiRoutes.alertRule),
      summary: 'Delete an alert rule',
      tag: 'Alerts',
      access: ADMIN,
      params: idParams,
      response: { status: 204 },
      handler: async ({ params, auth, req }) => {
        await alerts.deleteRule(mustAuth(auth), params.id, req);
      },
    }),

    // ── Channels ──
    defineRoute({
      method: 'get',
      path: apiRoutes.alertChannels,
      summary: 'Notification channels',
      tag: 'Alerts',
      access: ADMIN,
      response: { status: 200, schema: channelListSchema },
      handler: async ({ auth }) => ({ body: await alerts.channels(mustAuth(auth)) }),
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.alertChannels,
      summary: 'Add a notification channel',
      tag: 'Alerts',
      access: ADMIN,
      body: saveChannelSchema,
      response: { status: 201, schema: channelSchema },
      handler: async ({ body, auth, req }) => ({
        body: await alerts.createChannel(mustAuth(auth), body, req),
      }),
    }),
    defineRoute({
      method: 'put',
      path: routePattern(apiRoutes.alertChannel),
      summary: 'Change a notification channel',
      tag: 'Alerts',
      access: ADMIN,
      params: idParams,
      body: saveChannelSchema,
      response: { status: 200, schema: channelSchema },
      handler: async ({ params, body, auth, req }) => ({
        body: await alerts.updateChannel(mustAuth(auth), params.id, body, req),
      }),
    }),
    defineRoute({
      method: 'delete',
      path: routePattern(apiRoutes.alertChannel),
      summary: 'Delete a notification channel (rules stop using it)',
      tag: 'Alerts',
      access: ADMIN,
      params: idParams,
      response: { status: 204 },
      handler: async ({ params, auth, req }) => {
        await alerts.deleteChannel(mustAuth(auth), params.id, req);
      },
    }),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.alertChannelTest),
      summary: 'Send a test notification through a channel',
      tag: 'Alerts',
      access: ADMIN,
      params: idParams,
      response: { status: 200, schema: channelSchema },
      handler: async ({ params, auth, req }) => ({
        body: await alerts.testChannel(mustAuth(auth), params.id, req),
      }),
    }),

    // ── Notification center ──
    defineRoute({
      method: 'get',
      path: apiRoutes.notifications,
      summary: 'In-app notifications, newest first',
      tag: 'Alerts',
      access: 'authenticated',
      response: { status: 200, schema: notificationListSchema },
      handler: async ({ auth }) => ({ body: await alerts.inbox(mustAuth(auth)) }),
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.notificationsRead,
      summary: 'Mark notifications as read',
      tag: 'Alerts',
      access: 'authenticated',
      body: markNotificationsReadSchema,
      response: { status: 200, schema: notificationListSchema },
      handler: async ({ body, auth }) => ({ body: await alerts.markRead(mustAuth(auth), body.ids) }),
    }),

    // ── Audit log ──
    defineRoute({
      method: 'get',
      path: apiRoutes.audit,
      summary: 'Audit log, newest first, with filters',
      tag: 'Audit',
      access: ADMIN,
      query: auditQuerySchema,
      response: { status: 200, schema: auditPageSchema },
      handler: async ({ query, auth }) => ({ body: await auditLog.page(mustAuth(auth), query) }),
    }),
    defineRoute({
      method: 'get',
      path: apiRoutes.auditExport,
      summary: 'Export the filtered audit log as CSV',
      tag: 'Audit',
      access: ADMIN,
      query: exportQuery,
      response: { status: 200, description: 'text/csv' },
      handler: async ({ query, auth, res }) => {
        await auditLog.exportCsv(mustAuth(auth), query, res);
      },
    }),
  ];
}
