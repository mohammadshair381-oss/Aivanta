// The executor for `social_post` runs: one occurrence of a publishing automation.
//
//   load the saved content source → write a fresh post with the AI provider (unlike the earlier
//   posts) → choose the design → wait for approval if the automation asks for it → publish to the
//   account → confirm → record the link.
//
// Every step is saved on the run's post (`socialPosts`, one per run) before the next one starts,
// so a retried or recovered run continues where it stopped: the text is not written (or billed)
// twice, and the post is never sent twice (see ./publisher).
import { buildPostPrompt, parseGeneratedPost, repeatsEarlierPost, type GeneratedPost } from '@aivanta/core';
import type { AutomationDoc, Repositories, RunDoc, SocialPostDoc, SocialPostStateName } from '@aivanta/db';
import {
  type ExecutionContext,
  ExecutionError,
  type ExecutionLog,
  type ExecutionResult,
  type Executor,
  RetryLaterError,
} from '../engine/executor';
import type { ProviderCaller } from '../engine/provider-call';
import type { Publisher } from './publisher';

export interface SocialPostExecutorDependencies {
  repos: Pick<Repositories, 'automations' | 'socialPosts' | 'triggers'>;
  callProvider: ProviderCaller;
  publisher: Publisher;
  now?: () => Date;
}

/** Earlier posts shown to the model so the new one differs. */
const PREVIOUS_POSTS = 12;
const WRITE_ROUNDS = 2;
const WRITE_MAX_TOKENS = 1_500;
const BEFORE_PUBLISHING: readonly SocialPostStateName[] = [
  'pending',
  'generating_content',
  'generating_design',
];
const validation = (message: string) => new ExecutionError('validation', message, false);

/** "Thursday, 3 December 2026 at 09:00" in the automation's timezone. */
function describeOccurrence(at: Date, timezone: string, withSeconds: boolean): string {
  const format = (timeZone: string) =>
    new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'full',
      timeStyle: withSeconds ? 'medium' : 'short',
      timeZone,
    }).format(at);
  try {
    return `${format(timezone)} (${timezone})`;
  } catch {
    return `${format('UTC')} (UTC)`;
  }
}

