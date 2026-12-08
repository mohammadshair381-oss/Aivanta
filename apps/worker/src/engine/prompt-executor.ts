// The prompt executor (P8-03): resolve the run's prompt version, render its input, call the
// provider (through shared concurrency and rate limits, P8-06), validate JSON output and report
// usage and an estimated cost.
import { type Keyring, type ResolveHost, renderPrompt, validateJsonOutput } from '@aivanta/core';
import type { Repositories } from '@aivanta/db';
import type { ProviderAdapter, ProviderConfig } from '@aivanta/providers';
import { type ExecutionContext, ExecutionError, type ExecutionResult, type Executor } from './executor';
import { createProviderCaller } from './provider-call';

export interface PromptExecutorDependencies {
  repos: Pick<Repositories, 'prompts' | 'providers' | 'settings' | 'counters' | 'execution'>;
  keyring: Keyring | null;
  now?: () => Date;
  resolveHost?: ResolveHost;
  /** Tests inject adapters; production builds the real SDK adapters. */
  createAdapter?: (config: ProviderConfig) => ProviderAdapter;
}

const validation = (message: string) => new ExecutionError('validation', message, false);

export function createPromptExecutor(deps: PromptExecutorDependencies): Executor {
  const callProvider = createProviderCaller(deps);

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

      const result = await callProvider({
        workspaceId: ctx.workspaceId,
        connectionId: settings.connectionId.toString(),
        model: settings.model || null,
        system: rendered.system,
        user: rendered.user,
        temperature: settings.temperature,
        maxTokens: settings.maxTokens,
        topP: settings.topP,
        responseFormat:
          settings.outputFormat === 'json'
            ? {
                type: 'json',
                ...(settings.jsonSchema ? { schema: settings.jsonSchema, name: 'output' } : {}),
              }
            : { type: 'text' },
        timeoutSeconds: run.timeoutSeconds,
        signal,
        log,
        leaseToken,
      });
      const base = {
        renderedPrompt: { system: rendered.system, user: rendered.user },
        provider: result.provider,
        model: result.model,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        costMicroUsd: result.costMicroUsd,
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
    },
  };
}
