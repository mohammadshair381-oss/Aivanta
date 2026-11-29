import {
  apiRoutes,
  firingResultSchema,
  rotateWebhookSchema,
  routePattern,
  runDetailSchema,
  runListQuerySchema,
  runListSchema,
  runNowRequestSchema,
  schedulePreviewRequestSchema,
  schedulePreviewSchema,
  schedulerStatusSchema,
  setTriggerEnabledSchema,
  triggerDetailSchema,
  triggerInputSchema,
  triggerListQuerySchema,
  triggerListSchema,
  upcomingFiresSchema,
  upcomingQuerySchema,
  webhookCredentialsSchema,
} from '@triggerx/shared';
import { z } from 'zod';
import { type AnyRoute, defineRoute, mustAuth } from '../../http/route';
import type { RunEvents } from './run-events';
import type { RunsService } from './runs.service';
import type { TriggersService } from './triggers.service';

const EDITORS = { roles: ['admin', 'editor'] } as const;
const idParams = z.object({ id: z.string().min(1).max(64) });

export function triggersRoutes(triggers: TriggersService, runs: RunsService, events: RunEvents): AnyRoute[] {
  return [
    defineRoute({
      method: 'get',
      path: apiRoutes.triggers,
      summary: 'List triggers (search, type and enabled filters)',
      tag: 'Triggers',
      access: 'authenticated',
      query: triggerListQuerySchema,
      response: { status: 200, schema: triggerListSchema },
      handler: async ({ auth, query }) => {
        const { items, total } = await triggers.list(mustAuth(auth), query);
        return { body: { items, total, page: query.page, pageSize: query.pageSize } };
      },
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.triggers,
      summary: 'Create a trigger',
      tag: 'Triggers',
      access: EDITORS,
      body: triggerInputSchema,
      response: { status: 201, schema: triggerDetailSchema },
      handler: async ({ auth, body, req }) => ({ body: await triggers.create(mustAuth(auth), body, req) }),
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.triggerSchedulePreview,
      summary: 'Describe a schedule and list its next 10 fire times (nothing is saved)',
      tag: 'Triggers',
      access: 'authenticated',
      body: schedulePreviewRequestSchema,
      response: { status: 200, schema: schedulePreviewSchema },
      handler: async ({ body }) => ({ body: triggers.schedulePreview(body.schedule) }),
    }),
    defineRoute({
      method: 'get',
      path: apiRoutes.triggerUpcoming,
      summary: 'Schedule slots in the next days across all triggers',
      tag: 'Triggers',
      access: 'authenticated',
      query: upcomingQuerySchema,
      response: { status: 200, schema: upcomingFiresSchema },
      handler: async ({ auth, query }) => ({ body: await triggers.upcoming(mustAuth(auth), query.days) }),
    }),
    defineRoute({
      method: 'get',
      path: apiRoutes.schedulerStatus,
      summary: "The scheduler's last reported state (leader, last tick, lag)",
      tag: 'Triggers',
      access: 'authenticated',
      response: { status: 200, schema: schedulerStatusSchema },
      handler: async () => ({ body: await triggers.schedulerStatus() }),
    }),
    defineRoute({
      method: 'get',
      path: routePattern(apiRoutes.trigger),
      summary: 'Get a trigger with its recent runs',
      tag: 'Triggers',
      access: 'authenticated',
      params: idParams,
      response: { status: 200, schema: triggerDetailSchema },
      handler: async ({ auth, params }) => ({ body: await triggers.get(mustAuth(auth), params.id) }),
    }),
    defineRoute({
      method: 'put',
      path: routePattern(apiRoutes.trigger),
      summary: 'Replace a trigger’s configuration (the type cannot change)',
      tag: 'Triggers',
      access: EDITORS,
      params: idParams,
      body: triggerInputSchema,
      response: { status: 200, schema: triggerDetailSchema },
      handler: async ({ auth, params, body, req }) => ({
        body: await triggers.update(mustAuth(auth), params.id, body, req),
      }),
    }),
    defineRoute({
      method: 'delete',
      path: routePattern(apiRoutes.trigger),
      summary: 'Delete a trigger (its runs are kept)',
      tag: 'Triggers',
      access: EDITORS,
      params: idParams,
      response: { status: 204 },
      handler: async ({ auth, params, req }) => {
        await triggers.remove(mustAuth(auth), params.id, req);
      },
    }),
    defineRoute({
      method: 'put',
      path: routePattern(apiRoutes.triggerEnabled),
      summary: 'Enable or disable a trigger',
      tag: 'Triggers',
      access: EDITORS,
      params: idParams,
      body: setTriggerEnabledSchema,
      response: { status: 200, schema: triggerDetailSchema },
      handler: async ({ auth, params, body, req }) => ({
        body: await triggers.setEnabled(mustAuth(auth), params.id, body.enabled, req),
      }),
    }),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.triggerDuplicate),
      summary: 'Duplicate a trigger (the copy starts disabled)',
      tag: 'Triggers',
      access: EDITORS,
      params: idParams,
      response: { status: 201, schema: triggerDetailSchema },
      handler: async ({ auth, params, req }) => ({
        body: await triggers.duplicate(mustAuth(auth), params.id, req),
      }),
    }),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.triggerRun),
      summary: 'Run now: create a queued run, optionally with input overrides',
      tag: 'Triggers',
      access: EDITORS,
      params: idParams,
      body: runNowRequestSchema,
      response: { status: 201, schema: firingResultSchema },
      handler: async ({ auth, params, body, req }) => {
        const result = await triggers.runNow(mustAuth(auth), params.id, body, req);
        return { status: result.duplicate ? 200 : 201, body: result };
      },
    }),
    defineRoute({
      method: 'get',
      path: routePattern(apiRoutes.triggerWebhook),
      summary: 'Webhook URL and signing secret',
      tag: 'Triggers',
      access: EDITORS,
      params: idParams,
      response: { status: 200, schema: webhookCredentialsSchema },
      handler: async ({ auth, params }) => ({
        body: await triggers.webhookCredentials(mustAuth(auth), params.id),
      }),
    }),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.triggerWebhookRotate),
      summary: 'Issue a new webhook URL or signing secret (the old one stops working)',
      tag: 'Triggers',
      access: EDITORS,
      params: idParams,
      body: rotateWebhookSchema,
      response: { status: 200, schema: webhookCredentialsSchema },
      handler: async ({ auth, params, body, req }) => ({
        body: await triggers.rotateWebhook(mustAuth(auth), params.id, body.part, req),
      }),
    }),
    defineRoute({
      method: 'get',
      path: apiRoutes.runsStream,
      summary: 'Server-sent events: a run of the workspace changed',
      tag: 'Runs',
      access: 'authenticated',
      response: { status: 200, description: 'text/event-stream of `run` events' },
      handler: async ({ auth, res }) => {
        events.stream(res, { workspaceId: mustAuth(auth).workspaceId });
      },
    }),
    defineRoute({
      method: 'get',
      path: routePattern(apiRoutes.runStream),
      summary: 'Server-sent events for one run',
      tag: 'Runs',
      access: 'authenticated',
      params: idParams,
      response: { status: 200, description: 'text/event-stream of `run` events' },
      handler: async ({ auth, params, res }) => {
        await runs.get(mustAuth(auth), params.id);
        events.stream(res, { workspaceId: mustAuth(auth).workspaceId, runId: params.id });
      },
    }),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.runCancel),
      summary: 'Cancel a run (queued: at once; running: within seconds)',
      tag: 'Runs',
      access: EDITORS,
      params: idParams,
      response: { status: 200, schema: runDetailSchema },
      handler: async ({ auth, params, req }) => ({ body: await runs.cancel(mustAuth(auth), params.id, req) }),
    }),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.runRerun),
      summary: 'Run the same target again with the same input',
      tag: 'Runs',
      access: EDITORS,
      params: idParams,
      response: { status: 201, schema: runDetailSchema },
      handler: async ({ auth, params, req }) => ({ body: await runs.rerun(mustAuth(auth), params.id, req) }),
    }),
    defineRoute({
      method: 'get',
      path: apiRoutes.runs,
      summary: 'List runs (status and trigger filters)',
      tag: 'Runs',
      access: 'authenticated',
      query: runListQuerySchema,
      response: { status: 200, schema: runListSchema },
      handler: async ({ auth, query }) => {
        const { items, total } = await runs.list(mustAuth(auth), query);
        return { body: { items, total, page: query.page, pageSize: query.pageSize } };
      },
    }),
    defineRoute({
      method: 'get',
      path: routePattern(apiRoutes.run),
      summary: 'Get a run',
      tag: 'Runs',
      access: 'authenticated',
      params: idParams,
      response: { status: 200, schema: runDetailSchema },
      handler: async ({ auth, params }) => ({ body: await runs.get(mustAuth(auth), params.id) }),
    }),
  ];
}
