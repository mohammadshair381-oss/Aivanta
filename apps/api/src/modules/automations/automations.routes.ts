import {
  apiRoutes,
  approveSocialPostSchema,
  automationActionSchema,
  automationDetailSchema,
  automationInputSchema,
  automationListSchema,
  createPublishingAccountSchema,
  firingResultSchema,
  publishingAccountCheckSchema,
  publishingAccountListSchema,
  publishingAccountSchema,
  rejectSocialPostSchema,
  resolveSocialPostSchema,
  routePattern,
  shareSocialPostSchema,
  socialPostListQuerySchema,
  socialPostListSchema,
  socialPostSchema,
  updatePublishingAccountSchema,
} from '@aivanta/shared';
import { z } from 'zod';
import { type AnyRoute, defineRoute, mustAuth } from '../../http/route';
import type { AutomationsService } from './automations.service';
import type { PublishingAccountsService } from './publishing-accounts.service';

const EDITORS = { roles: ['admin', 'editor'] } as const;
const ADMINS = { roles: ['admin'] } as const;
const idParams = z.object({ id: z.string().min(1).max(64) });
const TAG = 'Automations';

export function automationsRoutes(
  automations: AutomationsService,
  accounts: PublishingAccountsService,
): AnyRoute[] {
  return [
    defineRoute({
      method: 'get',
      path: apiRoutes.automations,
      summary: 'List publishing automations with their schedule, next run and totals',
      tag: TAG,
      access: 'authenticated',
      response: { status: 200, schema: automationListSchema },
      handler: async ({ auth }) => ({ body: await automations.list(mustAuth(auth)) }),
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.automations,
      summary: 'Create an automation (a draft, or started right away with activate: true)',
      tag: TAG,
      access: EDITORS,
      body: automationInputSchema,
      response: { status: 201, schema: automationDetailSchema },
      handler: async ({ auth, body, req }) => ({ body: await automations.create(mustAuth(auth), body, req) }),
    }),
    defineRoute({
      method: 'get',
      path: routePattern(apiRoutes.automation),
      summary: 'Get an automation',
      tag: TAG,
      access: 'authenticated',
      params: idParams,
      response: { status: 200, schema: automationDetailSchema },
      handler: async ({ auth, params }) => ({ body: await automations.get(mustAuth(auth), params.id) }),
    }),
    defineRoute({
      method: 'put',
      path: routePattern(apiRoutes.automation),
      summary: 'Change an automation’s content source, schedule or settings in place',
      tag: TAG,
      access: EDITORS,
      params: idParams,
      body: automationInputSchema,
      response: { status: 200, schema: automationDetailSchema },
      handler: async ({ auth, params, body, req }) => ({
        body: await automations.update(mustAuth(auth), params.id, body, req),
      }),
    }),
    defineRoute({
      method: 'delete',
      path: routePattern(apiRoutes.automation),
      summary: 'Delete an automation (its post history is kept)',
      tag: TAG,
      access: EDITORS,
      params: idParams,
      response: { status: 204 },
      handler: async ({ auth, params, req }) => {
        await automations.remove(mustAuth(auth), params.id, req);
      },
    }),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.automationStatus),
      summary: 'Start, pause, stop or resume an automation',
      tag: TAG,
      access: EDITORS,
      params: idParams,
      body: automationActionSchema,
      response: { status: 200, schema: automationDetailSchema },
      handler: async ({ auth, params, body, req }) => ({
        body: await automations.setStatus(mustAuth(auth), params.id, body.action, req),
      }),
    }),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.automationRun),
      summary: 'Write and publish one post now, outside the schedule',
      tag: TAG,
      access: EDITORS,
      params: idParams,
      response: { status: 201, schema: firingResultSchema },
      handler: async ({ auth, params, req }) => ({
        body: await automations.runNow(mustAuth(auth), params.id, req),
      }),
    }),
    defineRoute({
      method: 'get',
      path: routePattern(apiRoutes.automationExecutions),
      summary: 'The posts of an automation, newest first',
      tag: TAG,
      access: 'authenticated',
      params: idParams,
      query: socialPostListQuerySchema,
      response: { status: 200, schema: socialPostListSchema },
      handler: async ({ auth, params, query }) => {
        const { items, total } = await automations.executions(mustAuth(auth), params.id, query);
        return { body: { items, total, page: query.page, pageSize: query.pageSize } };
      },
    }),
    defineRoute({
      method: 'get',
      path: routePattern(apiRoutes.socialPost),
      summary: 'Get one post (execution)',
      tag: TAG,
      access: 'authenticated',
      params: idParams,
      response: { status: 200, schema: socialPostSchema },
      handler: async ({ auth, params }) => ({ body: await automations.getPost(mustAuth(auth), params.id) }),
    }),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.socialPostApprove),
      summary: 'Approve a post that is waiting for approval (optionally with edits) and publish it',
      tag: TAG,
      access: EDITORS,
      params: idParams,
      body: approveSocialPostSchema,
      response: { status: 200, schema: socialPostSchema },
      handler: async ({ auth, params, body, req }) => ({
        body: await automations.approve(mustAuth(auth), params.id, body, req),
      }),
    }),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.socialPostReject),
      summary: 'Reject a post that is waiting for approval (it is not published)',
      tag: TAG,
      access: EDITORS,
      params: idParams,
      body: rejectSocialPostSchema,
      response: { status: 200, schema: socialPostSchema },
      handler: async ({ auth, params, body, req }) => ({
        body: await automations.reject(mustAuth(auth), params.id, body, req),
      }),
    }),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.socialPostResolve),
      summary: 'Settle a post whose publication could not be confirmed',
      tag: TAG,
      access: EDITORS,
      params: idParams,
      body: resolveSocialPostSchema,
      response: { status: 200, schema: socialPostSchema },
      handler: async ({ auth, params, body, req }) => ({
        body: await automations.resolve(mustAuth(auth), params.id, body, req),
      }),
    }),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.socialPostShare),
      summary: 'Tick or untick a group on a post’s manual sharing checklist',
      tag: TAG,
      access: EDITORS,
      params: idParams,
      body: shareSocialPostSchema,
      response: { status: 200, schema: socialPostSchema },
      handler: async ({ auth, params, body }) => ({
        body: await automations.share(mustAuth(auth), params.id, body),
      }),
    }),
    defineRoute({
      method: 'get',
      path: apiRoutes.publishingAccounts,
      summary: 'List publishing accounts (tokens are never returned)',
      tag: TAG,
      access: 'authenticated',
      response: { status: 200, schema: publishingAccountListSchema },
      handler: async ({ auth }) => ({ body: await accounts.list(mustAuth(auth)) }),
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.publishingAccounts,
      summary: 'Connect a Facebook Page with its access token',
      tag: TAG,
      access: ADMINS,
      body: createPublishingAccountSchema,
      response: { status: 201, schema: publishingAccountSchema },
      handler: async ({ auth, body, req }) => ({ body: await accounts.create(mustAuth(auth), body, req) }),
    }),
    defineRoute({
      method: 'put',
      path: routePattern(apiRoutes.publishingAccount),
      summary: 'Change a publishing account (leave the token out to keep it)',
      tag: TAG,
      access: ADMINS,
      params: idParams,
      body: updatePublishingAccountSchema,
      response: { status: 200, schema: publishingAccountSchema },
      handler: async ({ auth, params, body, req }) => ({
        body: await accounts.update(mustAuth(auth), params.id, body, req),
      }),
    }),
    defineRoute({
      method: 'delete',
      path: routePattern(apiRoutes.publishingAccount),
      summary: 'Remove a publishing account that no automation uses',
      tag: TAG,
      access: ADMINS,
      params: idParams,
      response: { status: 204 },
      handler: async ({ auth, params, req }) => {
        await accounts.remove(mustAuth(auth), params.id, req);
      },
    }),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.publishingAccountCheck),
      summary: 'Check that the stored token can reach the Page',
      tag: TAG,
      access: ADMINS,
      params: idParams,
      response: { status: 200, schema: publishingAccountCheckSchema },
      handler: async ({ auth, params, req }) => ({
        body: await accounts.check(mustAuth(auth), params.id, req),
      }),
    }),
  ];
}
