// JSON import/export of prompts (P5-09). Files carry a format name and schema version; connections
// are referenced by name and type because IDs differ between installations.
import type { Repositories } from '@triggerx/db';
import {
  PROMPT_EXPORT_FORMAT,
  PROMPT_EXPORT_SCHEMA_VERSION,
  type PromptExportFile,
  type PromptImportResult,
  type PromptSnapshot,
} from '@triggerx/shared';
import type { Request } from 'express';
import { NotFoundError, ValidationError } from '../../errors';
import type { AuthContext } from '../../http/auth-context';
import type { AuditLog } from '../audit';
import { contentIssues, fromSnapshotDoc } from './content';
import type { PromptsService } from './prompts.service';

const MAX_EXPORT = 200;

export function createPromptTransferService({
  repos,
  audit,
  prompts,
  now = () => new Date(),
}: {
  repos: Repositories;
  audit: AuditLog;
  prompts: PromptsService;
  now?: () => Date;
}) {
  const ctx = (auth: AuthContext) => ({ workspaceId: auth.workspaceId });

  return {
    async export(auth: AuthContext, ids: string[] | undefined): Promise<PromptExportFile> {
      const docs = ids
        ? await repos.prompts.getMany(ctx(auth), ids)
        : await repos.prompts.listActive(ctx(auth), MAX_EXPORT);
      if (ids && docs.length !== new Set(ids).size)
        throw new NotFoundError('One or more prompts were not found');
      if (docs.length === 0) throw new NotFoundError('There are no prompts to export');
      const connections = await prompts.connectionLookup(auth);
      return {
        format: PROMPT_EXPORT_FORMAT,
        schemaVersion: PROMPT_EXPORT_SCHEMA_VERSION,
        exportedAt: now().toISOString(),
        prompts: docs.map((doc) => {
          const { settings, ...rest } = fromSnapshotDoc(doc);
          const { connectionId, ...otherSettings } = settings;
          const connection = connectionId ? connections.get(connectionId) : undefined;
          return {
            ...rest,
            settings: {
              ...otherSettings,
              connection: connection ? { name: connection.name, type: connection.type } : null,
            },
          };
        }),
      };
    },

    /**
     * Every prompt in the file is validated before anything is created, so a bad file creates
     * nothing. Name clashes get a suffix; unknown connections are dropped and reported.
     */
    async import(auth: AuthContext, file: PromptExportFile, req: Request): Promise<PromptImportResult> {
      const connections = await repos.providers.list(ctx(auth));
      const findConnection = (ref: { name: string; type: string } | null) =>
        ref
          ? connections.find((c) => c.name.toLowerCase() === ref.name.toLowerCase() && c.type === ref.type)
          : undefined;

      const unmatched = new Set<string>();
      const snapshots: PromptSnapshot[] = file.prompts.map((p) => {
        const { connection, ...settings } = p.settings;
        const match = findConnection(connection);
        if (connection && !match) unmatched.add(`${connection.name} (${connection.type})`);
        return { ...p, settings: { ...settings, connectionId: match ? match._id.toString() : null } };
      });
      const issues = snapshots.flatMap((snapshot, index) => contentIssues(snapshot, `body.prompts.${index}`));
      if (issues.length)
        throw new ValidationError(issues, 'The file contains prompts with problems; nothing was imported');

      const created: PromptImportResult['created'] = [];
      // Created one at a time, so a repeated name inside the file is numbered like any other clash.
      for (const snapshot of snapshots) {
        const name = await prompts.uniqueName(auth, snapshot.name);
        const doc = await prompts.createFrom(auth, { ...snapshot, name }, 'Imported', req, {
          imported: true,
        });
        created.push({
          id: doc._id.toString(),
          name,
          renamedFrom: name === snapshot.name ? null : snapshot.name,
        });
      }
      await audit.record(auth.workspaceId, req, {
        actorUserId: auth.userId,
        action: 'prompt.import',
        outcome: 'success',
        targetType: 'prompt',
        targetId: null,
        metadata: { count: created.length, unmatchedConnections: [...unmatched] },
      });
      return { created, unmatchedConnections: [...unmatched] };
    },
  };
}

export type PromptTransferService = ReturnType<typeof createPromptTransferService>;
