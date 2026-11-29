// Workflow routes (Phase 10). Editors build and run workflows; viewers read them; the SMTP setting
// is admin-only.
import {
  apiRoutes,
  emailSettingsSchema,
  firingResultSchema,
  routePattern,
  routePattern2,
  saveWorkflowSchema,
  validateWorkflowRequestSchema,
  workflowDetailSchema,
  workflowExportSchema,
  workflowListSchema,
  workflowTemplateListSchema,
  workflowTestRunSchema,
  workflowValidationSchema,
  workflowVersionSchema,
} from '@triggerx/shared';
import { z } from 'zod';
import { type AnyRoute, defineRoute, mustAuth } from '../../http/route';
import type { WorkflowsService } from './workflows.service';

const EDITORS = { roles: ['admin', 'editor'] } as const;
const ADMINS = { roles: ['admin'] } as const;
const TAG = 'Workflows';
const idParams = z.object({ id: z.string().min(1).max(64) });
const versionParams = idParams.extend({ version: z.coerce.number().int().min(1) });
const listQuery = z.object({
  search: z.string().max(100).optional(),
  archived: z.enum(['false', 'true', 'all']).default('false'),
});

export function workflowsRoutes(workflows: WorkflowsService): AnyRoute[] {
  return [
    defineRoute({
      method: 'get',
      path: apiRoutes.workflows,
      summary: 'List workflows',
      tag: TAG,
      access: 'authenticated',
      query: listQuery,
      response: { status: 200, schema: workflowListSchema },
      handler: async ({ auth, query }) => {
        const items = await workflows.list(mustAuth(auth), query);
        return { body: { items, total: items.length, page: 1, pageSize: Math.max(1, items.length) } };
      },
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.workflows,
      summary: 'Create a workflow (version 1)',
      tag: TAG,
      access: EDITORS,
      body: saveWorkflowSchema,
      response: { status: 201, schema: workflowDetailSchema },
      handler: async ({ auth, body, req }) => ({ body: await workflows.create(mustAuth(auth), body, req) }),
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.workflowValidate,
      summary: 'Check a graph without saving it (the builder shows the problems on the canvas)',
      tag: TAG,
      access: 'authenticated',
      body: validateWorkflowRequestSchema,
      response: { status: 200, schema: workflowValidationSchema },
      handler: async ({ auth, body }) => ({ body: await workflows.validate(mustAuth(auth), body) }),
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.workflowImport,
      summary: 'Create a workflow from exported JSON',
      tag: TAG,
      access: EDITORS,
      body: workflowExportSchema,
      response: { status: 201, schema: workflowDetailSchema },
      handler: async ({ auth, body, req }) => ({
        body: await workflows.importJson(mustAuth(auth), body, req),
      }),
    }),
    defineRoute({
      method: 'get',
      path: apiRoutes.workflowTemplates,
      summary: 'Starter templates',
      tag: TAG,
      access: 'authenticated',
      response: { status: 200, schema: workflowTemplateListSchema },
      handler: async () => ({ body: workflows.templates() }),
    }),
    defineRoute({
      method: 'get',
      path: routePattern(apiRoutes.workflow),
      summary: 'Get a workflow with its versions',
      tag: TAG,
      access: 'authenticated',
      params: idParams,
      response: { status: 200, schema: workflowDetailSchema },
      handler: async ({ auth, params }) => ({ body: await workflows.get(mustAuth(auth), params.id) }),
    }),
    defineRoute({
      method: 'put',
      path: routePattern(apiRoutes.workflow),
      summary: 'Save a new version of a workflow',
      tag: TAG,
      access: EDITORS,
      params: idParams,
      body: saveWorkflowSchema,
      response: { status: 200, schema: workflowDetailSchema },
      handler: async ({ auth, params, body, req }) => ({
        body: await workflows.save(mustAuth(auth), params.id, body, req),
      }),
    }),
    defineRoute({
      method: 'get',
      path: routePattern2(apiRoutes.workflowVersion, 'id', 'version'),
      summary: 'Get one version with its graph (the run view draws the version that ran)',
      tag: TAG,
      access: 'authenticated',
      params: versionParams,
      response: { status: 200, schema: workflowVersionSchema },
      handler: async ({ auth, params }) => ({
        body: await workflows.version(mustAuth(auth), params.id, params.version),
      }),
    }),
    defineRoute({
      method: 'get',
      path: routePattern(apiRoutes.workflowExport),
      summary: 'Export a workflow as JSON',
      tag: TAG,
      access: 'authenticated',
      params: idParams,
      response: { status: 200, schema: workflowExportSchema },
      handler: async ({ auth, params }) => ({ body: await workflows.exportJson(mustAuth(auth), params.id) }),
    }),
    ...(
      [
        [apiRoutes.workflowArchive, true, 'Archive a workflow'],
        [apiRoutes.workflowUnarchive, false, 'Restore an archived workflow'],
      ] as const
    ).map(([route, archived, summary]) =>
      defineRoute({
        method: 'post',
        path: routePattern(route),
        summary,
        tag: TAG,
        access: EDITORS,
        params: idParams,
        response: { status: 200, schema: workflowDetailSchema },
        handler: async ({ auth, params, req }) => ({
          body: await workflows.setArchived(mustAuth(auth), params.id, archived, req),
        }),
      }),
    ),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.workflowDuplicate),
      summary: 'Copy a workflow (its latest version) under a new name',
      tag: TAG,
      access: EDITORS,
      params: idParams,
      response: { status: 201, schema: workflowDetailSchema },
      handler: async ({ auth, params, req }) => ({
        body: await workflows.duplicate(mustAuth(auth), params.id, req),
      }),
    }),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.workflowTestRun),
      summary: 'Run the latest version now with sample input',
      tag: TAG,
      access: EDITORS,
      params: idParams,
      body: workflowTestRunSchema,
      response: { status: 201, schema: firingResultSchema },
      handler: async ({ auth, params, body, req }) => ({
        body: await workflows.testRun(mustAuth(auth), params.id, body, req),
      }),
    }),
    defineRoute({
      method: 'get',
      path: apiRoutes.emailSettings,
      summary: 'The SMTP server notify nodes send email through',
      tag: 'Settings',
      access: ADMINS,
      response: { status: 200, schema: emailSettingsSchema },
      handler: async ({ auth }) => ({ body: await workflows.getEmail(mustAuth(auth)) }),
    }),
    defineRoute({
      method: 'put',
      path: apiRoutes.emailSettings,
      summary: 'Set the SMTP server notify nodes send email through',
      tag: 'Settings',
      access: ADMINS,
      body: emailSettingsSchema,
      response: { status: 200, schema: emailSettingsSchema },
      handler: async ({ auth, body, req }) => ({ body: await workflows.setEmail(mustAuth(auth), body, req) }),
    }),
  ];
}
