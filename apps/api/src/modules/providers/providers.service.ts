// Provider connections (P4-04…P4-09). Keys are encrypted before they reach the database, decrypted
// only for the duration of an interactive provider call, and never returned, logged or audited.
import {
  assertSafeUrl,
  createGuardedFetch,
  maskSecret,
  type ResolveHost,
  SecretDecryptionError,
  UnsafeUrlError,
} from '@triggerx/core';
import {
  DuplicateProviderNameError,
  isObjectId,
  type ProviderConnectionDoc,
  providerKeyAad,
  type Repositories,
} from '@triggerx/db';
import {
  createProvider,
  ProviderError,
  type ProviderAdapter,
  type ProviderConfig,
} from '@triggerx/providers';
import {
  CUSTOM_ENDPOINT_PROVIDERS,
  type CreateProviderConnection,
  EMPTY_DEFAULT_PARAMS,
  NO_PROVIDER_LIMITS,
  ALLOW_PRIVATE_PROVIDERS_SETTING,
  KEYLESS_PROVIDERS,
  type ProviderCallError,
  type ProviderConnection,
  type ProviderModelsResponse,
  type ProviderTestResult,
  type UpdateProviderConnection,
} from '@triggerx/shared';
import type { Request } from 'express';
import { Types } from 'mongoose';
import type { ApiConfig } from '../../config';
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from '../../errors';
import type { AuthContext } from '../../http/auth-context';
import type { AuditLog } from '../audit';

export const ALLOW_PRIVATE_PROVIDERS_KEY = ALLOW_PRIVATE_PROVIDERS_SETTING;

interface Deps {
  repos: Repositories;
  config: ApiConfig;
  audit: AuditLog;
  now?: () => Date;
  /** DNS resolution for the SSRF guard (tests inject a fake). */
  resolveHost?: ResolveHost;
  /** Adapter factory (tests may inject one). */
  createAdapter?: (config: ProviderConfig) => ProviderAdapter;
}

const iso = (date: Date) => date.toISOString();

export function toProviderContract(doc: ProviderConnectionDoc): ProviderConnection {
  return {
    id: doc._id.toString(),
    name: doc.name,
    type: doc.type,
    baseUrl: doc.baseUrl,
    keyPreview: doc.keyPreview,
    defaultModel: doc.defaultModel,
    defaultParams: {
      temperature: doc.defaultParams?.temperature ?? null,
      maxTokens: doc.defaultParams?.maxTokens ?? null,
      topP: doc.defaultParams?.topP ?? null,
    },
    limits: {
      maxConcurrent: doc.limits?.maxConcurrent ?? null,
      requestsPerMinute: doc.limits?.requestsPerMinute ?? null,
    },
    enabled: doc.enabled,
    status: doc.status,
    lastTestedAt: doc.lastTestedAt ? iso(doc.lastTestedAt) : null,
    lastError: doc.lastError,
    createdAt: iso(doc.createdAt),
    updatedAt: iso(doc.updatedAt),
  };
}

export function callError(error: ProviderError): ProviderCallError {
  return { category: error.category, message: error.message, retryable: error.retryable };
}

