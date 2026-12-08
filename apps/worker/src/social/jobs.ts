// Work on social posts outside their run:
//  - the `social_publish` job publishes a post after approval, or re-checks / re-publishes one at
//    its owner's request;
//  - after a run ends without success, its post is settled so no post is left "in progress".
import type { Repositories, RunDoc } from '@aivanta/db';
import type { ClaimedJob, JobQueue } from '@aivanta/queue';
import type { Logger } from 'pino';
import type { Publisher } from './publisher';

export interface SocialJobDependencies {
  repos: Pick<Repositories, 'socialPosts'>;
  queue: JobQueue;
  publisher: Publisher;
  logger: Logger;
  now?: () => Date;
}

const BUSY_DELAY_MS = 5_000;
const RETRY_BASE_MS = 60_000;

export function createSocialPublishHandler(deps: SocialJobDependencies) {
  const now = deps.now ?? (() => new Date());
  const log = deps.logger.child({ component: 'social-publish' });

  return async function publish(job: ClaimedJob, signal: AbortSignal): Promise<void> {
    const postId = typeof job.payload.postId === 'string' ? job.payload.postId : '';
    if (!/^[a-f0-9]{24}$/i.test(postId)) {
      await deps.queue.fail(job.id, job.leaseToken, { error: 'The job has no post ID', retryAt: null });
      return;
    }
    const ctx = { workspaceId: job.workspaceId };
    const outcome = await deps.publisher.publish(job.workspaceId, postId, signal, (level, message, data) =>
      log[level]({ postId, ...data }, message),
    );
    if (outcome.state === 'busy') {
      await deps.queue.release(job.id, job.leaseToken, new Date(now().getTime() + BUSY_DELAY_MS));
      return;
    }
    if (outcome.state === 'failed' && outcome.retryable) {
      if (job.attempt < job.maxAttempts) {
        const retryAt = new Date(now().getTime() + RETRY_BASE_MS * 2 ** (job.attempt - 1));
        await deps.queue.fail(job.id, job.leaseToken, { error: outcome.message, retryAt });
        return;
      }
      // Out of attempts and nothing was posted: the post fails; its owner can run the automation again.
      await deps.repos.socialPosts.transition(ctx, postId, ['publishing'], 'failed', outcome.message, now(), {
        error: { category: outcome.category, message: outcome.message },
      });
      await deps.queue.fail(job.id, job.leaseToken, { error: outcome.message, retryAt: null });
      return;
    }
    await deps.queue.complete(job.id, job.leaseToken);
  };
}

/**
 * Called once a run has ended. A run that did not succeed leaves its post failed (or skipped when
 * the run was cancelled) — except a post that was being sent when the run ended: whether it reached
 * the Page is unknown, so it waits for a person to check.
 */
export async function settleSocialPostAfterRun(
  repos: Pick<Repositories, 'socialPosts' | 'automations'>,
  run: RunDoc,
  at: Date,
): Promise<void> {
  if (run.target.type !== 'social_post' || run.status === 'succeeded') return;
  const ctx = { workspaceId: run.workspaceId.toString() };
  const cancelled = run.status === 'cancelled';
  const message = cancelled
    ? 'The run was cancelled'
    : (run.error?.message ?? (run.status === 'timed_out' ? 'The run took too long' : 'The run failed'));
  const error = cancelled ? null : { category: run.error?.category ?? 'unknown', message };
  const state = cancelled ? ('skipped' as const) : ('failed' as const);
  const post = await repos.socialPosts.getByRun(ctx, run._id);
  if (!post) {
    // The run ended before it could start on a post (for example a deleted automation).
    const automation = await repos.automations.get(ctx, run.target.id);
    if (!automation) return;
    await repos.socialPosts.ensureForRun(ctx, {
      runId: run._id,
      automationId: automation._id,
      triggerId: run.triggerId,
      accountId: automation.accountId,
      scheduledFor: run.scheduledFor,
      contentSource: automation.content.source,
      approvalRequired: automation.approvalRequired,
      state,
      startedAt: run.startedAt,
      error,
      message,
      at,
    });
    return;
  }
  // Only the run's own publish request (the first) is settled here: a later one was made by a
  // person (check again, publish again) and belongs to its publish job.
  const own = { maxRequests: 1 };
  if (post.state === 'publishing' && !post.approval.required && post.publish.attemptedAt) {
    const text = `The run ended while the post was being sent (${message}). Check the Page before publishing again.`;
    await repos.socialPosts.transition(
      ctx,
      post._id,
      ['publishing'],
      'needs_verification',
      text,
      at,
      { error: { category: 'unknown', message: text } },
      own,
    );
    return;
  }
  const open = ['pending', 'generating_content', 'generating_design'] as const;
  await repos.socialPosts.transition(
    ctx,
    post._id,
    post.approval.required ? open : [...open, 'publishing'],
    state,
    message,
    at,
    { error },
    own,
  );
}
