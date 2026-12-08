// Publishing one post to its account and confirming it, shared by the run executor (posts without
// approval) and the publish job (approved posts, re-checks).
//
// The platform gives no idempotency key, so a post is never sent twice by accident:
//  - the attempt is recorded (`publish.attemptedAt`) before the request leaves, with compare-and-set;
//  - an attempt on record without a post ID means "outcome unknown": the Page is searched for the
//    post, and when that does not settle it the post is parked as `needs_verification` for a person;
//  - `published` is only ever written after the post was read back from the Page.
import { type FacebookPageAuth, type FacebookPageClient, type Keyring } from '@aivanta/core';
import { type Repositories, type SocialPostDoc, publishingTokenAad } from '@aivanta/db';
import type { ErrorCategory, ExecutionLog } from '../engine/executor';

export interface PublisherDependencies {
  repos: Pick<Repositories, 'socialPosts' | 'publishingAccounts' | 'automations'>;
  keyring: Keyring | null;
  facebook: FacebookPageClient;
  now?: () => Date;
}

export type PublishOutcome =
  | { state: 'published'; post: SocialPostDoc }
  | { state: 'needs_verification'; post: SocialPostDoc; message: string }
  /** Nothing was posted. `retryable`: the same post can be sent again later (the post stays in `publishing`). */
  | { state: 'failed'; category: ErrorCategory; message: string; retryable: boolean }
  /** Another worker is sending this post right now. */
  | { state: 'busy' }
  /** The post was not in `publishing` (already settled, or moved on meanwhile). */
  | { state: 'settled'; post: SocialPostDoc | null };

export interface Publisher {
  /** Publish (or finish confirming) a post that is in the `publishing` state. */
  publish(
    workspaceId: string,
    postId: string | SocialPostDoc['_id'],
    signal: AbortSignal | undefined,
    log: ExecutionLog,
  ): Promise<PublishOutcome>;
}

/** How far back the Page is searched for a post whose first attempt has an unknown outcome. */
const SEARCH_BACK_MS = 10 * 60_000;

export function createPublisher(deps: PublisherDependencies): Publisher {
  const now = deps.now ?? (() => new Date());
  const posts = deps.repos.socialPosts;

  return {
    async publish(workspaceId, postId, signal, log) {
      const ctx = { workspaceId };
      const post = await posts.get(ctx, postId);
      if (!post || post.state !== 'publishing' || !post.content) return { state: 'settled', post };
      const message = post.content.message;

      const settled = async (): Promise<PublishOutcome> => ({
        state: 'settled',
        post: await posts.get(ctx, postId),
      });

      /** Nothing was posted and it cannot be retried: the post fails. */
      const fail = async (category: ErrorCategory, text: string): Promise<PublishOutcome> => {
        const next = await posts.transition(ctx, postId, ['publishing'], 'failed', text, now(), {
          error: { category, message: text },
          publish: { attemptedAt: null },
        });
        return next ? { state: 'failed', category, message: text, retryable: false } : settled();
      };

      const park = async (text: string): Promise<PublishOutcome> => {
        log('warn', text);
        const next = await posts.transition(ctx, postId, ['publishing'], 'needs_verification', text, now(), {
          error: { category: 'unknown', message: text },
        });
        return next ? { state: 'needs_verification', post: next, message: text } : settled();
      };

      const account = await deps.repos.publishingAccounts.getWithSecret(ctx, post.publish.accountId);
      if (!account?.encryptedAccessToken)
        return fail('validation', 'The publishing account no longer exists');
      if (!deps.keyring) return fail('auth', 'TRIGGERX_MASTER_KEY is not configured on the worker');
      let auth: FacebookPageAuth;
      try {
        auth = {
          pageId: account.pageId,
          accessToken: deps.keyring.decrypt(
            account.encryptedAccessToken,
            publishingTokenAad(account.workspaceId, account._id),
          ),
          graphApiVersion: account.graphApiVersion,
        };
      } catch {
        return fail('auth', 'The stored Page access token could not be decrypted');
      }

      /** Read the post back from the Page; only then is it `published`. */
      const confirm = async (
        found: { postId: string; url: string },
        how: string,
      ): Promise<PublishOutcome> => {
        const automation = await deps.repos.automations.get(ctx, post.automationId);
        const next = await posts.transition(ctx, postId, ['publishing'], 'published', how, now(), {
          error: null,
          publish: { postId: found.postId, postUrl: found.url, publishedAt: now() },
          groups: (automation?.groups ?? []).map((group) => ({
            name: group.name,
            url: group.url,
            sharedAt: null,
          })),
        });
        if (!next) return settled();
        log('info', how, { postUrl: found.url });
        return { state: 'published', post: next };
      };

      const verify = async (knownPostId: string): Promise<PublishOutcome> => {
        const read = await deps.facebook.getPost(auth, knownPostId, signal);
        if (read.kind === 'ok') return confirm(read.value, 'Published and confirmed on the Page');
        return park(
          `Facebook accepted the post (ID ${knownPostId}) but it could not be read back to confirm it: ${read.message}`,
        );
      };

      // A post ID on record only needs confirming.
      if (post.publish.postId) return verify(post.publish.postId);

      // An earlier attempt may have reached the Page (a crash or lost connection mid-request):
      // look for the post instead of sending it again.
      if (post.publish.attemptedAt) {
        const search = await deps.facebook.findPost(
          auth,
          { message, since: new Date(post.publish.attemptedAt.getTime() - SEARCH_BACK_MS) },
          signal,
        );
        if (search.kind === 'ok' && search.value) {
          return confirm(search.value, 'Found on the Page after an interrupted attempt');
        }
        return park(
          search.kind === 'ok'
            ? 'An earlier attempt to publish was interrupted and the post was not found on the Page. Check the Page before publishing again.'
            : `An earlier attempt to publish was interrupted and the Page could not be checked: ${search.message}`,
        );
      }

      if (!(await posts.markPublishAttempt(ctx, postId, now()))) return { state: 'busy' };
      log('info', 'Publishing to the Facebook Page', {
        account: account.name,
        withImage: Boolean(post.design?.imageUrl),
      });
      const sent = await deps.facebook.publishPost(
        auth,
        { message, imageUrl: post.design?.imageUrl ?? null },
        signal,
      );
      if (sent.kind === 'ok') {
        await posts.patch(ctx, postId, { publish: { postId: sent.value.postId } });
        return verify(sent.value.postId);
      }
      if (sent.kind === 'unknown') return park(`Facebook did not confirm the post: ${sent.message}`);
      if (sent.kind === 'not_sent') {
        // The request never left, so the attempt is taken off the record and can be repeated.
        await posts.patch(ctx, postId, { publish: { attemptedAt: null } });
        return { state: 'failed', category: 'network', message: sent.message, retryable: true };
      }
      const text = `Facebook refused the post: ${sent.message}`;
      if (sent.retryable) {
        await posts.patch(ctx, postId, { publish: { attemptedAt: null } });
        return { state: 'failed', category: 'rate_limited', message: text, retryable: true };
      }
      return fail(sent.auth ? 'auth' : 'invalid_request', text);
    },
  };
}
