// Shared setup for the social publishing tests: a publishing account with an encrypted token, an
// automation with its weekly trigger, a scripted AI adapter and an in-memory "Facebook Page".
import { type FacebookPageClient, type GraphResult, Keyring, generateMasterKey } from '@aivanta/core';
import {
  type AutomationDoc,
  type RunDoc,
  type SocialPostDoc,
  type TriggerDoc,
  fireTrigger,
  publishingTokenAad,
} from '@aivanta/db';
import { JOB_TYPES, runJob } from '@aivanta/queue';
import type { GenerateRequest, ProviderAdapter } from '@aivanta/providers';
import { Types } from 'mongoose';
import { type Engine, createEngine } from '../engine/engine';
import { createProviderCaller } from '../engine/provider-call';
import { ENGINE_DEFAULTS, type Harness, silent } from '../engine/test-fixtures';
import { createSocialPublishHandler } from './jobs';
import { createPublisher } from './publisher';
import { createSocialPostExecutor } from './social-executor';

export const KEYRING = Keyring.fromStrings(generateMasterKey('test'));
export const PAGE_TOKEN = 'EAAB-test-page-access-token-0001';

/** An AI provider that answers from a script, or with a new numbered post when the script is empty. */
export function scriptedAi() {
  const requests: GenerateRequest[] = [];
  const script: Array<string | Error> = [];
  let counter = 0;
  const createAdapter = (): ProviderAdapter =>
    ({
      type: 'mock',
      async generate(request: GenerateRequest) {
        requests.push(request);
        const next = script.shift();
        if (next instanceof Error) throw next;
        if (next === undefined) counter += 1;
        return {
          text:
            next ??
            JSON.stringify({
              title: `Idea ${counter}`,
              caption: `Caption number ${counter} about handmade wallets.`,
              hashtags: ['#wallets', '#lahore'],
            }),
          finishReason: 'stop',
          model: request.model,
          usage: { inputTokens: 100, outputTokens: 40 },
          latencyMs: 1,
        };
      },
    }) as unknown as ProviderAdapter;
  return { requests, script, createAdapter };
}

export type PageMode =
  | 'ok'
  /** Meta refuses the post (permissions): nothing is posted. */
  | 'reject'
  /** One rate-limit refusal, then back to normal. */
  | 'rate_limit_once'
  /** The request never leaves once, then back to normal. */
  | 'not_sent_once'
  /** The post is created but the answer is lost (time-out after sending). */
  | 'lost_answer'
  /** A server error: nothing is posted, but the caller cannot know. */
  | 'server_error';

/** An in-memory Page: what was really posted, and how often each call was made. */
export function fakePage() {
  const posts: Array<{ id: string; message: string; imageUrl: string | null }> = [];
  const calls = { publish: 0, get: 0, find: 0 };
  const state = { mode: 'ok' as PageMode, readable: true };
  const add = (message: string, imageUrl: string | null) => {
    const id = `1234567890_${posts.length + 1}`;
    posts.push({ id, message, imageUrl });
    return id;
  };
  const found = (post: { id: string }) => ({
    postId: post.id,
    url: `https://www.facebook.com/${post.id}`,
    createdAt: null,
  });
  const client: FacebookPageClient = {
    checkPage: async () => ({ kind: 'ok', value: { id: '1234567890', name: 'Test Page' } }),
    async publishPost(_auth, post): Promise<GraphResult<{ postId: string }>> {
      calls.publish += 1;
      const mode = state.mode;
      if (mode === 'reject') {
        return {
          kind: 'rejected',
          status: 403,
          code: 200,
          message: 'Permissions error',
          retryable: false,
          auth: true,
        };
      }
      if (mode === 'rate_limit_once') {
        state.mode = 'ok';
        return {
          kind: 'rejected',
          status: 400,
          code: 32,
          message: 'Page request limit reached',
          retryable: true,
          auth: false,
        };
      }
      if (mode === 'not_sent_once') {
        state.mode = 'ok';
        return { kind: 'not_sent', message: 'Could not reach Facebook: ECONNREFUSED' };
      }
      if (mode === 'server_error') return { kind: 'unknown', message: 'An unknown error occurred' };
      const id = add(post.message, post.imageUrl);
      if (mode === 'lost_answer') return { kind: 'unknown', message: 'Facebook did not answer within 30 s' };
      return { kind: 'ok', value: { postId: id } };
    },
    async getPost(_auth, postId) {
      calls.get += 1;
      const post = posts.find((p) => p.id === postId);
      if (!state.readable || !post) return { kind: 'unknown', message: 'Service temporarily unavailable' };
      return { kind: 'ok', value: found(post) };
    },
    async findPost(_auth, query) {
      calls.find += 1;
      if (!state.readable) return { kind: 'unknown', message: 'Service temporarily unavailable' };
      const post = posts.find((p) => p.message === query.message);
      return { kind: 'ok', value: post ? found(post) : null };
    },
  };
  return { posts, calls, state, client, add };
}

export interface SocialHarness extends Harness {
  automation: AutomationDoc;
  trigger: TriggerDoc;
  accountId: Types.ObjectId;
  ai: ReturnType<typeof scriptedAi>;
  page: ReturnType<typeof fakePage>;
  startEngine(workerId?: string): Engine;
}

export interface SocialOptions {
  approvalRequired?: boolean;
  imageUrls?: string[];
  maxAttempts?: number;
  groups?: Array<{ name: string; url: string }>;
}

