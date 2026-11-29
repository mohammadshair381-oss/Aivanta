// Mock-mode emulation of the workflow endpoints (Phase 10).
import {
  DEFAULT_EMAIL_SETTINGS,
  type EmailSettings,
  type GraphIssueDto,
  type RunDetail,
  type WorkflowDetail,
  type WorkflowTemplate,
  apiRoutes,
  emailSettingsSchema,
  routePattern,
  routePattern2,
  saveWorkflowSchema,
  validateWorkflowRequestSchema,
  workflowExportSchema,
  workflowTestRunSchema,
} from '@triggerx/shared';
import { http, HttpResponse, type HttpHandler } from 'msw';
import type { MockFixtures } from './fixtures';
import { errorResponse, validationError } from './responses';
import { runSummaryOf } from './trigger-handlers';

interface Context {
  data: MockFixtures;
  at: (path: string) => string;
  wait: () => Promise<unknown>;
  scenario: () => 'error' | 'empty' | 'slow' | null;
}

const summaryOf = ({
  nodes: _n,
  edges: _e,
  variables: _v,
  timeoutSeconds: _t,
  versions: _vs,
  createdAt: _c,
  ...summary
}: WorkflowDetail) => ({ ...summary, nodeCount: _n.length });

/** A few of the rules the API applies (the real checks live in packages/core). */
function quickIssues(graph: Pick<WorkflowDetail, 'nodes' | 'edges'>): GraphIssueDto[] {
  const issues: GraphIssueDto[] = [];
  const starts = graph.nodes.filter((n) => n.type === 'start').length;
  if (starts !== 1)
    issues.push({
      nodeId: null,
      message: starts ? 'A workflow has exactly one start node' : 'Add a start node',
    });
  const targets = new Set(graph.edges.map((e) => e.target));
  for (const node of graph.nodes) {
    if ((node.type === 'prompt' || node.type === 'browser_task') && !node.config.targetId) {
      issues.push({ nodeId: node.id, message: `"${node.label || node.id}" needs targetId` });
    }
    if (node.type !== 'start' && !targets.has(node.id)) {
      issues.push({
        nodeId: node.id,
        message: `"${node.label || node.id}" cannot be reached from the start`,
      });
    }
  }
  return issues;
}

