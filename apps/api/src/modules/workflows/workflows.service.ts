// Workflows (Phase 10): versioned graphs with save-time validation (P10-03, P10-04), duplicate,
// JSON import/export and starter templates (P10-10), test runs (P10-09), and the SMTP setting
// notify nodes use (P10-02).
import { randomUUID } from 'node:crypto';
import { type GraphIssue, type WorkflowGraph, type WorkflowNode, validateGraph } from '@triggerx/core';
import {
  ArchivedError,
  DuplicateNameError,
  type Repositories,
  VersionConflictError,
  type WorkflowDoc,
  type WorkflowSnapshotDoc,
  isObjectId,
} from '@triggerx/db';
import { type JobQueue, runJob } from '@triggerx/queue';
import {
  DEFAULT_EMAIL_SETTINGS,
  EMAIL_SETTINGS_KEY,
  type EmailSettings,
  type FiringResult,
  type SaveWorkflow,
  type WorkflowDetail,
  type WorkflowExport,
  type WorkflowSummary,
  type WorkflowVersion,
  emailSettingsSchema,
  saveWorkflowSchema,
  workflowExportSchema,
  workflowNodeSchema,
  workflowTestRunSchema,
} from '@triggerx/shared';
import type { Request } from 'express';
import { Types } from 'mongoose';
import { ConflictError, NotFoundError, ValidationError } from '../../errors';
import type { AuthContext } from '../../http/auth-context';
import type { AuditLog } from '../audit';
import { toRunSummary } from '../triggers/mapping';
import { WORKFLOW_TEMPLATES } from './templates';

interface Deps {
  repos: Repositories;
  queue: JobQueue;
  audit: AuditLog;
}

type ParsedSave = ReturnType<typeof saveWorkflowSchema.parse>;
const iso = (d: Date) => d.toISOString();
const SECRET_REF = /secrets\.([A-Z][A-Z0-9_]*)/g;

export function toWorkflowSummary(doc: WorkflowDoc): WorkflowSummary {
  return {
    id: doc._id.toString(),
    name: doc.name,
    description: doc.description,
    tags: doc.tags,
    nodeCount: doc.nodes.length,
    latestVersion: doc.latestVersion,
    lastRunStatus: doc.lastRunStatus,
    archived: Boolean(doc.archivedAt),
    updatedAt: iso(doc.updatedAt),
  };
}

const graphOf = (content: Pick<ParsedSave, 'nodes' | 'edges'>): WorkflowGraph => ({
  nodes: content.nodes as WorkflowNode[],
  edges: content.edges,
});