/** An account, an automation and its weekly trigger (09:00 and 18:00 every day, Karachi time). */
export async function createAutomation(h: Harness, options: SocialOptions = {}): Promise<SocialHarness> {
  const accountId = new Types.ObjectId();
  await h.repos.publishingAccounts.create(h.ctx, {
    id: accountId,
    name: `Page ${accountId.toString().slice(-4)}`,
    platform: 'facebook_page',
    pageId: '1234567890',
    encryptedAccessToken: KEYRING.encrypt(PAGE_TOKEN, publishingTokenAad(h.ctx.workspaceId, accountId)),
    tokenPreview: 'EAA…0001',
    graphApiVersion: null,
    createdBy: null,
  });
  const automationId = new Types.ObjectId();
  const triggerId = new Types.ObjectId();
  const automation = await h.repos.automations.create(h.ctx, {
    id: automationId,
    triggerId,
    status: 'active',
    name: 'Wallet posts',
    content: {
      source: 'Handmade leather wallets, made to order in Lahore.',
      category: 'Products',
      language: 'English',
      tone: 'friendly',
      audience: 'young professionals',
      instructions: '',
      hashtagCount: 2,
    },
    ai: { connectionId: h.connectionId, model: null },
    platform: 'facebook_page',
    accountId,
    design: options.imageUrls?.length
      ? { mode: 'image_urls', imageUrls: options.imageUrls }
      : { mode: 'none', imageUrls: [] },
    approvalRequired: options.approvalRequired ?? false,
    groups: options.groups ?? [],
    createdBy: null,
  });
  const maxAttempts = options.maxAttempts ?? 3;
  const everyDay = [1, 2, 3, 4, 5, 6, 7];
  const trigger = await h.repos.triggers.create(
    h.ctx,
    triggerId,
    {
      name: automation.name,
      description: '',
      tags: ['automation'],
      enabled: true,
      type: 'schedule',
      schedule: {
        kind: 'weekly',
        cron: null,
        intervalSeconds: null,
        runAt: null,
        slots: [
          { weekdays: everyDay, time: '09:00', enabled: true },
          { weekdays: everyDay, time: '18:00', enabled: true },
        ],
        timezone: 'Asia/Karachi',
        startAt: null,
        endAt: null,
        maxRuns: null,
        misfirePolicy: 'fire_once',
        catchUpLimit: 10,
        jitterSeconds: 0,
      },
      event: null,
      webhook: null,
      target: { type: 'social_post', id: automationId, versionPolicy: 'latest', version: null },
      inputMapping: {},
      retry: { maxAttempts, backoff: 'fixed', initialDelaySeconds: 1, maxDelaySeconds: 1 },
      timeoutSeconds: 30,
      concurrencyPolicy: 'queue',
      outputActions: [{ type: 'store' }],
      nextFireAt: null,
      nextDueAt: null,
      updatedBy: null,
    },
    null,
  );
  const ai = scriptedAi();
  const page = fakePage();
  const publisher = createPublisher({ repos: h.repos, keyring: KEYRING, facebook: page.client });
  return {
    ...h,
    automation,
    trigger,
    accountId,
    ai,
    page,
    startEngine(workerId = 'w1') {
      const engine = createEngine({
        config: { ...ENGINE_DEFAULTS, workerId },
        queue: h.queue,
        repos: h.repos,
        executors: {
          social_post: createSocialPostExecutor({
            repos: h.repos,
            callProvider: createProviderCaller({
              repos: h.repos,
              keyring: KEYRING,
              createAdapter: ai.createAdapter,
            }),
            publisher,
          }),
        },
        logger: silent,
        random: () => 0.5,
        socialPublish: createSocialPublishHandler({
          repos: h.repos,
          queue: h.queue,
          publisher,
          logger: silent,
        }),
      });
      engine.start();
      return engine;
    },
  };
}

/** One occurrence, created the way the scheduler (a slot) or "Run now" (no slot) creates it. */
export async function fire(s: SocialHarness, scheduledFor: Date | null = null): Promise<RunDoc> {
  const trigger = (await s.repos.triggers.get(s.ctx, s.trigger._id.toString())) as TriggerDoc;
  const { run } = await fireTrigger(s.repos, s.ctx, {
    trigger,
    source: scheduledFor ? 'schedule' : 'manual',
    idempotencyKey: scheduledFor
      ? `schedule:${trigger._id.toString()}:${scheduledFor.toISOString()}`
      : `manual:${new Types.ObjectId().toString()}`,
    firedAt: scheduledFor ?? new Date(),
    scheduledFor,
  });
  await s.queue.enqueue(
    runJob({
      id: run._id.toString(),
      workspaceId: s.ctx.workspaceId,
      maxAttempts: run.maxAttempts,
      targetType: run.target.type,
    }),
  );
  return run;
}

export const postOf = (s: SocialHarness, run: Pick<RunDoc, '_id'>) =>
  s.repos.socialPosts.getByRun(s.ctx, run._id) as Promise<SocialPostDoc>;

/** What the API does when a person approves, re-checks or re-publishes: move the post, queue the job. */
export async function requestPublish(
  s: SocialHarness,
  post: SocialPostDoc,
  from: SocialPostDoc['state'],
  patch: Parameters<SocialHarness['repos']['socialPosts']['transition']>[6] = {},
): Promise<SocialPostDoc> {
  const next = (await s.repos.socialPosts.transition(
    s.ctx,
    post._id,
    [from],
    'publishing',
    'Requested by a person',
    new Date(),
    patch,
    { requests: 1 },
  )) as SocialPostDoc;
  await s.queue.enqueue({
    id: `social:${next._id.toString()}:${next.publish.requests}`,
    workspaceId: s.ctx.workspaceId,
    type: JOB_TYPES.socialPublish,
    payload: { postId: next._id.toString() },
    maxAttempts: 3,
  });
  return next;
}
