// Publishing accounts: a Facebook Page and its access token. The token is encrypted before it
// reaches the database, decrypted only for an interactive "check" call, and never returned, logged
// or audited.
import {
  type FacebookPageClient,
  type ResolveHost,
  SecretDecryptionError,
  createFacebookPageClient,
  createGuardedFetch,
  maskSecret,
} from '@aivanta/core';
import {
  DuplicatePublishingAccountNameError,
  type PublishingAccountDoc,
  type Repositories,
  isObjectId,
  publishingTokenAad,
} from '@aivanta/db';
import {
  type PublishingAccount,
  type PublishingAccountCheck,
  createPublishingAccountSchema,
  updatePublishingAccountSchema,
} from '@aivanta/shared';
import type { Request } from 'express';
import { Types } from 'mongoose';
import type { ApiConfig } from '../../config';
import { ConflictError, NotFoundError, ServiceUnavailableError } from '../../errors';
import type { AuthContext } from '../../http/auth-context';
import type { AuditLog } from '../audit';

interface Deps {
  repos: Repositories;
  config: ApiConfig;
  audit: AuditLog;
  now?: () => Date;
  resolveHost?: ResolveHost;
  /** The Graph API client (tests inject one; production calls graph.facebook.com). */
  facebook?: FacebookPageClient;
}

const CHECK_TIMEOUT_MS = 20_000;
const iso = (date: Date | null) => (date ? date.toISOString() : null);

