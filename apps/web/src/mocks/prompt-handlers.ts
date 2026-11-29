// Mock-mode emulation of the prompt endpoints (Phase 5). Preview uses the real template engine, so
// mock mode renders exactly like the API; the playground answers with canned output.
import { analyzeVariables, renderPrompt } from '@triggerx/core/template';
import {
  PROMPT_EXPORT_FORMAT,
  PROMPT_EXPORT_SCHEMA_VERSION,
  type PlaygroundRun,
  type PromptDetail,
  type PromptSnapshot,
  type PromptVersion,
  apiRoutes,
  createPromptSchema,
  playgroundRequestSchema,
  promptExportFileSchema,
  promptListQuerySchema,
  renderPreviewRequestSchema,
  restorePromptVersionSchema,
  routePattern,
  routePattern2,
  savePromptVersionSchema,
} from '@triggerx/shared';
import { http, HttpResponse, type HttpHandler } from 'msw';
import type { MockFixtures } from './fixtures';
import { errorResponse, validationError } from './responses';

export interface PromptHandlerContext {
  data: MockFixtures;
  at: (path: string) => string;
  wait: () => Promise<unknown>;
  scenario: () => 'error' | 'empty' | 'slow' | null;
  currentUserName: () => string;
}

const snapshotOf = (p: PromptDetail): PromptSnapshot => ({
  name: p.name,
  description: p.description,
  tags: p.tags,
  systemPrompt: p.systemPrompt,
  template: p.template,
  variables: p.variables,
  settings: p.settings,
});

const summaryOf = ({
  systemPrompt: _s,
  template: _t,
  variables: _v,
  settings: _st,
  versions: _ve,
  createdAt: _c,
  ...summary
}: PromptDetail) => summary;

