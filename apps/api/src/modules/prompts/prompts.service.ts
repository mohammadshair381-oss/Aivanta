// Prompt management (P5-01, P5-05, P5-09, P5-11): versioned saves, restore, archive and listing.
import {
  DuplicatePromptNameError,
  isObjectId,
  type PromptDoc,
  PromptArchivedError,
  PromptNotFoundError,
  PromptVersionConflictError,
  type Repositories,
} from '@aivanta/db';
import type {
  CreatePrompt,
  PromptDetail,
  PromptListQuery,
  PromptSnapshot,
  PromptSummary,
  PromptVersion,
  RestorePromptVersion,
  SavePromptVersion,
} from '@aivanta/shared';
import { createPromptSchema, savePromptVersionSchema } from '@aivanta/shared';
import type { Request } from 'express';
import { Types } from 'mongoose';
import { ConflictError, NotFoundError, ValidationError } from '../../errors';
import type { AuthContext } from '../../http/auth-context';
import type { AuditLog } from '../audit';
import {
  type ConnectionLookup,
  assertValidContent,
  fromSnapshotDoc,
  toDetail,
  toSnapshotDoc,
  toSummary,
  toVersion,
} from './content';

interface Deps {
  repos: Repositories;
  audit: AuditLog;
}

export function createPromptsService({ repos, audit }: Deps) {
  const ctx = (auth: AuthContext) => ({ workspaceId: auth.workspaceId });
  const author = (auth: AuthContext) => ({ id: auth.userId, name: auth.user.name });

  async function connectionLookup(auth: AuthContext): Promise<ConnectionLookup> {
    const connections = await repos.providers.list(ctx(auth));
    return new Map(connections.map((c) => [c._id.toString(), { name: c.name, type: c.type }]));
  }

  async function load(auth: AuthContext, id: string): Promise<PromptDoc> {
    const doc = isObjectId(id) ? await repos.prompts.get(ctx(auth), id) : null;
    if (!doc) throw new NotFoundError('Prompt not found');
    return doc;
  }

  /** A prompt a task owns is changed only through that task (ADR-044). */
  async function loadEditable(auth: AuthContext, id: string): Promise<PromptDoc> {
    const doc = await load(auth, id);
    if (doc.managedBy) {
      throw new ConflictError('This prompt belongs to a task. Change the task instead.');
    }
    return doc;
  }

  /** The chosen connection must belong to this workspace. */
  async function checkConnection(auth: AuthContext, snapshot: PromptSnapshot): Promise<void> {
    const id = snapshot.settings.connectionId;
    if (id && !(isObjectId(id) && (await repos.providers.get(ctx(auth), id)))) {
      throw new ValidationError([
        { path: 'body.settings.connectionId', message: 'Provider connection not found' },
      ]);
    }
  }

  async function detail(auth: AuthContext, doc: PromptDoc): Promise<PromptDetail> {
    const versions = await repos.prompts.listVersions(ctx(auth), doc._id.toString());
    return toDetail(doc, versions, await connectionLookup(auth));
  }

  function record(
    auth: AuthContext,
    req: Request,
    action: string,
    targetId: string,
    metadata: Record<string, unknown> = {},
  ) {
    return audit.record(auth.workspaceId, req, {
      actorUserId: auth.userId,
      action,
      outcome: 'success',
      targetType: 'prompt',
      targetId,
      metadata,
    });
  }

  function mapWriteError(error: unknown): never {
    if (error instanceof DuplicatePromptNameError) throw new ConflictError(error.message);
    if (error instanceof PromptVersionConflictError) throw new ConflictError(error.message);
    if (error instanceof PromptArchivedError) throw new ConflictError(error.message);
    if (error instanceof PromptNotFoundError) throw new NotFoundError(error.message);
    throw error;
  }

  /** A free name based on `base`: "Base", then "Base (2)", "Base (3)", … */
  async function uniqueName(auth: AuthContext, base: string): Promise<string> {
    const trimmed = base.trim().slice(0, 90);
    if (!(await repos.prompts.nameExists(ctx(auth), trimmed))) return trimmed;
    for (let n = 2; n < 1000; n += 1) {
      const candidate = `${trimmed} (${n})`;
      if (!(await repos.prompts.nameExists(ctx(auth), candidate))) return candidate;
    }
    return `${trimmed} (${Date.now()})`;
  }

  /** Create a prompt from a validated snapshot (also used by duplicate and import). */
  async function createFrom(
    auth: AuthContext,
    snapshot: PromptSnapshot,
    note: string,
    req: Request,
    metadata: Record<string, unknown> = {},
  ): Promise<PromptDoc> {
    assertValidContent(snapshot);
    await checkConnection(auth, snapshot);
    const id = new Types.ObjectId();
    try {
      const doc = await repos.prompts.create(ctx(auth), {
        id,
        snapshot: toSnapshotDoc(snapshot),
        note,
        author: author(auth),
      });
      await record(auth, req, 'prompt.create', id.toString(), { name: snapshot.name, ...metadata });
      return doc;
    } catch (error) {
      return mapWriteError(error);
    }
  }

  return {
    connectionLookup,
    createFrom,
    uniqueName,
    load,

    async list(
      auth: AuthContext,
      query: PromptListQuery,
    ): Promise<{ items: PromptSummary[]; total: number }> {
      const result = await repos.prompts.list(ctx(auth), query);
      const connections = await connectionLookup(auth);
      return { items: result.items.map((doc) => toSummary(doc, connections)), total: result.total };
    },

    tags: (auth: AuthContext) => repos.prompts.tags(ctx(auth)),

    async get(auth: AuthContext, id: string): Promise<PromptDetail> {
      return detail(auth, await load(auth, id));
    },

    async create(auth: AuthContext, input: CreatePrompt, req: Request): Promise<PromptDetail> {
      const { note, ...snapshot } = createPromptSchema.parse(input);
      return detail(auth, await createFrom(auth, snapshot, note || 'Created', req));
    },

    async save(auth: AuthContext, id: string, input: SavePromptVersion, req: Request): Promise<PromptDetail> {
      await loadEditable(auth, id);
      const { note, baseVersion, ...snapshot } = savePromptVersionSchema.parse(input);
      assertValidContent(snapshot);
      await checkConnection(auth, snapshot);
      try {
        const doc = await repos.prompts.saveVersion(ctx(auth), id, {
          baseVersion,
          snapshot: toSnapshotDoc(snapshot),
          note,
          author: author(auth),
        });
        await record(auth, req, 'prompt.update', id, { version: doc.latestVersion });
        return await detail(auth, doc);
      } catch (error) {
        return mapWriteError(error);
      }
    },

    async getVersion(auth: AuthContext, id: string, version: number): Promise<PromptVersion> {
      await load(auth, id);
      const doc = await repos.prompts.getVersion(ctx(auth), id, version);
      if (!doc) throw new NotFoundError(`Version ${version} not found`);
      return toVersion(doc);
    },

    /** Restoring copies an old snapshot into a new version; history is never rewritten (P5-05). */
    async restore(
      auth: AuthContext,
      id: string,
      version: number,
      input: RestorePromptVersion,
      req: Request,
    ): Promise<PromptDetail> {
      await loadEditable(auth, id);
      const old = await repos.prompts.getVersion(ctx(auth), id, version);
      if (!old) throw new NotFoundError(`Version ${version} not found`);
      const snapshot = fromSnapshotDoc(old.snapshot);
      // A connection deleted since then is dropped rather than blocking the restore.
      if (
        snapshot.settings.connectionId &&
        !(await repos.providers.get(ctx(auth), snapshot.settings.connectionId))
      ) {
        snapshot.settings.connectionId = null;
      }
      try {
        const doc = await repos.prompts.saveVersion(ctx(auth), id, {
          baseVersion: input.baseVersion,
          snapshot: toSnapshotDoc(snapshot),
          note: input.note || `Restored version ${version}`,
          author: author(auth),
          restoredFrom: version,
        });
        await record(auth, req, 'prompt.version_restore', id, {
          restoredFrom: version,
          version: doc.latestVersion,
        });
        return await detail(auth, doc);
      } catch (error) {
        return mapWriteError(error);
      }
    },

    async setArchived(auth: AuthContext, id: string, archived: boolean, req: Request): Promise<PromptDetail> {
      const current = await loadEditable(auth, id);
      if ((current.archivedAt !== null) === archived) return detail(auth, current);
      const doc = await repos.prompts.setArchived(ctx(auth), id, archived, auth.userId);
      if (!doc) throw new NotFoundError('Prompt not found');
      await record(auth, req, archived ? 'prompt.archive' : 'prompt.unarchive', id);
      return detail(auth, doc);
    },

    async duplicate(auth: AuthContext, id: string, req: Request): Promise<PromptDetail> {
      const source = await load(auth, id);
      const snapshot = fromSnapshotDoc(source);
      snapshot.name = await uniqueName(auth, `Copy of ${source.name}`);
      const doc = await createFrom(
        auth,
        snapshot,
        `Duplicated from "${source.name}" v${source.latestVersion}`,
        req,
        {
          duplicatedFrom: id,
        },
      );
      return detail(auth, doc);
    },
  };
}

export type PromptsService = ReturnType<typeof createPromptsService>;