export function workflowHandlers({ data, at, wait, scenario }: Context): HttpHandler[] {
  const now = () => new Date().toISOString();
  let email: EmailSettings = {
    ...DEFAULT_EMAIL_SETTINGS,
    host: 'smtp.example.com',
    from: 'TriggerX <bot@example.com>',
  };
  const find = (id: unknown) => data.workflows.find((w) => w.id === id);
  const templates: WorkflowTemplate[] = data.workflows.slice(0, 3).map((w, i) => ({
    id: ['scrape-summarise-post', 'classify-and-route', 'enrich-each'][i] as string,
    name: w.name,
    description: w.description,
    workflow: {
      kind: 'triggerx.workflow',
      schemaVersion: 1,
      name: w.name,
      description: w.description,
      tags: ['template'],
      nodes: w.nodes.map((n) => (n.config.targetId ? { ...n, config: { ...n.config, targetId: '' } } : n)),
      edges: w.edges,
      variables: w.variables,
      timeoutSeconds: w.timeoutSeconds,
    },
  }));

  function apply(workflow: WorkflowDetail | null, body: unknown): WorkflowDetail | Response {
    const parsed = saveWorkflowSchema.safeParse(body);
    if (!parsed.success) return validationError(parsed.error);
    const input = parsed.data;
    if (workflow && input.baseVersion !== workflow.latestVersion) {
      return errorResponse(
        409,
        'conflict',
        `Someone saved version ${workflow.latestVersion} in the meantime; reload to see it`,
      );
    }
    const issues = quickIssues(input);
    if (issues.length) {
      return errorResponse(
        400,
        'validation_failed',
        'The workflow has problems that must be fixed before saving',
        issues.map((i) => ({ path: i.nodeId ? `graph.${i.nodeId}` : 'graph', message: i.message })),
      );
    }
    const version = (workflow?.latestVersion ?? 0) + 1;
    const { baseVersion: _b, note, ...content } = input;
    return {
      ...content,
      id: workflow?.id ?? `wf_${Date.now().toString(36)}`,
      nodeCount: content.nodes.length,
      latestVersion: version,
      lastRunStatus: workflow?.lastRunStatus ?? null,
      archived: false,
      updatedAt: now(),
      versions: [{ version, author: 'You', note, createdAt: now() }, ...(workflow?.versions ?? [])],
      createdAt: workflow?.createdAt ?? now(),
    };
  }

  return [
    http.get(at(apiRoutes.workflows), async ({ request }) => {
      await wait();
      if (scenario() === 'error')
        return errorResponse(500, 'internal_error', 'Simulated server error (mock scenario)');
      const archived = new URL(request.url).searchParams.get('archived') ?? 'false';
      const items = (scenario() === 'empty' ? [] : data.workflows)
        .filter((w) => archived === 'all' || String(w.archived) === archived)
        .map(summaryOf);
      return HttpResponse.json({ items, total: items.length, page: 1, pageSize: Math.max(1, items.length) });
    }),
    http.post(at(apiRoutes.workflows), async ({ request }) => {
      await wait();
      const result = apply(null, await request.json().catch(() => null));
      if (result instanceof Response) return result;
      data.workflows.unshift(result);
      return HttpResponse.json(result, { status: 201 });
    }),
    http.post(at(apiRoutes.workflowValidate), async ({ request }) => {
      const parsed = validateWorkflowRequestSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      return HttpResponse.json({ issues: quickIssues(parsed.data) });
    }),
    http.get(at(apiRoutes.workflowTemplates), async () => {
      await wait();
      return HttpResponse.json({ items: templates });
    }),
    http.post(at(apiRoutes.workflowImport), async ({ request }) => {
      await wait();
      const parsed = workflowExportSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      const { kind: _k, schemaVersion: _s, ...content } = parsed.data;
      const result = apply(null, { ...content, baseVersion: 0, note: 'Imported' });
      if (result instanceof Response) return result;
      data.workflows.unshift(result);
      return HttpResponse.json(result, { status: 201 });
    }),
    http.get(at(routePattern(apiRoutes.workflow)), async ({ params }) => {
      await wait();
      const workflow = find(params.id);
      return workflow ? HttpResponse.json(workflow) : errorResponse(404, 'not_found', 'Workflow not found');
    }),
    http.put(at(routePattern(apiRoutes.workflow)), async ({ params, request }) => {
      await wait();
      const workflow = find(params.id);
      if (!workflow) return errorResponse(404, 'not_found', 'Workflow not found');
      const result = apply(workflow, await request.json().catch(() => null));
      if (result instanceof Response) return result;
      Object.assign(workflow, result);
      return HttpResponse.json(workflow);
    }),
    http.get(at(routePattern2(apiRoutes.workflowVersion, 'id', 'version')), async ({ params }) => {
      await wait();
      const workflow = find(params.id);
      if (!workflow) return errorResponse(404, 'not_found', 'Workflow not found');
      const { nodes, edges, variables, timeoutSeconds } = workflow;
      return HttpResponse.json({
        nodes,
        edges,
        variables,
        timeoutSeconds,
        version: Number(params.version),
        author: 'Avery Admin',
        note: '',
        createdAt: workflow.updatedAt,
      });
    }),
    http.get(at(routePattern(apiRoutes.workflowExport)), async ({ params }) => {
      const workflow = find(params.id);
      if (!workflow) return errorResponse(404, 'not_found', 'Workflow not found');
      const { name, description, tags, nodes, edges, variables, timeoutSeconds } = workflow;
      return HttpResponse.json({
        kind: 'triggerx.workflow',
        schemaVersion: 1,
        name,
        description,
        tags,
        nodes,
        edges,
        variables,
        timeoutSeconds,
      });
    }),
    ...(
      [
        [apiRoutes.workflowArchive, true],
        [apiRoutes.workflowUnarchive, false],
      ] as const
    ).map(([route, archived]) =>
      http.post(at(routePattern(route)), async ({ params }) => {
        await wait();
        const workflow = find(params.id);
        if (!workflow) return errorResponse(404, 'not_found', 'Workflow not found');
        workflow.archived = archived;
        return HttpResponse.json(workflow);
      }),
    ),
    http.post(at(routePattern(apiRoutes.workflowDuplicate)), async ({ params }) => {
      await wait();
      const workflow = find(params.id);
      if (!workflow) return errorResponse(404, 'not_found', 'Workflow not found');
      const copy: WorkflowDetail = {
        ...structuredClone(workflow),
        id: `wf_${Date.now().toString(36)}`,
        name: `${workflow.name} (copy)`,
        latestVersion: 1,
        lastRunStatus: null,
        versions: [{ version: 1, author: 'You', note: `Copied from "${workflow.name}"`, createdAt: now() }],
        createdAt: now(),
        updatedAt: now(),
      };
      data.workflows.unshift(copy);
      return HttpResponse.json(copy, { status: 201 });
    }),
    http.post(at(routePattern(apiRoutes.workflowTestRun)), async ({ params, request }) => {
      await wait();
      const workflow = find(params.id);
      if (!workflow) return errorResponse(404, 'not_found', 'Workflow not found');
      const parsed = workflowTestRunSchema.safeParse(await request.json().catch(() => ({})));
      if (!parsed.success) return validationError(parsed.error);
      const at0 = now();
      const run: RunDetail = {
        id: `run_${Date.now().toString(36)}`,
        status: 'queued',
        trigger: null,
        source: 'manual',
        target: { type: 'workflow', id: workflow.id, name: workflow.name, version: workflow.latestVersion },
        chainDepth: 0,
        attempt: 0,
        maxAttempts: 1,
        createdAt: at0,
        startedAt: null,
        finishedAt: null,
        durationMs: null,
        inputTokens: null,
        outputTokens: null,
        costMicroUsd: null,
        error: null,
        deadLettered: false,
        cancelRequested: false,
        nextAttemptAt: null,
        input: parsed.data.input,
        renderedPrompt: null,
        output: null,
        provider: null,
        model: null,
        attempts: [],
        logs: [],
        timeline: [{ status: 'queued', at: at0, attempt: 0, note: null }],
        deliveries: [],
        parentRunId: null,
        payloadsPurged: false,
        steps: [],
        artifacts: [],
        workflowSteps: [],
      };
      data.runs.unshift(run);
      return HttpResponse.json({ run: runSummaryOf(run), duplicate: false }, { status: 201 });
    }),
    http.get(at(apiRoutes.emailSettings), async () => {
      await wait();
      return HttpResponse.json(email);
    }),
    http.put(at(apiRoutes.emailSettings), async ({ request }) => {
      await wait();
      const parsed = emailSettingsSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      email = parsed.data;
      return HttpResponse.json(email);
    }),
  ];
}
