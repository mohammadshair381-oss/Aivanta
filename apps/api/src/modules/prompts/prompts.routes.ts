import {
  apiRoutes,
  createPromptSchema,
  playgroundRequestSchema,
  playgroundRunListSchema,
  playgroundRunSchema,
  promptDetailSchema,
  promptExportFileSchema,
  promptExportQuerySchema,
  promptImportResultSchema,
  promptListQuerySchema,
  promptListSchema,
  promptTagsSchema,
  promptVersionParamsSchema,
  promptVersionSchema,
  renderPreviewRequestSchema,
  renderPreviewSchema,
  restorePromptVersionSchema,
  routePattern,
  routePattern2,
  savePromptVersionSchema,
} from '@triggerx/shared';
import { z } from 'zod';
import { type AnyRoute, defineRoute, mustAuth } from '../../http/route';
import type { PlaygroundService } from './playground.service';
import type { PromptsService } from './prompts.service';
import type { PromptTransferService } from './transfer.service';

const EDITORS = { roles: ['admin', 'editor'] } as const;
const idParams = z.object({ id: z.string().min(1).max(64) });

/** Static paths (tags, preview, export, import) are registered before `/:id`. */
export function promptsRoutes(
  prompts: PromptsService,
  playground: PlaygroundService,
  transfer: PromptTransferService,
): AnyRoute[] {
  return [
    defineRoute({
      method: 'get',
      path: apiRoutes.prompts,
      summary: 'List prompts (search, tag filter, archived filter, sort)',
      tag: 'Prompts',
      access: 'authenticated',
      query: promptListQuerySchema,
      response: { status: 200, schema: promptListSchema },
      handler: async ({ auth, query }) => {
        const { items, total } = await prompts.list(mustAuth(auth), query);
        return { body: { items, total, page: query.page, pageSize: query.pageSize } };
      },
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.prompts,
      summary: 'Create a prompt (version 1)',
      tag: 'Prompts',
      access: EDITORS,
      body: createPromptSchema,
      response: { status: 201, schema: promptDetailSchema },
      handler: async ({ auth, body, req }) => ({ body: await prompts.create(mustAuth(auth), body, req) }),
    }),
    defineRoute({
      method: 'get',
      path: apiRoutes.promptTags,
      summary: 'Tags used by non-archived prompts',
      tag: 'Prompts',
      access: 'authenticated',
      response: { status: 200, schema: promptTagsSchema },
      handler: async ({ auth }) => ({ body: { tags: await prompts.tags(mustAuth(auth)) } }),
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.promptPreview,
      summary: 'Render a template with sample values, without calling AI',
      tag: 'Prompts',
      access: 'authenticated',
      body: renderPreviewRequestSchema,
      response: { status: 200, schema: renderPreviewSchema },
      handler: async ({ body }) => ({ body: playground.preview(body) }),
    }),
    defineRoute({
      method: 'get',
      path: apiRoutes.promptExport,
      summary: 'Export prompts as a JSON file (?ids=a,b; default: all non-archived)',
      tag: 'Prompts',
      access: 'authenticated',
      query: promptExportQuerySchema,
      response: { status: 200, schema: promptExportFileSchema },
      handler: async ({ auth, query, res }) => {
        const file = await transfer.export(mustAuth(auth), query.ids);
        const stamp = file.exportedAt.slice(0, 10);
        res.setHeader('Content-Disposition', `attachment; filename="triggerx-prompts-${stamp}.json"`);
        return { body: file };
      },
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.promptImport,
      summary: 'Import prompts from an export file',
      tag: 'Prompts',
      access: EDITORS,
      body: promptExportFileSchema,
      response: { status: 201, schema: promptImportResultSchema },
      handler: async ({ auth, body, req }) => ({ body: await transfer.import(mustAuth(auth), body, req) }),
    }),
    defineRoute({
      method: 'get',
      path: routePattern(apiRoutes.prompt),
      summary: 'Get a prompt with its version history',
      tag: 'Prompts',
      access: 'authenticated',
      params: idParams,
      response: { status: 200, schema: promptDetailSchema },
      handler: async ({ auth, params }) => ({ body: await prompts.get(mustAuth(auth), params.id) }),
    }),
    defineRoute({
      method: 'put',
      path: routePattern(apiRoutes.prompt),
      summary: 'Save a new version (409 if baseVersion is not the latest)',
      tag: 'Prompts',
      access: EDITORS,
      params: idParams,
      body: savePromptVersionSchema,
      response: { status: 200, schema: promptDetailSchema },
      handler: async ({ auth, params, body, req }) => ({
        body: await prompts.save(mustAuth(auth), params.id, body, req),
      }),
    }),
    defineRoute({
      method: 'get',
      path: routePattern2(apiRoutes.promptVersion, 'id', 'version'),
      summary: 'Get one version with its full snapshot',
      tag: 'Prompts',
      access: 'authenticated',
      params: promptVersionParamsSchema,
      response: { status: 200, schema: promptVersionSchema },
      handler: async ({ auth, params }) => ({
        body: await prompts.getVersion(mustAuth(auth), params.id, params.version),
      }),
    }),
    defineRoute({
      method: 'post',
      path: routePattern2(apiRoutes.promptRestore, 'id', 'version'),
      summary: 'Restore a version (creates a new version with its content)',
      tag: 'Prompts',
      access: EDITORS,
      params: promptVersionParamsSchema,
      body: restorePromptVersionSchema,
      response: { status: 200, schema: promptDetailSchema },
      handler: async ({ auth, params, body, req }) => ({
        body: await prompts.restore(mustAuth(auth), params.id, params.version, body, req),
      }),
    }),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.promptArchive),
      summary: 'Archive a prompt (soft delete)',
      tag: 'Prompts',
      access: EDITORS,
      params: idParams,
      response: { status: 200, schema: promptDetailSchema },
      handler: async ({ auth, params, req }) => ({
        body: await prompts.setArchived(mustAuth(auth), params.id, true, req),
      }),
    }),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.promptUnarchive),
      summary: 'Restore an archived prompt',
      tag: 'Prompts',
      access: EDITORS,
      params: idParams,
      response: { status: 200, schema: promptDetailSchema },
      handler: async ({ auth, params, req }) => ({
        body: await prompts.setArchived(mustAuth(auth), params.id, false, req),
      }),
    }),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.promptDuplicate),
      summary: 'Duplicate a prompt (the copy starts at version 1)',
      tag: 'Prompts',
      access: EDITORS,
      params: idParams,
      response: { status: 201, schema: promptDetailSchema },
      handler: async ({ auth, params, req }) => ({
        body: await prompts.duplicate(mustAuth(auth), params.id, req),
      }),
    }),
    defineRoute({
      method: 'get',
      path: routePattern(apiRoutes.promptPlayground),
      summary: 'The last 20 playground runs of a prompt',
      tag: 'Prompts',
      access: 'authenticated',
      params: idParams,
      response: { status: 200, schema: playgroundRunListSchema },
      handler: async ({ auth, params }) => ({
        body: { items: await playground.history(mustAuth(auth), params.id) },
      }),
    }),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.promptPlayground),
      summary:
        'Run the editor content on its connection (60 s timeout); provider errors are part of the result',
      tag: 'Prompts',
      access: EDITORS,
      params: idParams,
      body: playgroundRequestSchema,
      rateLimit: 'providerCalls',
      response: { status: 201, schema: playgroundRunSchema },
      handler: async ({ auth, params, body }) => ({
        body: await playground.run(mustAuth(auth), params.id, body),
      }),
    }),
  ];
}
