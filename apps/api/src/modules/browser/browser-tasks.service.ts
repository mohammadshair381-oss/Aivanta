// Browser tasks (P9-02, P9-10, P9-11): versioned definitions, archive, and test runs. Test runs are
// ordinary queued runs (the API never drives a browser itself); the worker executes them.
import { randomUUID } from 'node:crypto';
import { type ResolveHost, UnsafeUrlError, assertSafeUrl } from '@triggerx/core';
import {
  ArchivedError,
  type BrowserTaskDoc,
  type BrowserTaskSnapshotDoc,
  DuplicateNameError,
  type Repositories,
  VersionConflictError,
  isObjectId,
} from '@triggerx/db';
import { type JobQueue, runJob } from '@triggerx/queue';
import {
  type BrowserTaskDetail,
  type BrowserTaskSummary,
  type FiringResult,
  type SaveBrowserTask,
  browserTestRunSchema,
  saveBrowserTaskSchema,
} from '@triggerx/shared';
import type { Request } from 'express';
import { Types } from 'mongoose';
import { ConflictError, NotFoundError, ValidationError } from '../../errors';
import type { AuthContext } from '../../http/auth-context';
import type { AuditLog } from '../audit';
import { toRunSummary } from '../triggers/mapping';

import { BROWSER_NETWORK_SETTING } from '@triggerx/shared';

interface Deps {
  repos: Repositories;
  queue: JobQueue;
  audit: AuditLog;
  resolveHost?: ResolveHost;
}

const iso = (d: Date) => d.toISOString();

export function toBrowserTaskSummary(doc: BrowserTaskDoc): BrowserTaskSummary {
  return {
    id: doc._id.toString(),
    name: doc.name,
    description: doc.description,
    tags: doc.tags,
    startUrl: doc.startUrl,
    stepCount: doc.steps.length,
    latestVersion: doc.latestVersion,
    lastRunStatus: doc.lastRunStatus,
    archived: Boolean(doc.archivedAt),
    updatedAt: iso(doc.updatedAt),
  };
}

