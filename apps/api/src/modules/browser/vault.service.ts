// Secrets (P9-08), session profiles (P9-07), artifacts (P9-06) and the browser network setting
// (P9-09). Secret values and session cookies are encrypted with the keyring and never returned.
import type { ArtifactStore, Keyring } from '@triggerx/core';
import {
  DuplicateNameError,
  type Repositories,
  browserSessionAad,
  isObjectId,
  secretAad,
} from '@triggerx/db';
import {
  type BrowserNetworkSettings,
  type SecretSummary,
  type SessionProfile,
  browserNetworkSettingsSchema,
  createSecretSchema,
  importSessionProfileSchema,
  updateSecretSchema,
} from '@triggerx/shared';
import type { Request } from 'express';
import { Types } from 'mongoose';
import { ConflictError, NotFoundError, ServiceUnavailableError, ValidationError } from '../../errors';
import type { AuthContext } from '../../http/auth-context';
import type { AuditLog } from '../audit';
import { BROWSER_NETWORK_SETTING } from './browser-tasks.service';

interface Deps {
  repos: Repositories;
  audit: AuditLog;
  keyring: Keyring | null;
  store: ArtifactStore;
}

const preview = (value: string) => `${value.length} character${value.length === 1 ? '' : 's'}`;

export function createVaultService({ repos, audit, keyring, store }: Deps) {
  const ctx = (auth: AuthContext) => ({ workspaceId: auth.workspaceId });
  const requireKeyring = () => {
    if (!keyring)
      throw new ServiceUnavailableError(
        'Secret encryption is not configured on the server (TRIGGERX_MASTER_KEY).',
      );
    return keyring;
  };
  const record = (
    auth: AuthContext,
    req: Request,
    action: string,
    targetType: string,
    targetId: string,
    metadata = {},
  ) =>
    audit.record(auth.workspaceId, req, {
      actorUserId: auth.userId,
      action,
      outcome: 'success',
      targetType,
      targetId,
      metadata,
    });

  const toSecret = (doc: {
    _id: Types.ObjectId;
    name: string;
    description: string;
    preview: string;
    createdAt: Date;
    updatedAt: Date;
  }): SecretSummary => ({
    id: doc._id.toString(),
    name: doc.name,
    description: doc.description,
    preview: doc.preview,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  });
  const toProfile = (doc: {
    _id: Types.ObjectId;
    name: string;
    description: string;
    domains: string[];
    cookieCount: number;
    source: 'import' | 'capture';
    createdAt: Date;
    updatedAt: Date;
  }): SessionProfile => ({
    id: doc._id.toString(),
    name: doc.name,
    description: doc.description,
    domains: doc.domains,
    cookieCount: doc.cookieCount,
    source: doc.source,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  });

  return {
    // ── Secrets ──
    listSecrets: async (auth: AuthContext) => ({
      items: (await repos.secrets.list(ctx(auth))).map(toSecret),
    }),

    async createSecret(auth: AuthContext, body: unknown, req: Request) {
      const input = createSecretSchema.parse(body);
      const id = new Types.ObjectId();
      try {
        const doc = await repos.secrets.create(ctx(auth), {
          id,
          name: input.name,
          description: input.description,
          encryptedValue: requireKeyring().encrypt(input.value, secretAad(auth.workspaceId, input.name)),
          preview: preview(input.value),
          by: auth.userId,
        });
        await record(auth, req, 'secret.create', 'secret', id.toString(), { name: input.name });
        return toSecret(doc);
      } catch (err) {
        if (err instanceof DuplicateNameError)
          throw new ValidationError([
            { path: 'body.name', message: 'A secret with this name already exists' },
          ]);
        throw err;
      }
    },

    async updateSecret(auth: AuthContext, id: string, body: unknown, req: Request) {
      const input = updateSecretSchema.parse(body);
      const current = isObjectId(id)
        ? (await repos.secrets.list(ctx(auth))).find((s) => s._id.toString() === id)
        : null;
      if (!current) throw new NotFoundError('Secret not found');
      const doc = await repos.secrets.update(ctx(auth), id, {
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.value !== undefined
          ? {
              encryptedValue: requireKeyring().encrypt(
                input.value,
                secretAad(auth.workspaceId, current.name),
              ),
              preview: preview(input.value),
            }
          : {}),
      });
      if (!doc) throw new NotFoundError('Secret not found');
      await record(auth, req, 'secret.update', 'secret', id, {
        name: current.name,
        valueReplaced: input.value !== undefined,
      });
      return toSecret(doc);
    },

    async deleteSecret(auth: AuthContext, id: string, req: Request) {
      if (!isObjectId(id) || !(await repos.secrets.delete(ctx(auth), id)))
        throw new NotFoundError('Secret not found');
      await record(auth, req, 'secret.delete', 'secret', id);
    },

    // ── Session profiles ──
    listSessions: async (auth: AuthContext) => ({
      items: (await repos.browserSessions.list(ctx(auth))).map(toProfile),
    }),

    async importSession(auth: AuthContext, body: unknown, req: Request) {
      const input = importSessionProfileSchema.parse(body);
      const id = new Types.ObjectId();
      const domains = [...new Set(input.storageState.cookies.map((c) => c.domain.replace(/^\./, '')))].sort();
      try {
        const doc = await repos.browserSessions.create(ctx(auth), {
          id,
          name: input.name,
          description: input.description,
          encryptedState: requireKeyring().encrypt(
            JSON.stringify(input.storageState),
            browserSessionAad(auth.workspaceId, id),
          ),
          domains,
          cookieCount: input.storageState.cookies.length,
          source: 'import',
          createdBy: new Types.ObjectId(auth.userId),
        });
        await record(auth, req, 'browser_session.import', 'browser_session', id.toString(), {
          name: input.name,
          cookies: input.storageState.cookies.length,
        });
        return toProfile(doc);
      } catch (err) {
        if (err instanceof DuplicateNameError)
          throw new ValidationError([
            { path: 'body.name', message: 'A session with this name already exists' },
          ]);
        throw err;
      }
    },

    async deleteSession(auth: AuthContext, id: string, req: Request) {
      if (!isObjectId(id)) throw new NotFoundError('Session not found');
      const users = await repos.browserTasks.usingSession(ctx(auth), id);
      if (users.length)
        throw new ConflictError(
          `Used by ${users.map((t) => `"${t.name}"`).join(', ')}. Change those tasks first.`,
        );
      if (!(await repos.browserSessions.delete(ctx(auth), id))) throw new NotFoundError('Session not found');
      await record(auth, req, 'browser_session.delete', 'browser_session', id);
    },

    // ── Artifacts ──
    async artifact(auth: AuthContext, id: string) {
      const doc = isObjectId(id) ? await repos.artifacts.get(ctx(auth), id) : null;
      if (!doc) throw new NotFoundError('File not found');
      const data = await store.get(doc.storageKey);
      if (!data) throw new NotFoundError('This file was removed by retention');
      return { doc, data };
    },

    // ── Network setting (admin) ──
    getNetwork: (auth: AuthContext): Promise<BrowserNetworkSettings> =>
      repos.settings.get(ctx(auth), BROWSER_NETWORK_SETTING, { allowedPrivateHosts: [] as string[] }),

    async setNetwork(auth: AuthContext, body: unknown, req: Request) {
      const input = browserNetworkSettingsSchema.parse(body);
      const value = { allowedPrivateHosts: [...new Set(input.allowedPrivateHosts)] };
      await repos.settings.set(ctx(auth), BROWSER_NETWORK_SETTING, value, auth.userId);
      await record(auth, req, 'settings.network_update', 'setting', BROWSER_NETWORK_SETTING, value);
      return value;
    },
  };
}

export type VaultService = ReturnType<typeof createVaultService>;