export function createSocialPostExecutor(deps: SocialPostExecutorDependencies): Executor {
  const now = deps.now ?? (() => new Date());
  const posts = deps.repos.socialPosts;

  /** Ask the model for a post; once more, firmly, when the answer repeats an earlier post. */
  async function write(
    automation: AutomationDoc,
    post: SocialPostDoc,
    run: RunDoc,
    timezone: string,
    io: { signal: AbortSignal; log: ExecutionLog; leaseToken: string },
  ) {
    const ctx = { workspaceId: run.workspaceId.toString() };
    const previous = await posts.recentContent(ctx, automation._id, PREVIOUS_POSTS, post._id);
    const occurrence = describeOccurrence(post.scheduledFor ?? post.createdAt, timezone, !post.scheduledFor);
    let inputTokens: number | null = null;
    let outputTokens: number | null = null;
    let costMicroUsd: number | null = null;
    const add = (total: number | null, value: number | null) =>
      value === null ? total : (total ?? 0) + value;
    for (let round = 0; round < WRITE_ROUNDS; round += 1) {
      const prompt = buildPostPrompt(automation.content, { occurrence, previous, repeated: round > 0 });
      const answer = await deps.callProvider({
        workspaceId: ctx.workspaceId,
        connectionId: automation.ai.connectionId.toString(),
        model: automation.ai.model,
        system: prompt.system,
        user: prompt.user,
        maxTokens: WRITE_MAX_TOKENS,
        responseFormat: { type: 'text' },
        timeoutSeconds: run.timeoutSeconds,
        signal: io.signal,
        log: io.log,
        leaseToken: io.leaseToken,
      });
      inputTokens = add(inputTokens, answer.inputTokens);
      outputTokens = add(outputTokens, answer.outputTokens);
      costMicroUsd = add(costMicroUsd, answer.costMicroUsd);
      let generated: GeneratedPost;
      try {
        generated = parseGeneratedPost(answer.text, automation.content.hashtagCount);
      } catch (err) {
        // An empty answer is usually a passing problem: let the run's retry policy try again.
        throw new ExecutionError('validation', err instanceof Error ? err.message : String(err), true);
      }
      if (!repeatsEarlierPost(generated, previous)) {
        return {
          content: generated,
          prompt,
          usage: {
            connectionId: answer.provider.connectionId,
            connectionName: answer.provider.name,
            providerType: answer.provider.type,
            model: answer.model,
            inputTokens,
            outputTokens,
            costMicroUsd,
          },
        };
      }
      io.log('warn', 'The answer repeated an earlier post; asking for a different one');
    }
    throw validation(
      'The AI repeated an earlier post twice. Add detail to the content source or instructions so there is more to write about.',
    );
  }

  function result(post: SocialPostDoc, prompt: { system: string; user: string } | null): ExecutionResult {
    const usage = post.usage;
    return {
      output: {
        format: 'json',
        text: post.content?.message ?? null,
        json: {
          state: post.state,
          title: post.content?.title ?? null,
          caption: post.content?.caption ?? null,
          hashtags: post.content?.hashtags ?? [],
          imageUrl: post.design?.imageUrl ?? null,
          postId: post.publish.postId,
          postUrl: post.publish.postUrl,
        },
      },
      renderedPrompt: prompt,
      provider: usage
        ? { connectionId: usage.connectionId, name: usage.connectionName, type: usage.providerType }
        : null,
      model: usage?.model ?? null,
      inputTokens: usage?.inputTokens ?? null,
      outputTokens: usage?.outputTokens ?? null,
      costMicroUsd: usage?.costMicroUsd ?? null,
    };
  }

  return {
    async execute({ run, signal, log, leaseToken }: ExecutionContext): Promise<ExecutionResult> {
      const ctx = { workspaceId: run.workspaceId.toString() };
      const automation = await deps.repos.automations.get(ctx, run.target.id);
      if (!automation || automation.archivedAt) throw validation('The automation no longer exists');

      let post = await posts.ensureForRun(ctx, {
        runId: run._id,
        automationId: automation._id,
        triggerId: run.triggerId,
        accountId: automation.accountId,
        scheduledFor: run.scheduledFor,
        contentSource: automation.content.source,
        approvalRequired: automation.approvalRequired,
        state: 'pending',
        startedAt: now(),
        message: 'Started',
        at: now(),
      });
      let prompt: { system: string; user: string } | null = null;
      /** Move on; when another worker moved the post meanwhile, continue from where it is. */
      const move = async (
        to: SocialPostStateName,
        message: string,
        patch: Parameters<typeof posts.transition>[6] = {},
        inc: Parameters<typeof posts.transition>[7] = {},
      ) => {
        const next = await posts.transition(ctx, post._id, BEFORE_PUBLISHING, to, message, now(), patch, inc);
        post = next ?? ((await posts.get(ctx, post._id)) as SocialPostDoc);
        return Boolean(next);
      };

      if (BEFORE_PUBLISHING.includes(post.state)) {
        // Stop means nothing more is published, including a slot that was already queued.
        if (automation.status === 'stopped' && run.source !== 'manual') {
          await move('skipped', 'Skipped: the automation was stopped');
          log('info', 'Skipped: the automation was stopped');
          return result(post, null);
        }
        if (!post.content) {
          await move('generating_content', 'Writing the post');
          const trigger = run.triggerId ? await deps.repos.triggers.get(ctx, run.triggerId.toString()) : null;
          const written = await write(automation, post, run, trigger?.schedule?.timezone ?? 'UTC', {
            signal,
            log,
            leaseToken,
          });
          prompt = written.prompt;
          post =
            (await posts.patch(ctx, post._id, { content: written.content, usage: written.usage })) ?? post;
          log('info', 'Post written', { title: written.content.title });
        }
        if (!post.design) {
          await move('generating_design', 'Choosing the design');
          const urls = automation.design.mode === 'image_urls' ? automation.design.imageUrls : [];
          // Images are used in turn: the first post takes the first one, and so on.
          const index = urls.length
            ? (await posts.countBefore(ctx, automation._id, post.createdAt)) % urls.length
            : 0;
          const design = urls.length
            ? { mode: 'image_urls' as const, imageUrl: urls[index] ?? null }
            : { mode: 'none' as const, imageUrl: null };
          post = (await posts.patch(ctx, post._id, { design })) ?? post;
        }
        if (automation.approvalRequired) {
          if (await move('awaiting_approval', 'Waiting for approval')) log('info', 'Waiting for approval');
        } else {
          await move('publishing', 'Ready to publish', {}, { requests: 1 });
        }
      }

      // An approved post is published by its own job; this run only publishes posts without approval.
      if (post.state === 'publishing' && !post.approval.required) {
        const outcome = await deps.publisher.publish(ctx.workspaceId, post._id, signal, log);
        if (outcome.state === 'busy')
          throw new RetryLaterError(5_000, 'Another worker is publishing this post');
        if (outcome.state === 'failed') {
          throw new ExecutionError(outcome.category, outcome.message, outcome.retryable);
        }
        post = outcome.post ?? post;
      }

      if (post.state === 'needs_verification') {
        // Not retried: sending again could put the same post on the Page twice.
        throw new ExecutionError(
          'unknown',
          post.error?.message ?? 'The publication could not be confirmed. Check the Page.',
          false,
        );
      }
      if (post.state === 'failed') {
        throw new ExecutionError('unknown', post.error?.message ?? 'The post could not be published', false);
      }
      return result(post, prompt);
    },
  };
}