export function toPublishingAccount(doc: PublishingAccountDoc): PublishingAccount {
  return {
    id: doc._id.toString(),
    name: doc.name,
    platform: doc.platform,
    pageId: doc.pageId,
    pageName: doc.pageName,
    tokenPreview: doc.tokenPreview,
    graphApiVersion: doc.graphApiVersion,
    status: doc.status,
    lastCheckedAt: iso(doc.lastCheckedAt),
    lastError: doc.lastError,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export function createPublishingAccountsService({
  repos,
  config,
  audit,
  now = () => new Date(),
  ...deps
}: Deps) {
  const ctx = (auth: AuthContext) => ({ workspaceId: auth.workspaceId });
  const facebook =
    deps.facebook ??
    createFacebookPageClient({
      fetch: createGuardedFetch({ allowPrivate: () => false, resolve: deps.resolveHost }),
      timeoutMs: CHECK_TIMEOUT_MS,
    });

  function keyring() {
    if (!config.keyring) {
      throw new ServiceUnavailableError(
        'Secret encryption is not configured. Set TRIGGERX_MASTER_KEY (see .env.example) to store access tokens.',
      );
    }
    return config.keyring;
  }

  async function load(auth: AuthContext, id: string): Promise<PublishingAccountDoc> {
    const doc = isObjectId(id) ? await repos.publishingAccounts.get(ctx(auth), id) : null;
    if (!doc) throw new NotFoundError('Publishing account not found');
    return doc;
  }

  const record = (auth: AuthContext, req: Request, action: string, id: string, metadata = {}) =>
    audit.record(auth.workspaceId, req, {
      actorUserId: auth.userId,
      action,
      outcome: 'success',
      targetType: 'publishing_account',
      targetId: id,
      metadata,
    });

  const duplicate = (error: unknown) =>
    error instanceof DuplicatePublishingAccountNameError ? new ConflictError(error.message) : error;

  return {
    async list(auth: AuthContext): Promise<{ items: PublishingAccount[] }> {
      return { items: (await repos.publishingAccounts.list(ctx(auth))).map(toPublishingAccount) };
    },

    async create(auth: AuthContext, body: unknown, req: Request): Promise<PublishingAccount> {
      const input = createPublishingAccountSchema.parse(body);
      const id = new Types.ObjectId();
      try {
        const doc = await repos.publishingAccounts.create(ctx(auth), {
          id,
          name: input.name,
          platform: input.platform,
          pageId: input.pageId,
          encryptedAccessToken: keyring().encrypt(
            input.accessToken,
            publishingTokenAad(auth.workspaceId, id),
          ),
          tokenPreview: maskSecret(input.accessToken),
          graphApiVersion: input.graphApiVersion,
          createdBy: auth.userId,
        });
        await record(auth, req, 'publishing_account.create', id.toString(), { name: input.name });
        return toPublishingAccount(doc);
      } catch (error) {
        throw duplicate(error);
      }
    },

    async update(auth: AuthContext, id: string, body: unknown, req: Request): Promise<PublishingAccount> {
      const current = await load(auth, id);
      const input = updatePublishingAccountSchema.parse(body);
      const changed = Boolean(input.accessToken) || input.pageId !== current.pageId;
      try {
        const doc = await repos.publishingAccounts.update(ctx(auth), id, {
          name: input.name,
          pageId: input.pageId,
          graphApiVersion: input.graphApiVersion,
          ...(input.accessToken
            ? {
                encryptedAccessToken: keyring().encrypt(
                  input.accessToken,
                  publishingTokenAad(auth.workspaceId, current._id),
                ),
                tokenPreview: maskSecret(input.accessToken),
              }
            : {}),
          // A new token or Page has not been checked yet.
          ...(changed ? { status: 'untested' as const, lastError: null, pageName: null } : {}),
        });
        if (!doc) throw new NotFoundError('Publishing account not found');
        await record(auth, req, 'publishing_account.update', id, {
          tokenChanged: Boolean(input.accessToken),
        });
        return toPublishingAccount(doc);
      } catch (error) {
        throw duplicate(error);
      }
    },

    async remove(auth: AuthContext, id: string, req: Request): Promise<void> {
      const current = await load(auth, id);
      const used = await repos.automations.countUsingAccount(ctx(auth), id);
      if (used > 0) {
        throw new ConflictError(
          `${used} automation${used === 1 ? ' publishes' : 's publish'} through this account. Change or delete ${used === 1 ? 'it' : 'them'} first.`,
        );
      }
      await repos.publishingAccounts.remove(ctx(auth), id);
      await record(auth, req, 'publishing_account.delete', id, { name: current.name });
    },

    /** Ask Meta for the Page's name with the stored token (an interactive call with a time limit). */
    async check(auth: AuthContext, id: string, req: Request): Promise<PublishingAccountCheck> {
      await load(auth, id);
      const account = await repos.publishingAccounts.getWithSecret(ctx(auth), id);
      if (!account?.encryptedAccessToken) throw new NotFoundError('Publishing account not found');
      let outcome: { ok: boolean; pageName: string | null; message: string | null };
      try {
        const accessToken = keyring().decrypt(
          account.encryptedAccessToken,
          publishingTokenAad(auth.workspaceId, account._id),
        );
        const result = await facebook.checkPage({
          pageId: account.pageId,
          accessToken,
          graphApiVersion: account.graphApiVersion,
        });
        outcome =
          result.kind === 'ok'
            ? { ok: true, pageName: result.value.name || null, message: null }
            : { ok: false, pageName: null, message: result.message };
      } catch (error) {
        if (!(error instanceof SecretDecryptionError)) throw error;
        outcome = {
          ok: false,
          pageName: null,
          message: 'The stored token could not be decrypted. Paste the Page access token again.',
        };
      }
      const doc = await repos.publishingAccounts.update(ctx(auth), id, {
        status: outcome.ok ? 'ok' : 'error',
        lastCheckedAt: now(),
        lastError: outcome.message,
        ...(outcome.ok ? { pageName: outcome.pageName } : {}),
      });
      if (!doc) throw new NotFoundError('Publishing account not found');
      await record(auth, req, 'publishing_account.check', id, { ok: outcome.ok });
      return { ok: outcome.ok, message: outcome.message, account: toPublishingAccount(doc) };
    },
  };
}

export type PublishingAccountsService = ReturnType<typeof createPublishingAccountsService>;
