import {
  apiRoutes,
  artifactSchema,
  browserNetworkSettingsSchema,
  browserTaskDetailSchema,
  browserTaskListSchema,
  browserTestRunSchema,
  createSecretSchema,
  firingResultSchema,
  importSessionProfileSchema,
  routePattern,
  saveBrowserTaskSchema,
  secretListSchema,
  secretSummarySchema,
  sessionProfileListSchema,
  sessionProfileSchema,
  updateSecretSchema,
} from '@triggerx/shared';
import { z } from 'zod';
import { type AnyRoute, defineRoute, mustAuth } from '../../http/route';
import type { BrowserTasksService } from './browser-tasks.service';
import type { VaultService } from './vault.service';

const EDITORS = { roles: ['admin', 'editor'] } as const;
const ADMINS = { roles: ['admin'] } as const;
const idParams = z.object({ id: z.string().min(1).max(64) });
const listQuery = z.object({
  search: z.string().max(100).optional(),
  archived: z.enum(['false', 'true', 'all']).default('false'),
});

export function browserRoutes(tasks: BrowserTasksService, vault: VaultService): AnyRoute[] {
  return [
    defineRoute({
      method: 'get',
      path: apiRoutes.browserTasks,
      summary: 'List browser tasks',
      tag: 'Browser tasks',
      access: 'authenticated',
      query: listQuery,
      response: { status: 200, schema: browserTaskListSchema },
      handler: async ({ auth, query }) => {
        const items = await tasks.list(mustAuth(auth), query);
        return { body: { items, total: items.length, page: 1, pageSize: Math.max(1, items.length) } };
      },
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.browserTasks,
      summary: 'Create a browser task (version 1)',
      tag: 'Browser tasks',
      access: EDITORS,
      body: saveBrowserTaskSchema,
      response: { status: 201, schema: browserTaskDetailSchema },
      handler: async ({ auth, body, req }) => ({ body: await tasks.create(mustAuth(auth), body, req) }),
    }),
    defineRoute({
      method: 'get',
      path: routePattern(apiRoutes.browserTask),
      summary: 'Get a browser task with its versions',
      tag: 'Browser tasks',
      access: 'authenticated',
      params: idParams,
      response: { status: 200, schema: browserTaskDetailSchema },
      handler: async ({ auth, params }) => ({ body: await tasks.get(mustAuth(auth), params.id) }),
    }),
    defineRoute({
      method: 'put',
      path: routePattern(apiRoutes.browserTask),
      summary: 'Save a new version of a browser task',
      tag: 'Browser tasks',
      access: EDITORS,
      params: idParams,
      body: saveBrowserTaskSchema,
      response: { status: 200, schema: browserTaskDetailSchema },
      handler: async ({ auth, params, body, req }) => ({
        body: await tasks.save(mustAuth(auth), params.id, body, req),
      }),
    }),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.browserTaskArchive),
      summary: 'Archive a browser task',
      tag: 'Browser tasks',
      access: EDITORS,
      params: idParams,
      response: { status: 200, schema: browserTaskDetailSchema },
      handler: async ({ auth, params, req }) => ({
        body: await tasks.setArchived(mustAuth(auth), params.id, true, req),
      }),
    }),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.browserTaskUnarchive),
      summary: 'Restore an archived browser task',
      tag: 'Browser tasks',
      access: EDITORS,
      params: idParams,
      response: { status: 200, schema: browserTaskDetailSchema },
      handler: async ({ auth, params, req }) => ({
        body: await tasks.setArchived(mustAuth(auth), params.id, false, req),
      }),
    }),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.browserTaskTestRun),
      summary: 'Test-run the latest version (optionally up to step N) on a worker',
      tag: 'Browser tasks',
      access: EDITORS,
      params: idParams,
      body: browserTestRunSchema,
      response: { status: 201, schema: firingResultSchema },
      handler: async ({ auth, params, body, req }) => ({
        body: await tasks.testRun(mustAuth(auth), params.id, body, req),
      }),
    }),
    defineRoute({
      method: 'get',
      path: apiRoutes.secrets,
      summary: 'List secrets (names only; values are never returned)',
      tag: 'Secrets',
      access: 'authenticated',
      response: { status: 200, schema: secretListSchema },
      handler: async ({ auth }) => ({ body: await vault.listSecrets(mustAuth(auth)) }),
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.secrets,
      summary: 'Add a secret',
      tag: 'Secrets',
      access: EDITORS,
      body: createSecretSchema,
      response: { status: 201, schema: secretSummarySchema },
      handler: async ({ auth, body, req }) => ({ body: await vault.createSecret(mustAuth(auth), body, req) }),
    }),
    defineRoute({
      method: 'patch',
      path: routePattern(apiRoutes.secret),
      summary: 'Replace a secret value or change its note',
      tag: 'Secrets',
      access: EDITORS,
      params: idParams,
      body: updateSecretSchema,
      response: { status: 200, schema: secretSummarySchema },
      handler: async ({ auth, params, body, req }) => ({
        body: await vault.updateSecret(mustAuth(auth), params.id, body, req),
      }),
    }),
    defineRoute({
      method: 'delete',
      path: routePattern(apiRoutes.secret),
      summary: 'Delete a secret',
      tag: 'Secrets',
      access: EDITORS,
      params: idParams,
      response: { status: 204 },
      handler: async ({ auth, params, req }) => {
        await vault.deleteSecret(mustAuth(auth), params.id, req);
      },
    }),
    defineRoute({
      method: 'get',
      path: apiRoutes.browserSessions,
      summary: 'List saved browser sessions (cookies are never returned)',
      tag: 'Browser sessions',
      access: 'authenticated',
      response: { status: 200, schema: sessionProfileListSchema },
      handler: async ({ auth }) => ({ body: await vault.listSessions(mustAuth(auth)) }),
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.browserSessions,
      summary: 'Import a Playwright storage state as a session profile',
      tag: 'Browser sessions',
      access: EDITORS,
      body: importSessionProfileSchema,
      response: { status: 201, schema: sessionProfileSchema },
      handler: async ({ auth, body, req }) => ({
        body: await vault.importSession(mustAuth(auth), body, req),
      }),
    }),
    defineRoute({
      method: 'delete',
      path: routePattern(apiRoutes.browserSession),
      summary: 'Delete a session profile',
      tag: 'Browser sessions',
      access: EDITORS,
      params: idParams,
      response: { status: 204 },
      handler: async ({ auth, params, req }) => {
        await vault.deleteSession(mustAuth(auth), params.id, req);
      },
    }),
    defineRoute({
      method: 'get',
      path: routePattern(apiRoutes.artifact),
      summary: 'Download a run file (screenshot, HTML, data)',
      tag: 'Runs',
      access: 'authenticated',
      params: idParams,
      response: { status: 200, schema: artifactSchema.optional(), description: 'The file' },
      handler: async ({ auth, params, res }) => {
        const { doc, data } = await vault.artifact(mustAuth(auth), params.id);
        res.setHeader('Content-Type', doc.contentType);
        res.setHeader('Content-Length', String(data.length));
        res.setHeader('Cache-Control', 'private, max-age=3600');
        // Screenshots are shown in the dashboard (another origin); HTML is downloaded, never rendered.
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        res.setHeader(
          'Content-Disposition',
          `${doc.kind === 'screenshot' ? 'inline' : 'attachment'}; filename="${doc._id.toString()}.${doc.kind === 'screenshot' ? 'png' : 'html'}"`,
        );
        res.status(200).end(data);
      },
    }),
    defineRoute({
      method: 'get',
      path: apiRoutes.networkSettings,
      summary: 'Private hosts browser tasks may open',
      tag: 'Settings',
      access: 'authenticated',
      response: { status: 200, schema: browserNetworkSettingsSchema },
      handler: async ({ auth }) => ({ body: await vault.getNetwork(mustAuth(auth)) }),
    }),
    defineRoute({
      method: 'put',
      path: apiRoutes.networkSettings,
      summary: 'Set the private hosts browser tasks may open',
      tag: 'Settings',
      access: ADMINS,
      body: browserNetworkSettingsSchema,
      response: { status: 200, schema: browserNetworkSettingsSchema },
      handler: async ({ auth, body, req }) => ({ body: await vault.setNetwork(mustAuth(auth), body, req) }),
    }),
  ];
}