export function createWorkflowsService({ repos, queue, audit }: Deps) {
  const ctx = (auth: AuthContext) => ({ workspaceId: auth.workspaceId });

  async function load(auth: AuthContext, id: string) {
    const doc = isObjectId(id) ? await repos.workflows.get(ctx(auth), id) : null;
    if (!doc) throw new NotFoundError('Workflow not found');
    return doc;
  }

  async function detail(auth: AuthContext, doc: WorkflowDoc): Promise<WorkflowDetail> {
    const versions = await repos.workflows.listVersions(ctx(auth), doc._id.toString());
    return {
      ...toWorkflowSummary(doc),
      nodes: doc.nodes.map((n) => workflowNodeSchema.parse(n)),
      edges: doc.edges as WorkflowDetail['edges'],
      variables: doc.variables as WorkflowDetail['variables'],
      timeoutSeconds: doc.timeoutSeconds,
      versions: versions.map((v) => ({
        version: v.version,
        author: v.authorName,
        note: v.note,
        createdAt: iso(v.createdAt),
      })),
      createdAt: iso(doc.createdAt),
    };
  }

  /** Graph rules plus what only the database knows: targets, prompt variables and secrets. */
  async function issuesOf(
    auth: AuthContext,
    content: Pick<ParsedSave, 'nodes' | 'edges'>,
  ): Promise<GraphIssue[]> {
    const issues = validateGraph(graphOf(content));
    for (const node of content.nodes) {
      if (node.type !== 'prompt' && node.type !== 'browser_task') continue;
      const id = String(node.config.targetId ?? '');
      if (!id) continue; // reported by the graph rules
      const target = !isObjectId(id)
        ? null
        : node.type === 'prompt'
          ? await repos.prompts.get(ctx(auth), id)
          : await repos.browserTasks.get(ctx(auth), id);
      const noun = node.type === 'prompt' ? 'prompt' : 'browser task';
      if (!target) {
        issues.push({ nodeId: node.id, message: `"${node.label || node.id}": the ${noun} does not exist` });
        continue;
      }
      if (target.archivedAt) issues.push({ nodeId: node.id, message: `"${target.name}" is archived` });
      const declared = new Set((target.variables as Array<{ name: string }>).map((v) => v.name));
      const mapped = Object.keys((node.config.input as Record<string, unknown> | undefined) ?? {});
      for (const name of mapped) {
        if (!declared.has(name)) {
          issues.push({ nodeId: node.id, message: `"${target.name}" has no input "${name}"` });
        }
      }
    }
    const secretNames = new Set(
      Array.from(JSON.stringify(content.nodes).matchAll(SECRET_REF), (m) => m[1] as string),
    );
    if (secretNames.size) {
      const known = new Set((await repos.secrets.list(ctx(auth))).map((s) => s.name));
      for (const name of secretNames) {
        if (!known.has(name))
          issues.push({ nodeId: null, message: `Unknown secret ${name} (add it under Settings → Secrets)` });
      }
    }
    return issues;
  }

  async function validate(auth: AuthContext, input: ParsedSave) {
    const issues = await issuesOf(auth, input);
    if (issues.length) {
      throw new ValidationError(
        issues.map((i) => ({ path: i.nodeId ? `graph.${i.nodeId}` : 'graph', message: i.message })),
        'The workflow has problems that must be fixed before saving',
      );
    }
  }

  const snapshotOf = (input: ParsedSave): WorkflowSnapshotDoc => ({
    name: input.name,
    description: input.description,
    tags: [...new Set(input.tags)],
    nodes: input.nodes as Array<Record<string, unknown>>,
    edges: input.edges as Array<Record<string, unknown>>,
    variables: input.variables as Array<Record<string, unknown>>,
    timeoutSeconds: input.timeoutSeconds,
  });

  const record = (auth: AuthContext, req: Request, action: string, targetId: string, metadata = {}) =>
    audit.record(auth.workspaceId, req, {
      actorUserId: auth.userId,
      action,
      outcome: 'success',
      targetType: 'workflow',
      targetId,
      metadata,
    });
  const author = (auth: AuthContext) => ({ id: auth.userId, name: auth.user.name });

  async function create(auth: AuthContext, body: unknown, req: Request, action = 'workflow.create') {
    const input = saveWorkflowSchema.parse(body);
    await validate(auth, input);
    const id = new Types.ObjectId();
    try {
      const doc = await repos.workflows.create(ctx(auth), id, snapshotOf(input), input.note, author(auth));
      await record(auth, req, action, id.toString(), { name: input.name });
      return detail(auth, doc);
    } catch (err) {
      if (err instanceof DuplicateNameError) {
        throw new ValidationError([
          { path: 'body.name', message: 'A workflow with this name already exists' },
        ]);
      }
      throw err;
    }
  }

  return {
    async list(auth: AuthContext, query: { search?: string; archived: 'false' | 'true' | 'all' }) {
      return (await repos.workflows.list(ctx(auth), query)).map(toWorkflowSummary);
    },

    get: async (auth: AuthContext, id: string) => detail(auth, await load(auth, id)),

    create: (auth: AuthContext, body: unknown, req: Request) => create(auth, body, req),

    async save(auth: AuthContext, id: string, body: SaveWorkflow, req: Request) {
      await load(auth, id);
      const input = saveWorkflowSchema.parse(body);
      await validate(auth, input);
      try {
        const doc = await repos.workflows.saveVersion(ctx(auth), id, {
          baseVersion: input.baseVersion,
          snapshot: snapshotOf(input),
          note: input.note,
          author: author(auth),
        });
        await record(auth, req, 'workflow.update', id, { version: doc.latestVersion });
        return detail(auth, doc);
      } catch (err) {
        if (err instanceof VersionConflictError) {
          throw new ConflictError(
            `Someone saved version ${err.latestVersion} in the meantime; reload to see it`,
          );
        }
        if (err instanceof ArchivedError)
          throw new ConflictError('Archived workflows are read-only; restore it first');
        if (err instanceof DuplicateNameError) {
          throw new ValidationError([
            { path: 'body.name', message: 'A workflow with this name already exists' },
          ]);
        }
        throw err;
      }
    },

    async version(auth: AuthContext, id: string, version: number): Promise<WorkflowVersion> {
      await load(auth, id);
      const doc = await repos.workflows.getVersion(ctx(auth), id, version);
      if (!doc) throw new NotFoundError(`Version ${version} does not exist`);
      return {
        nodes: doc.snapshot.nodes.map((n) => workflowNodeSchema.parse(n)),
        edges: doc.snapshot.edges as WorkflowVersion['edges'],
        variables: doc.snapshot.variables as WorkflowVersion['variables'],
        timeoutSeconds: doc.snapshot.timeoutSeconds,
        version: doc.version,
        author: doc.authorName,
        note: doc.note,
        createdAt: iso(doc.createdAt),
      };
    },

    /** P10-04: the same checks as saving, for the builder while editing. */
    validate: async (auth: AuthContext, content: Pick<ParsedSave, 'nodes' | 'edges'>) => ({
      issues: await issuesOf(auth, content),
    }),

    async setArchived(auth: AuthContext, id: string, archived: boolean, req: Request) {
      await load(auth, id);
      const doc = await repos.workflows.setArchived(ctx(auth), id, archived, auth.userId);
      if (!doc) throw new NotFoundError('Workflow not found');
      await record(auth, req, archived ? 'workflow.archive' : 'workflow.unarchive', id);
      return detail(auth, doc);
    },

    async duplicate(auth: AuthContext, id: string, req: Request) {
      const source = await load(auth, id);
      const names = new Set(
        (await repos.workflows.list(ctx(auth), { archived: 'all' })).map((w) => w.nameKey),
      );
      let name = `${source.name} (copy)`.slice(0, 100);
      for (let n = 2; names.has(name.toLowerCase()); n += 1)
        name = `${source.name} (copy ${n})`.slice(0, 100);
      return create(
        auth,
        {
          name,
          description: source.description,
          tags: source.tags,
          nodes: source.nodes,
          edges: source.edges,
          variables: source.variables,
          timeoutSeconds: source.timeoutSeconds,
          baseVersion: 0,
          note: `Copied from "${source.name}" v${source.latestVersion}`,
        },
        req,
        'workflow.duplicate',
      );
    },

    async exportJson(auth: AuthContext, id: string): Promise<WorkflowExport> {
      const doc = await load(auth, id);
      return workflowExportSchema.parse({
        kind: 'triggerx.workflow',
        schemaVersion: 1,
        name: doc.name,
        description: doc.description,
        tags: doc.tags,
        nodes: doc.nodes,
        edges: doc.edges,
        variables: doc.variables,
        timeoutSeconds: doc.timeoutSeconds,
      });
    },

    async importJson(auth: AuthContext, body: unknown, req: Request) {
      const parsed = workflowExportSchema.parse(body);
      const { kind: _kind, schemaVersion: _version, ...content } = parsed;
      return create(auth, { ...content, baseVersion: 0, note: 'Imported' }, req, 'workflow.import');
    },

    templates: () => ({ items: WORKFLOW_TEMPLATES }),

    /** P10-09: run the saved workflow now with sample input. */
    async testRun(auth: AuthContext, id: string, body: unknown, req: Request): Promise<FiringResult> {
      const workflow = await load(auth, id);
      if (workflow.archivedAt) throw new ConflictError('Archived workflows cannot run; restore it first');
      const { input } = workflowTestRunSchema.parse(body);
      const { run } = await repos.runs.createQueued(ctx(auth), {
        idempotencyKey: `test:${id}:${randomUUID()}`,
        triggerId: null,
        triggerName: null,
        source: 'manual',
        target: { type: 'workflow', id: workflow._id, name: workflow.name, version: workflow.latestVersion },
        maxAttempts: 1,
        chainDepth: 0,
        parentRunId: null,
        input,
        context: { test: true },
        scheduledFor: null,
        retry: { maxAttempts: 1, backoff: 'fixed', initialDelaySeconds: 1, maxDelaySeconds: 1 },
        // Per running segment; the workflow's own limit counts total running time (delays excluded).
        timeoutSeconds: workflow.timeoutSeconds,
        concurrencyPolicy: 'allow',
        outputActions: [{ type: 'store' }],
        createdBy: new Types.ObjectId(auth.userId),
      });
      await queue.enqueue(
        runJob({
          id: run._id.toString(),
          workspaceId: auth.workspaceId,
          maxAttempts: 1,
          targetType: 'workflow',
        }),
      );
      await record(auth, req, 'workflow.test_run', id, { runId: run._id.toString() });
      return { run: toRunSummary(run, { triggers: new Map() }), duplicate: false };
    },

    // ── Email (SMTP) setting, admins (P10-02) ──
    getEmail: (auth: AuthContext): Promise<EmailSettings> =>
      repos.settings.get(ctx(auth), EMAIL_SETTINGS_KEY, DEFAULT_EMAIL_SETTINGS),

    async setEmail(auth: AuthContext, body: unknown, req: Request) {
      const value = emailSettingsSchema.parse(body);
      if (value.passwordSecret) {
        const known = (await repos.secrets.list(ctx(auth))).some((s) => s.name === value.passwordSecret);
        if (!known) {
          throw new ValidationError([
            { path: 'body.passwordSecret', message: `There is no secret ${value.passwordSecret}` },
          ]);
        }
      }
      await repos.settings.set(ctx(auth), EMAIL_SETTINGS_KEY, value, auth.userId);
      await audit.record(auth.workspaceId, req, {
        actorUserId: auth.userId,
        action: 'settings.email_update',
        outcome: 'success',
        targetType: 'setting',
        targetId: EMAIL_SETTINGS_KEY,
        metadata: { host: value.host, port: value.port },
      });
      return value;
    },
  };
}

export type WorkflowsService = ReturnType<typeof createWorkflowsService>;