export function createBrowserTasksService({ repos, queue, audit, resolveHost }: Deps) {
  const ctx = (auth: AuthContext) => ({ workspaceId: auth.workspaceId });

  async function load(auth: AuthContext, id: string) {
    const doc = isObjectId(id) ? await repos.browserTasks.get(ctx(auth), id) : null;
    if (!doc) throw new NotFoundError('Browser task not found');
    return doc;
  }

  async function detail(auth: AuthContext, doc: BrowserTaskDoc): Promise<BrowserTaskDetail> {
    const [versions, session] = await Promise.all([
      repos.browserTasks.listVersions(ctx(auth), doc._id.toString()),
      doc.sessionProfileId ? repos.browserSessions.get(ctx(auth), doc.sessionProfileId.toString()) : null,
    ]);
    return {
      ...toBrowserTaskSummary(doc),
      startUrl: doc.startUrl,
      steps: doc.steps as BrowserTaskDetail['steps'],
      variables: doc.variables as BrowserTaskDetail['variables'],
      viewport: doc.viewport,
      timeoutSeconds: doc.timeoutSeconds,
      stepTimeoutMs: doc.stepTimeoutMs,
      allowedDomains: doc.allowedDomains,
      sessionProfileId: doc.sessionProfileId?.toString() ?? null,
      captureHtml: doc.captureHtml,
      sessionProfileName: session?.name ?? null,
      versions: versions.map((v) => ({
        version: v.version,
        author: v.authorName,
        note: v.note,
        createdAt: iso(v.createdAt),
      })),
      createdAt: iso(doc.createdAt),
    };
  }

  /** Checks beyond the schema: the start page is allowed and safe, references exist. */
  async function validate(auth: AuthContext, input: ReturnType<typeof saveBrowserTaskSchema.parse>) {
    const issues: Array<{ path: string; message: string }> = [];
    const start = new URL(input.startUrl);
    if (
      input.allowedDomains.length &&
      !input.allowedDomains.some(
        (d) =>
          start.hostname === d.replace(/^\*\./, '') || start.hostname.endsWith(`.${d.replace(/^\*\./, '')}`),
      )
    ) {
      issues.push({
        path: 'body.allowedDomains',
        message: `Add ${start.hostname} (the start page) to the allowed sites`,
      });
    }
    const network = await repos.settings.get(ctx(auth), BROWSER_NETWORK_SETTING, {
      allowedPrivateHosts: [] as string[],
    });
    try {
      await assertSafeUrl(input.startUrl, {
        allowPrivate: network.allowedPrivateHosts.includes(start.hostname.toLowerCase()),
        resolve: resolveHost,
      });
    } catch (err) {
      if (!(err instanceof UnsafeUrlError)) throw err;
      issues.push({
        path: 'body.startUrl',
        message:
          err.reason === 'private_address'
            ? `${start.hostname} is a private or local address; an admin can allow it under Settings → Network`
            : err.message,
      });
    }
    if (
      input.sessionProfileId &&
      !(
        isObjectId(input.sessionProfileId) &&
        (await repos.browserSessions.get(ctx(auth), input.sessionProfileId))
      )
    ) {
      issues.push({ path: 'body.sessionProfileId', message: 'The session profile does not exist' });
    }
    for (const [index, step] of input.steps.entries()) {
      if (step.type !== 'ai_extract') continue;
      const prompt = isObjectId(step.promptId) ? await repos.prompts.get(ctx(auth), step.promptId) : null;
      if (!prompt || prompt.archivedAt)
        issues.push({ path: `body.steps.${index}.promptId`, message: 'Choose an existing prompt' });
      else if (prompt.settings.outputFormat !== 'json')
        issues.push({
          path: `body.steps.${index}.promptId`,
          message: `"${prompt.name}" must have JSON output`,
        });
      else if (!prompt.variables.some((v) => v.name === step.inputVariable)) {
        issues.push({
          path: `body.steps.${index}.inputVariable`,
          message: `"${prompt.name}" has no variable "${step.inputVariable}"`,
        });
      }
    }
    const secretNames = new Set(
      [...JSON.stringify(input.steps).matchAll(/secrets\.([A-Z][A-Z0-9_]*)/g)].map((m) => m[1] as string),
    );
    if (secretNames.size) {
      const known = new Set((await repos.secrets.list(ctx(auth))).map((s) => s.name));
      for (const name of secretNames)
        if (!known.has(name))
          issues.push({
            path: 'body.steps',
            message: `Unknown secret ${name} (add it under Settings → Secrets)`,
          });
    }
    if (issues.length)
      throw new ValidationError(issues, 'The task has problems that must be fixed before saving');
  }

  const snapshotOf = (input: ReturnType<typeof saveBrowserTaskSchema.parse>): BrowserTaskSnapshotDoc => ({
    name: input.name,
    description: input.description,
    tags: [...new Set(input.tags)],
    startUrl: input.startUrl,
    steps: input.steps as Array<Record<string, unknown>>,
    variables: input.variables as Array<Record<string, unknown>>,
    viewport: input.viewport,
    timeoutSeconds: input.timeoutSeconds,
    stepTimeoutMs: input.stepTimeoutMs,
    allowedDomains: [...new Set(input.allowedDomains)],
    sessionProfileId: input.sessionProfileId ? new Types.ObjectId(input.sessionProfileId) : null,
    captureHtml: input.captureHtml,
  });

  const record = (auth: AuthContext, req: Request, action: string, targetId: string, metadata = {}) =>
    audit.record(auth.workspaceId, req, {
      actorUserId: auth.userId,
      action,
      outcome: 'success',
      targetType: 'browser_task',
      targetId,
      metadata,
    });
  const author = (auth: AuthContext) => ({ id: auth.userId, name: auth.user.name });

  return {
    async list(auth: AuthContext, query: { search?: string; archived: 'false' | 'true' | 'all' }) {
      return (await repos.browserTasks.list(ctx(auth), query)).map(toBrowserTaskSummary);
    },

    get: async (auth: AuthContext, id: string) => detail(auth, await load(auth, id)),

    async create(auth: AuthContext, body: SaveBrowserTask, req: Request) {
      const input = saveBrowserTaskSchema.parse(body);
      await validate(auth, input);
      const id = new Types.ObjectId();
      try {
        const doc = await repos.browserTasks.create(
          ctx(auth),
          id,
          snapshotOf(input),
          input.note,
          author(auth),
        );
        await record(auth, req, 'browser_task.create', id.toString(), { name: input.name });
        return detail(auth, doc);
      } catch (err) {
        if (err instanceof DuplicateNameError)
          throw new ValidationError([
            { path: 'body.name', message: 'A browser task with this name already exists' },
          ]);
        throw err;
      }
    },

    async save(auth: AuthContext, id: string, body: SaveBrowserTask, req: Request) {
      await load(auth, id);
      const input = saveBrowserTaskSchema.parse(body);
      await validate(auth, input);
      try {
        const doc = await repos.browserTasks.saveVersion(ctx(auth), id, {
          baseVersion: input.baseVersion,
          snapshot: snapshotOf(input),
          note: input.note,
          author: author(auth),
        });
        await record(auth, req, 'browser_task.update', id, { version: doc.latestVersion });
        return detail(auth, doc);
      } catch (err) {
        if (err instanceof VersionConflictError)
          throw new ConflictError(
            `Someone saved version ${err.latestVersion} in the meantime; reload to see it`,
          );
        if (err instanceof ArchivedError)
          throw new ConflictError('Archived tasks are read-only; restore the task first');
        if (err instanceof DuplicateNameError)
          throw new ValidationError([
            { path: 'body.name', message: 'A browser task with this name already exists' },
          ]);
        throw err;
      }
    },

    async setArchived(auth: AuthContext, id: string, archived: boolean, req: Request) {
      await load(auth, id);
      const doc = await repos.browserTasks.setArchived(ctx(auth), id, archived, auth.userId);
      if (!doc) throw new NotFoundError('Browser task not found');
      await record(auth, req, archived ? 'browser_task.archive' : 'browser_task.unarchive', id);
      return detail(auth, doc);
    },

    /** P9-10: queue a run of the latest version, optionally only up to step N. */
    async testRun(auth: AuthContext, id: string, body: unknown, req: Request): Promise<FiringResult> {
      const task = await load(auth, id);
      if (task.archivedAt) throw new ConflictError('Archived tasks cannot run; restore the task first');
      const { input, upToStep } = browserTestRunSchema.parse(body);
      const { run } = await repos.runs.createQueued(ctx(auth), {
        idempotencyKey: `test:${id}:${randomUUID()}`,
        triggerId: null,
        triggerName: null,
        source: 'manual',
        target: { type: 'browser_task', id: task._id, name: task.name, version: task.latestVersion },
        maxAttempts: 1,
        chainDepth: 0,
        parentRunId: null,
        input,
        context: { test: true, ...(upToStep ? { upToStep } : {}) },
        scheduledFor: null,
        retry: { maxAttempts: 1, backoff: 'fixed', initialDelaySeconds: 1, maxDelaySeconds: 1 },
        timeoutSeconds: task.timeoutSeconds + 30,
        concurrencyPolicy: 'allow',
        outputActions: [{ type: 'store' }],
        createdBy: new Types.ObjectId(auth.userId),
      });
      await queue.enqueue(
        runJob({
          id: run._id.toString(),
          workspaceId: auth.workspaceId,
          maxAttempts: 1,
          targetType: 'browser_task',
        }),
      );
      await record(auth, req, 'browser_task.test_run', id, { runId: run._id.toString(), upToStep });
      return { run: toRunSummary(run, { triggers: new Map() }), duplicate: false };
    },
  };
}

export type BrowserTasksService = ReturnType<typeof createBrowserTasksService>;
