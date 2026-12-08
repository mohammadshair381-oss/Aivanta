// One call to an AI provider through a stored connection, shared by the prompt executor and the
// social post writer: the connection's checks (enabled, base URL, key), the limits shared by every
// worker (P8-06), normalized errors and an estimated cost.
import {
  type Keyring,
  type ResolveHost,
  UnsafeUrlError,
  assertSafeUrl,
  createGuardedFetch,
} from '@aivanta/core';
import { type Repositories, type RunDoc, providerKeyAad } from '@aivanta/db';
import {
  DEFAULT_PRICING,
  type GenerateRequest,
  type ModelPrice,
  ProviderError,
  type ProviderAdapter,
  type ProviderConfig,
  createProvider,
  estimateCostMicroUsd,
} from '@aivanta/providers';
import { ALLOW_PRIVATE_PROVIDERS_SETTING } from '@aivanta/shared';
import { type ExecutionLog, ExecutionError, RetryLaterError } from './executor';

export interface ProviderCallDependencies {
  repos: Pick<Repositories, 'providers' | 'settings' | 'counters' | 'execution'>;
  keyring: Keyring | null;
  now?: () => Date;
  resolveHost?: ResolveHost;
  /** Tests inject adapters; production builds the real SDK adapters. */
  createAdapter?: (config: ProviderConfig) => ProviderAdapter;
}

export interface ProviderCallInput {
  workspaceId: string;
  connectionId: string;
  /** null uses the connection's default model. */
  model: string | null;
  system?: string;
  user: string;
  /** Unset values fall back to the connection's defaults. */
  temperature?: number | null;
  maxTokens?: number | null;
  topP?: number | null;
  responseFormat: NonNullable<GenerateRequest['responseFormat']>;
  timeoutSeconds: number;
  signal: AbortSignal;
  log: ExecutionLog;
  /** Identifies this call's concurrency slot. */
  leaseToken: string;
}

export interface ProviderCallResult {
  text: string;
  model: string;
  provider: NonNullable<RunDoc['provider']>;
  inputTokens: number | null;
  outputTokens: number | null;
  costMicroUsd: number | null;
}

export type ProviderCaller = (input: ProviderCallInput) => Promise<ProviderCallResult>;

const PRICING_SETTING = 'pricing';
const validation = (message: string) => new ExecutionError('validation', message, false);

export function createProviderCaller(deps: ProviderCallDependencies): ProviderCaller {
  const now = deps.now ?? (() => new Date());
  const makeAdapter = deps.createAdapter ?? createProvider;

  async function pricing(ctx: { workspaceId: string }): Promise<readonly ModelPrice[]> {
    const stored = await deps.repos.settings.get<{ entries: ModelPrice[] } | null>(
      ctx,
      PRICING_SETTING,
      null,
    );
    return stored?.entries ?? DEFAULT_PRICING;
  }

  return async function call(input) {
    const ctx = { workspaceId: input.workspaceId };
    const { signal, log, leaseToken } = input;
    const connection = await deps.repos.providers.getWithSecret(ctx, input.connectionId);
    if (!connection) throw validation('The provider connection no longer exists');
    if (!connection.enabled) throw validation(`The connection "${connection.name}" is disabled`);
    const model = input.model || connection.defaultModel;
    if (!model) throw validation('Choose a model (the connection has no default model)');
    const allowPrivate = await deps.repos.settings.get(ctx, ALLOW_PRIVATE_PROVIDERS_SETTING, false);
    if (connection.baseUrl) {
      try {
        await assertSafeUrl(connection.baseUrl, {
          allowPrivate,
          resolve: deps.resolveHost,
        });
      } catch (err) {
        if (err instanceof UnsafeUrlError) {
          throw new ExecutionError('invalid_request', `Base URL is not allowed: ${err.message}`, false);
        }
        throw err;
      }
    }
    let apiKey: string | null = null;
    if (connection.encryptedApiKey) {
      if (!deps.keyring) {
        throw new ExecutionError('auth', 'TRIGGERX_MASTER_KEY is not configured on the worker', false);
      }
      try {
        apiKey = deps.keyring.decrypt(
          connection.encryptedApiKey,
          providerKeyAad(connection.workspaceId, connection._id),
        );
      } catch {
        throw new ExecutionError('auth', 'The stored API key could not be decrypted', false);
      }
    }

    // Shared limits across every worker (P8-06).
    const connectionId = connection._id.toString();
    const limits = connection.limits ?? { maxConcurrent: null, requestsPerMinute: null };
    const slotKey = `connection:${connectionId}`;
    if (limits.maxConcurrent) {
      const ttlMs = input.timeoutSeconds * 1000 + 60_000;
      if (
        !(await deps.repos.execution.acquireSlot(slotKey, limits.maxConcurrent, leaseToken, ttlMs, now()))
      ) {
        throw new RetryLaterError(
          2_000,
          `"${connection.name}" is at its limit of ${limits.maxConcurrent} requests at once`,
        );
      }
    }
    try {
      if (limits.requestsPerMinute) {
        const window = await deps.repos.counters.hit(`rpm:${connectionId}`, 60_000, now());
        if (window.count > limits.requestsPerMinute) {
          await deps.repos.counters.decrement(`rpm:${connectionId}`);
          throw new RetryLaterError(
            Math.max(500, window.resetAt.getTime() - now().getTime()),
            `"${connection.name}" reached ${limits.requestsPerMinute} requests per minute`,
          );
        }
      }
      log('info', 'Calling the provider', { connection: connection.name, model });
      const adapter = makeAdapter({
        type: connection.type,
        apiKey,
        baseUrl: connection.baseUrl,
        ...(connection.baseUrl
          ? { fetch: createGuardedFetch({ allowPrivate: () => allowPrivate, resolve: deps.resolveHost }) }
          : {}),
        timeoutMs: input.timeoutSeconds * 1000,
      });
      let result;
      try {
        result = await adapter.generate({
          model,
          system: input.system || undefined,
          messages: [{ role: 'user', content: input.user }],
          temperature: input.temperature ?? connection.defaultParams?.temperature ?? undefined,
          maxTokens: input.maxTokens ?? connection.defaultParams?.maxTokens ?? undefined,
          topP: input.topP ?? connection.defaultParams?.topP ?? undefined,
          responseFormat: input.responseFormat,
          timeoutMs: input.timeoutSeconds * 1000,
          signal,
        });
      } catch (err) {
        if (signal.aborted) throw signal.reason ?? err;
        if (err instanceof ProviderError) {
          throw new ExecutionError(err.category, err.message, err.retryable, err.retryAfterMs);
        }
        throw err;
      }
      log('info', 'Provider answered', {
        model: result.model,
        finishReason: result.finishReason,
        latencyMs: result.latencyMs,
      });

      const table = await pricing(ctx);
      const cost =
        estimateCostMicroUsd(table, connection.type, result.model, result.usage) ??
        estimateCostMicroUsd(table, connection.type, model, result.usage);
      return {
        text: result.text,
        model: result.model || model,
        provider: { connectionId: connection._id, name: connection.name, type: connection.type },
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        costMicroUsd: cost,
      };
    } finally {
      if (limits.maxConcurrent) await deps.repos.execution.releaseSlot(slotKey, leaseToken);
    }
  };
}