export function createProvidersService({ repos, config, audit, now = () => new Date(), ...deps }: Deps) {
  const ctx = (auth: AuthContext) => ({ workspaceId: auth.workspaceId });
  const makeAdapter = deps.createAdapter ?? createProvider;

  async function allowPrivate(auth: AuthContext): Promise<boolean> {
    return repos.settings.get(ctx(auth), ALLOW_PRIVATE_PROVIDERS_KEY, false);
  }

  /** P4-09: http(s) only; private/loopback only for custom endpoints with the admin setting on. */
  async function checkBaseUrl(auth: AuthContext, baseUrl: string): Promise<void> {
    try {
      await assertSafeUrl(baseUrl, { allowPrivate: await allowPrivate(auth), resolve: deps.resolveHost });
    } catch (error) {
      if (error instanceof UnsafeUrlError) {
        throw new ValidationError([{ path: 'body.baseUrl', message: error.message }]);
      }
      throw error;
    }
  }

  function encrypt(workspaceId: string, id: Types.ObjectId, apiKey: string): string {
    if (!config.keyring) {
      throw new ServiceUnavailableError(
        'Secret encryption is not configured. Set TRIGGERX_MASTER_KEY (see apps/api/.env.example) to store API keys.',
      );
    }
    return config.keyring.encrypt(apiKey, providerKeyAad(workspaceId, id));
  }

  async function load(auth: AuthContext, id: string): Promise<ProviderConnectionDoc> {
    const doc = isObjectId(id) ? await repos.providers.get(ctx(auth), id) : null;
    if (!doc) throw new NotFoundError('Provider connection not found');
    return doc;
  }

  /**
   * Build an adapter for an interactive call. Re-checks the base URL (DNS may have changed since
   * it was saved) and decrypts the key only for this call.
   */
  async function adapterFor(
    auth: AuthContext,
    id: string,
  ): Promise<{ doc: ProviderConnectionDoc; adapter: ProviderAdapter }> {
    const doc = isObjectId(id) ? await repos.providers.getWithSecret(ctx(auth), id) : null;
    if (!doc) throw new NotFoundError('Provider connection not found');
    const privateAllowed = await allowPrivate(auth);
    if (doc.baseUrl) {
      try {
        await assertSafeUrl(doc.baseUrl, {
          allowPrivate: privateAllowed,
          resolve: deps.resolveHost,
        });
      } catch (error) {
        if (error instanceof UnsafeUrlError) {
          throw new ProviderError('invalid_request', `Base URL is not allowed: ${error.message}`);
        }
        throw error;
      }
    }
    let apiKey: string | null = null;
    if (doc.encryptedApiKey) {
      if (!config.keyring)
        throw new ProviderError('auth', 'Secret encryption is not configured on the server.');
      try {
        apiKey = config.keyring.decrypt(doc.encryptedApiKey, providerKeyAad(doc.workspaceId, doc._id));
      } catch (error) {
        if (error instanceof SecretDecryptionError) {
          throw new ProviderError('auth', 'The stored API key could not be decrypted. Enter the key again.');
        }
        throw error;
      }
    }
    const adapter = makeAdapter({
      type: doc.type,
      apiKey,
      baseUrl: doc.baseUrl,
      timeoutMs: config.providers.testTimeoutMs,
      // The address is checked again when connecting (DNS rebinding, P11-08).
      ...(doc.baseUrl
        ? { fetch: createGuardedFetch({ allowPrivate: () => privateAllowed, resolve: deps.resolveHost }) }
        : {}),
    });
    return { doc, adapter };
  }

  async function record(auth: AuthContext, req: Request, action: string, targetId: string, metadata = {}) {
    await audit.record(auth.workspaceId, req, {
      actorUserId: auth.userId,
      action,
      outcome: 'success',
      targetType: 'provider',
      targetId,
      metadata,
    });
  }

  return {
    /** Adapter for an interactive call by another module (e.g. the prompt playground). */
    openAdapter: adapterFor,

    async list(auth: AuthContext): Promise<ProviderConnection[]> {
      return (await repos.providers.list(ctx(auth))).map(toProviderContract);
    },

    async get(auth: AuthContext, id: string): Promise<ProviderConnection> {
      return toProviderContract(await load(auth, id));
    },

    async create(
      auth: AuthContext,
      input: CreateProviderConnection,
      req: Request,
    ): Promise<ProviderConnection> {
      const customEndpoint = CUSTOM_ENDPOINT_PROVIDERS.includes(input.type);
      const baseUrl = customEndpoint && input.baseUrl ? input.baseUrl : null;
      if (baseUrl) await checkBaseUrl(auth, baseUrl);
      const id = new Types.ObjectId();
      const apiKey = input.apiKey || null;
      try {
        const doc = await repos.providers.create(ctx(auth), {
          id,
          name: input.name,
          type: input.type,
          baseUrl,
          encryptedApiKey: apiKey ? encrypt(auth.workspaceId, id, apiKey) : null,
          keyPreview: apiKey ? maskSecret(apiKey) : null,
          defaultModel: input.defaultModel || null,
          defaultParams: { ...EMPTY_DEFAULT_PARAMS, ...input.defaultParams },
          limits: { ...NO_PROVIDER_LIMITS, ...input.limits },
          enabled: input.enabled ?? true,
          createdBy: auth.userId,
        });
        await record(auth, req, 'provider.create', id.toString(), { type: input.type, name: input.name });
        return toProviderContract(doc);
      } catch (error) {
        if (error instanceof DuplicateProviderNameError) throw new ConflictError(error.message);
        throw error;
      }
    },

    async update(
      auth: AuthContext,
      id: string,
      input: UpdateProviderConnection,
      req: Request,
    ): Promise<ProviderConnection> {
      const current = await load(auth, id);
      const customEndpoint = CUSTOM_ENDPOINT_PROVIDERS.includes(current.type);
      const patch: Parameters<Repositories['providers']['update']>[2] = {};
      const changed: string[] = [];

      if (input.name !== undefined && input.name !== current.name) {
        patch.name = input.name;
        changed.push('name');
      }
      if (input.baseUrl !== undefined && input.baseUrl !== (current.baseUrl ?? '')) {
        if (!customEndpoint) {
          throw new ValidationError([
            {
              path: 'body.baseUrl',
              message: 'This provider uses its official endpoint; a base URL cannot be set',
            },
          ]);
        }
        if (!input.baseUrl) {
          throw new ValidationError([
            { path: 'body.baseUrl', message: 'Base URL is required for OpenAI-compatible endpoints' },
          ]);
        }
        await checkBaseUrl(auth, input.baseUrl);
        patch.baseUrl = input.baseUrl;
        changed.push('baseUrl');
      }
      if (input.apiKey) {
        patch.encryptedApiKey = encrypt(auth.workspaceId, current._id, input.apiKey);
        patch.keyPreview = maskSecret(input.apiKey);
        changed.push('apiKey');
      } else if (input.removeApiKey) {
        if (!KEYLESS_PROVIDERS.includes(current.type)) {
          throw new BadRequestError('This provider requires an API key; replace it instead of removing it');
        }
        patch.encryptedApiKey = null;
        patch.keyPreview = null;
        changed.push('apiKey');
      }
      if (input.defaultModel !== undefined) {
        patch.defaultModel = input.defaultModel || null;
        changed.push('defaultModel');
      }
      if (input.defaultParams !== undefined) {
        patch.defaultParams = { ...EMPTY_DEFAULT_PARAMS, ...current.defaultParams, ...input.defaultParams };
        changed.push('defaultParams');
      }
      if (input.limits !== undefined) {
        patch.limits = { ...NO_PROVIDER_LIMITS, ...current.limits, ...input.limits };
        changed.push('limits');
      }
      if (input.enabled !== undefined && input.enabled !== current.enabled) {
        patch.enabled = input.enabled;
        changed.push('enabled');
      }
      // New credentials or endpoint: earlier test results and cached models no longer apply.
      if (changed.includes('apiKey') || changed.includes('baseUrl')) {
        patch.status = 'untested';
        patch.lastError = null;
        patch.modelsCache = null;
      }
      if (changed.length === 0) return toProviderContract(current);

      try {
        const updated = await repos.providers.update(ctx(auth), id, patch);
        if (!updated) throw new NotFoundError('Provider connection not found');
        const action =
          changed.length === 1 && changed[0] === 'enabled'
            ? input.enabled
              ? 'provider.enable'
              : 'provider.disable'
            : 'provider.update';
        await record(auth, req, action, id, { fields: changed });
        return toProviderContract(updated);
      } catch (error) {
        if (error instanceof DuplicateProviderNameError) throw new ConflictError(error.message);
        throw error;
      }
    },

    async remove(auth: AuthContext, id: string, req: Request): Promise<void> {
      const doc = await load(auth, id);
      await repos.providers.remove(ctx(auth), id);
      await record(auth, req, 'provider.delete', id, { type: doc.type, name: doc.name });
    },

    /** P4-06: a minimal call (listing models) with a hard timeout; provider errors are a result, not a 5xx. */
    async test(auth: AuthContext, id: string, req: Request): Promise<ProviderTestResult> {
      const testedAt = now();
      let outcome: Pick<ProviderTestResult, 'ok' | 'latencyMs' | 'modelCount' | 'error'>;
      try {
        const { adapter } = await adapterFor(auth, id);
        const started = performance.now();
        const models = await adapter.listModels({ timeoutMs: config.providers.testTimeoutMs });
        outcome = {
          ok: true,
          latencyMs: Math.round(performance.now() - started),
          modelCount: models.length,
          error: null,
        };
        await repos.providers.setModelsCache(ctx(auth), id, models.slice(0, 2_000), testedAt);
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error;
        outcome = { ok: false, latencyMs: null, modelCount: null, error: callError(error) };
      }
      const updated = await repos.providers.update(ctx(auth), id, {
        status: outcome.ok ? 'ok' : 'error',
        lastTestedAt: testedAt,
        lastError: outcome.error ? outcome.error.message.slice(0, 500) : null,
      });
      if (!updated) throw new NotFoundError('Provider connection not found');
      await audit.record(auth.workspaceId, req, {
        actorUserId: auth.userId,
        action: 'provider.test',
        outcome: outcome.ok ? 'success' : 'failure',
        targetType: 'provider',
        targetId: id,
        metadata: outcome.error ? { category: outcome.error.category } : { latencyMs: outcome.latencyMs },
      });
      return { ...outcome, testedAt: iso(testedAt), connection: toProviderContract(updated) };
    },

    /** P4-07: models from the provider's API, cached for an hour; errors fall back to the cache. */
    async models(
      auth: AuthContext,
      id: string,
      options: { refresh?: boolean },
    ): Promise<ProviderModelsResponse> {
      const doc = await load(auth, id);
      const cache = doc.modelsCache;
      const fresh = cache && now().getTime() - cache.fetchedAt.getTime() < config.providers.modelsCacheTtlMs;
      if (cache && fresh && !options.refresh) {
        return { models: cache.models, fetchedAt: iso(cache.fetchedAt), cached: true, error: null };
      }
      try {
        const { adapter } = await adapterFor(auth, id);
        const models = (await adapter.listModels({ timeoutMs: config.providers.testTimeoutMs })).slice(
          0,
          2_000,
        );
        const fetchedAt = now();
        await repos.providers.setModelsCache(ctx(auth), id, models, fetchedAt);
        return { models, fetchedAt: iso(fetchedAt), cached: false, error: null };
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error;
        return {
          models: cache?.models ?? [],
          fetchedAt: cache ? iso(cache.fetchedAt) : null,
          cached: Boolean(cache),
          error: callError(error),
        };
      }
    },
  };
}

export type ProvidersService = ReturnType<typeof createProvidersService>;