export function promptHandlers({
  data,
  at,
  wait,
  scenario,
  currentUserName,
}: PromptHandlerContext): HttpHandler[] {
  // Older fixture versions differ from the current one only by a revision line in the template.
  const versions = new Map<string, PromptVersion[]>();
  const history = (p: PromptDetail): PromptVersion[] => {
    let list = versions.get(p.id);
    if (!list) {
      list = p.versions.map((v) => ({
        ...v,
        snapshot:
          v.version === p.latestVersion
            ? snapshotOf(p)
            : { ...snapshotOf(p), template: `${p.template}\n\n(revision ${v.version})` },
      }));
      versions.set(p.id, list);
    }
    return list;
  };
  const runs = new Map<string, PlaygroundRun[]>();
  const find = (id: unknown) => data.prompts.find((p) => p.id === id);
  const notFound = () => errorResponse(404, 'not_found', 'Prompt not found');
  const nameTaken = (name: string, except?: string) =>
    data.prompts.some((p) => p.id !== except && p.name.toLowerCase() === name.trim().toLowerCase());
  const uniqueName = (base: string) => {
    if (!nameTaken(base)) return base;
    let n = 2;
    while (nameTaken(`${base} (${n})`)) n += 1;
    return `${base} (${n})`;
  };
  const connectionRef = (id: string | null) => {
    const c = id ? data.providers.find((p) => p.id === id) : undefined;
    return c ? { id: c.id, name: c.name, type: c.type } : null;
  };

  function addVersion(p: PromptDetail, snapshot: PromptSnapshot, note: string, restoredFrom: number | null) {
    const now = new Date().toISOString();
    const version = p.latestVersion + 1;
    Object.assign(p, snapshot, {
      latestVersion: version,
      connection: connectionRef(snapshot.settings.connectionId),
      model: snapshot.settings.model,
      outputFormat: snapshot.settings.outputFormat,
      updatedAt: now,
    });
    const summary = { version, author: currentUserName(), note, restoredFrom, createdAt: now };
    p.versions = [summary, ...p.versions];
    history(p).unshift({ ...summary, snapshot });
  }

  function create(snapshot: PromptSnapshot, note: string): PromptDetail {
    const now = new Date().toISOString();
    const prompt: PromptDetail = {
      id: `prm_${Date.now().toString(36)}${data.prompts.length}`,
      ...snapshot,
      latestVersion: 1,
      connection: connectionRef(snapshot.settings.connectionId),
      model: snapshot.settings.model,
      outputFormat: snapshot.settings.outputFormat,
      archived: false,
      updatedAt: now,
      createdAt: now,
      versions: [{ version: 1, author: currentUserName(), note, restoredFrom: null, createdAt: now }],
    };
    data.prompts.push(prompt);
    versions.set(prompt.id, [{ ...prompt.versions[0]!, snapshot }]);
    return prompt;
  }

  return [
    http.get(at(apiRoutes.prompts), async ({ request }) => {
      await wait();
      const mode = scenario();
      if (mode === 'error')
        return errorResponse(500, 'internal_error', 'Simulated server error (mock scenario)');
      const query = promptListQuerySchema.parse(Object.fromEntries(new URL(request.url).searchParams));
      const search = query.search?.toLowerCase();
      const items = (mode === 'empty' ? [] : data.prompts)
        .filter((p) => query.archived === 'all' || p.archived === (query.archived === 'true'))
        .filter((p) => !query.tag || p.tags.includes(query.tag))
        .filter(
          (p) => !search || `${p.name} ${p.description} ${p.tags.join(' ')}`.toLowerCase().includes(search),
        )
        .sort((a, b) =>
          query.sort === 'name' ? a.name.localeCompare(b.name) : b.updatedAt.localeCompare(a.updatedAt),
        );
      const start = (query.page - 1) * query.pageSize;
      return HttpResponse.json({
        items: items.slice(start, start + query.pageSize).map(summaryOf),
        total: items.length,
        page: query.page,
        pageSize: query.pageSize,
      });
    }),
    http.post(at(apiRoutes.prompts), async ({ request }) => {
      await wait();
      const parsed = createPromptSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      const { note, ...snapshot } = parsed.data;
      if (nameTaken(snapshot.name))
        return errorResponse(409, 'conflict', 'A prompt with this name already exists');
      return HttpResponse.json(create(snapshot, note || 'Created'), { status: 201 });
    }),
    http.get(at(apiRoutes.promptTags), async () => {
      await wait();
      const tags = new Set(data.prompts.filter((p) => !p.archived).flatMap((p) => p.tags));
      return HttpResponse.json({ tags: [...tags].sort() });
    }),
    http.post(at(apiRoutes.promptPreview), async ({ request }) => {
      await wait();
      const parsed = renderPreviewRequestSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      const { content, values } = parsed.data;
      const rendered = renderPrompt(content, values);
      const warnings = analyzeVariables([content.systemPrompt, content.template], content.variables).warnings;
      return HttpResponse.json({
        system: rendered.system,
        user: rendered.user,
        errors: rendered.errors,
        warnings,
      });
    }),
    http.get(at(apiRoutes.promptExport), async ({ request }) => {
      await wait();
      const ids = new URL(request.url).searchParams.get('ids')?.split(',');
      const selected = data.prompts.filter((p) => (ids ? ids.includes(p.id) : !p.archived));
      return HttpResponse.json({
        format: PROMPT_EXPORT_FORMAT,
        schemaVersion: PROMPT_EXPORT_SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        prompts: selected.map((p) => {
          const { settings, ...rest } = snapshotOf(p);
          const { connectionId: _id, ...other } = settings;
          return {
            ...rest,
            settings: {
              ...other,
              connection: p.connection ? { name: p.connection.name, type: p.connection.type } : null,
            },
          };
        }),
      });
    }),
    http.post(at(apiRoutes.promptImport), async ({ request }) => {
      await wait();
      const parsed = promptExportFileSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      const unmatched = new Set<string>();
      const created = parsed.data.prompts.map((p) => {
        const { connection, ...settings } = p.settings;
        const match = connection
          ? data.providers.find((c) => c.name === connection.name && c.type === connection.type)
          : undefined;
        if (connection && !match) unmatched.add(`${connection.name} (${connection.type})`);
        const name = uniqueName(p.name);
        const prompt = create(
          { ...p, name, settings: { ...settings, connectionId: match?.id ?? null } },
          'Imported',
        );
        return { id: prompt.id, name, renamedFrom: name === p.name ? null : p.name };
      });
      return HttpResponse.json({ created, unmatchedConnections: [...unmatched] }, { status: 201 });
    }),
    http.get(at(routePattern(apiRoutes.prompt)), async ({ params }) => {
      await wait();
      const prompt = find(params.id);
      return prompt ? HttpResponse.json(prompt) : notFound();
    }),
    http.put(at(routePattern(apiRoutes.prompt)), async ({ params, request }) => {
      await wait();
      const prompt = find(params.id);
      if (!prompt) return notFound();
      const parsed = savePromptVersionSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      const { note, baseVersion, ...snapshot } = parsed.data;
      if (prompt.archived)
        return errorResponse(409, 'conflict', 'Archived prompts are read-only; restore the prompt first');
      if (baseVersion !== prompt.latestVersion) {
        return errorResponse(
          409,
          'conflict',
          `This prompt has changed: version ${prompt.latestVersion} was saved in the meantime`,
        );
      }
      if (nameTaken(snapshot.name, prompt.id))
        return errorResponse(409, 'conflict', 'A prompt with this name already exists');
      addVersion(prompt, snapshot, note, null);
      return HttpResponse.json(prompt);
    }),
    http.get(at(routePattern2(apiRoutes.promptVersion, 'id', 'version')), async ({ params }) => {
      await wait();
      const prompt = find(params.id);
      const version = prompt && history(prompt).find((v) => v.version === Number(params.version));
      return version ? HttpResponse.json(version) : errorResponse(404, 'not_found', 'Version not found');
    }),
    http.post(at(routePattern2(apiRoutes.promptRestore, 'id', 'version')), async ({ params, request }) => {
      await wait();
      const prompt = find(params.id);
      const version = prompt && history(prompt).find((v) => v.version === Number(params.version));
      if (!prompt || !version) return errorResponse(404, 'not_found', 'Version not found');
      const parsed = restorePromptVersionSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      if (parsed.data.baseVersion !== prompt.latestVersion) {
        return errorResponse(
          409,
          'conflict',
          `This prompt has changed: version ${prompt.latestVersion} was saved in the meantime`,
        );
      }
      addVersion(
        prompt,
        version.snapshot,
        parsed.data.note || `Restored version ${version.version}`,
        version.version,
      );
      return HttpResponse.json(prompt);
    }),
    ...(['archive', 'unarchive'] as const).map((action) =>
      http.post(
        at(routePattern(action === 'archive' ? apiRoutes.promptArchive : apiRoutes.promptUnarchive)),
        async ({ params }) => {
          await wait();
          const prompt = find(params.id);
          if (!prompt) return notFound();
          prompt.archived = action === 'archive';
          prompt.updatedAt = new Date().toISOString();
          return HttpResponse.json(prompt);
        },
      ),
    ),
    http.post(at(routePattern(apiRoutes.promptDuplicate)), async ({ params }) => {
      await wait();
      const source = find(params.id);
      if (!source) return notFound();
      const copy = create(
        { ...snapshotOf(source), name: uniqueName(`Copy of ${source.name}`) },
        `Duplicated from "${source.name}" v${source.latestVersion}`,
      );
      return HttpResponse.json(copy, { status: 201 });
    }),
    http.get(at(routePattern(apiRoutes.promptPlayground)), async ({ params }) => {
      await wait();
      return find(params.id) ? HttpResponse.json({ items: runs.get(String(params.id)) ?? [] }) : notFound();
    }),
    http.post(at(routePattern(apiRoutes.promptPlayground)), async ({ params, request }) => {
      await wait();
      const prompt = find(params.id);
      if (!prompt) return notFound();
      const parsed = playgroundRequestSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      const { content, values, baseVersion } = parsed.data;
      const rendered = renderPrompt(content, values);
      if (rendered.errors.length) {
        return errorResponse(
          400,
          'validation_failed',
          'Some variable values are missing or invalid',
          rendered.errors.map((e) => ({
            path: e.variable ? `body.values.${e.variable}` : 'body.content',
            message: e.message,
          })),
        );
      }
      const connection = connectionRef(content.settings.connectionId);
      if (!connection)
        return errorResponse(400, 'bad_request', 'Choose a provider connection before running the prompt');
      const json = content.settings.outputFormat === 'json';
      const output = json
        ? JSON.stringify({ summary: 'Mock summary of the input.', score: 0.8 })
        : `Mock response to: ${rendered.user.slice(0, 120)}`;
      const run: PlaygroundRun = {
        id: `pgr_${Date.now().toString(36)}`,
        baseVersion,
        author: currentUserName(),
        connection,
        model: content.settings.model ?? 'default-model',
        values,
        renderedSystem: rendered.system,
        renderedUser: rendered.user,
        output,
        finishReason: 'stop',
        usage: {
          inputTokens: Math.ceil((rendered.system.length + rendered.user.length) / 4),
          outputTokens: Math.ceil(output.length / 4),
        },
        costMicroUsd: null,
        latencyMs: 420,
        jsonValidation: json ? { valid: true, errors: [] } : null,
        error: null,
        createdAt: new Date().toISOString(),
      };
      runs.set(prompt.id, [run, ...(runs.get(prompt.id) ?? [])].slice(0, 20));
      return HttpResponse.json(run, { status: 201 });
    }),
  ];
}
