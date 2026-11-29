// Render preview (P5-06) and playground (P5-07, P5-08). The playground is the API's second and
// last interactive provider call (CLAUDE.md §2.3.6): user-initiated, rate-limited, 60 s hard timeout.
import { renderPrompt, validateJsonOutput } from '@triggerx/core';
import { type PlaygroundRunDoc, type Repositories, toObjectId } from '@triggerx/db';
import { estimateCostMicroUsd, ProviderError, type GenerateResult } from '@triggerx/providers';
import {
  PLAYGROUND_HISTORY_LIMIT,
  type PlaygroundRequest,
  type PlaygroundRun,
  type ProviderType,
  type RenderPreview,
  type RenderPreviewRequest,
  playgroundRequestSchema,
  renderPreviewRequestSchema,
} from '@triggerx/shared';
import type { ApiConfig } from '../../config';
import { BadRequestError, ConflictError, ValidationError } from '../../errors';
import type { AuthContext } from '../../http/auth-context';
import type { PricingService } from '../providers/pricing.service';
import { type ProvidersService, callError } from '../providers/providers.service';
import { contentIssues, contentWarnings } from './content';
import type { PromptsService } from './prompts.service';

interface Deps {
  repos: Repositories;
  config: ApiConfig;
  prompts: PromptsService;
  providers: ProvidersService;
  pricing: PricingService;
}

/** Stored output is capped so one huge reply cannot bloat the history. */
const MAX_STORED_OUTPUT = 100_000;

export function toPlaygroundRun(doc: PlaygroundRunDoc): PlaygroundRun {
  return {
    id: doc._id.toString(),
    baseVersion: doc.baseVersion,
    author: doc.authorName,
    connection: doc.connection
      ? {
          id: doc.connection.id.toString(),
          name: doc.connection.name,
          type: doc.connection.type as ProviderType,
        }
      : null,
    model: doc.model,
    values: doc.values ?? {},
    renderedSystem: doc.renderedSystem,
    renderedUser: doc.renderedUser,
    output: doc.output,
    finishReason: doc.finishReason,
    usage: { inputTokens: doc.usage?.inputTokens ?? null, outputTokens: doc.usage?.outputTokens ?? null },
    costMicroUsd: doc.costMicroUsd,
    latencyMs: doc.latencyMs,
    jsonValidation: doc.jsonValidation,
    error: doc.error as PlaygroundRun['error'],
    createdAt: doc.createdAt.toISOString(),
  };
}

export function createPlaygroundService({ repos, config, prompts, providers, pricing }: Deps) {
  const ctx = (auth: AuthContext) => ({ workspaceId: auth.workspaceId });

  return {
    /** Render without calling AI; problems are returned, not thrown, so the editor can show them. */
    preview(input: RenderPreviewRequest): RenderPreview {
      const { content, values } = renderPreviewRequestSchema.parse(input);
      const rendered = renderPrompt(content, values);
      return {
        system: rendered.system,
        user: rendered.user,
        errors: rendered.errors,
        warnings: contentWarnings(content),
      };
    },

    async history(auth: AuthContext, promptId: string): Promise<PlaygroundRun[]> {
      await prompts.load(auth, promptId);
      return (await repos.prompts.listPlaygroundRuns(ctx(auth), promptId, PLAYGROUND_HISTORY_LIMIT)).map(
        toPlaygroundRun,
      );
    },

    async run(auth: AuthContext, promptId: string, input: PlaygroundRequest): Promise<PlaygroundRun> {
      const prompt = await prompts.load(auth, promptId);
      if (prompt.archivedAt)
        throw new ConflictError('Archived prompts are read-only; restore the prompt first');
      const { content, values, baseVersion } = playgroundRequestSchema.parse(input);
      const issues = contentIssues(content);
      if (issues.length) throw new ValidationError(issues, 'Fix the prompt before running it');
      const rendered = renderPrompt(content, values);
      if (rendered.errors.length) {
        throw new ValidationError(
          rendered.errors.map((e) => ({
            path: e.variable ? `body.values.${e.variable}` : 'body.content',
            message: e.message,
          })),
          'Some variable values are missing or invalid',
        );
      }
      const { settings } = content;
      if (!settings.connectionId)
        throw new BadRequestError('Choose a provider connection before running the prompt');
      let opened: Awaited<ReturnType<ProvidersService['openAdapter']>> | null = null;
      let failure: ProviderError | null = null;
      try {
        opened = await providers.openAdapter(auth, settings.connectionId);
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error;
        failure = error;
      }
      const connection = opened?.doc ?? (await repos.providers.get(ctx(auth), settings.connectionId));
      if (!connection) throw new BadRequestError('The selected provider connection no longer exists');
      if (!connection.enabled) throw new BadRequestError(`The connection "${connection.name}" is disabled`);
      const model = settings.model || connection.defaultModel;
      if (!model) throw new BadRequestError('Choose a model (the connection has no default model)');

      let result: GenerateResult | null = null;
      if (opened && !failure) {
        try {
          result = await opened.adapter.generate({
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
            timeoutMs: config.providers.playgroundTimeoutMs,
          });
        } catch (error) {
          if (!(error instanceof ProviderError)) throw error;
          failure = error;
        }
      }

      const table = (await pricing.get(auth)).entries;
      const cost = result
        ? (estimateCostMicroUsd(table, connection.type, result.model, result.usage) ??
          estimateCostMicroUsd(table, connection.type, model, result.usage))
        : null;
      const validation =
        result && settings.outputFormat === 'json'
          ? validateJsonOutput(result.text, settings.jsonSchema)
          : null;

      const doc = await repos.prompts.addPlaygroundRun(
        ctx(auth),
        {
          promptId: prompt._id,
          baseVersion,
          userId: toObjectId(auth.userId),
          authorName: auth.user.name,
          connection: { id: connection._id, name: connection.name, type: connection.type },
          model: result?.model || model,
          values,
          renderedSystem: rendered.system,
          renderedUser: rendered.user,
          output: (result?.text ?? '').slice(0, MAX_STORED_OUTPUT),
          finishReason: result?.finishReason ?? null,
          usage: {
            inputTokens: result?.usage.inputTokens ?? null,
            outputTokens: result?.usage.outputTokens ?? null,
          },
          costMicroUsd: cost,
          latencyMs: result?.latencyMs ?? null,
          jsonValidation: validation ? { valid: validation.valid, errors: validation.errors } : null,
          error: failure ? callError(failure) : null,
        },
        PLAYGROUND_HISTORY_LIMIT,
      );
      return toPlaygroundRun(doc);
    },
  };
}

export type PlaygroundService = ReturnType<typeof createPlaygroundService>;
