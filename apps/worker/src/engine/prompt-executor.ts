// The prompt executor (P8-03): resolve the run's prompt version, render its input, call the
// provider (through shared concurrency and rate limits, P8-06), validate JSON output and report
// usage and an estimated cost.
import {
  type Keyring,
  type ResolveHost,
  UnsafeUrlError,
  assertSafeUrl,
  createGuardedFetch,
  renderPrompt,
  validateJsonOutput,
} from '@triggerx/core';
import { type Repositories, providerKeyAad } from '@triggerx/db';
import {
  DEFAULT_PRICING,
  type ModelPrice,
  ProviderError,
  type ProviderAdapter,
  type ProviderConfig,
  createProvider,
  estimateCostMicroUsd,
} from '@triggerx/providers';
import { ALLOW_PRIVATE_PROVIDERS_SETTING } from '@triggerx/shared';
import {
  type ExecutionContext,
  ExecutionError,
  type ExecutionResult,
  type Executor,
  RetryLaterError,
} from './executor';

export interface PromptExecutorDependencies {
  repos: Pick<Repositories, 'prompts' | 'providers' | 'settings' | 'counters' | 'execution'>;
  keyring: Keyring | null;
  now?: () => Date;
  resolveHost?: ResolveHost;
  /** Tests inject adapters; production builds the real SDK adapters. */
  createAdapter?: (config: ProviderConfig) => ProviderAdapter;
}

const PRICING_SETTING = 'pricing';
const validation = (message: string) => new ExecutionError('validation', message, false);

export function createPromptExecutor(deps: PromptExecutorDependencies): Executor {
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

  return {
    async execute({ run, signal, log, leaseToken }: ExecutionContext): Promise<ExecutionResult> {
      const ctx = { workspaceId: run.workspaceId.toString() };
      const promptId = run.target.id.toString();
      const version = await deps.repos.prompts.getVersion(ctx, promptId, run.target.version ?? 0);
      if (!version) throw validation(`Version ${run.target.version} of the prompt no longer exists`);
      const content = version.snapshot;
      const rendered = renderPrompt(content, run.input);
      if (rendered.errors.length) throw validation(rendered.errors.map((e) => e.message).join('; '));
      const settings = content.settings;
      if (!settings.connectionId) throw validation('The prompt has no provider connection');

      const connection = await deps.repos.providers.getWithSecret(ctx, settings.connectionId.toString());
      if (!connection) throw validation('The prompt’s provider connection no longer exists');
      if (!connection.enabled) throw validation(`The connection "${connection.name}" is disabled`);
      const model = settings.model || connection.defaultModel;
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
        const ttlMs = run.timeoutSeconds * 1000 + 60_000;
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
          timeoutMs: run.timeoutSeconds * 1000,
        });
        let result;
        try {
          result = await adapter.generate({
            model,
            system: rendered.system || undefined,
            messages: [{ role: 'user', content: rendered.user }],
            temperature: settings.temperature ?? connection.defaultParams?.temperature ?? undefined,
            maxTokens: settings.maxTokens ?? connection.defaultParams?.maxTokens ?? undefined,
            topP: settings.topP ?? connection.defaultParams?.topP ?? undefined,
            responseFormat:
              settings.outputFormat === 'json'
                ? {
                    type: 'json',
                    ...(settings.jsonSchema ? { schema: settings.jsonSchema, name: 'output' } : {}),
                  }
                : { type: 'text' },
            timeoutMs: run.timeoutSeconds * 1000,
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
        const base = {
          renderedPrompt: { system: rendered.system, user: rendered.user },
          provider: { connectionId: connection._id, name: connection.name, type: connection.type },
          model: result.model || model,
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          costMicroUsd: cost,
        };
        if (settings.outputFormat === 'json') {
          const check = validateJsonOutput(result.text, settings.jsonSchema);
          if (!check.valid) {
            throw new ExecutionError(
              'validation',
              `The output is not valid JSON for the prompt's schema: ${check.errors.map((e) => e.message).join('; ')}`,
              false,
            );
          }
          return { ...base, output: { format: 'json', text: result.text, json: check.value } };
        }
        return { ...base, output: { format: settings.outputFormat, text: result.text } };
      } finally {
        if (limits.maxConcurrent) await deps.repos.execution.releaseSlot(slotKey, leaseToken);
      }
    },
  };
}
