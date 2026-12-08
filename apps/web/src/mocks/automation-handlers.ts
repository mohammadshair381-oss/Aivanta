// Mock-mode emulation of publishing automations. Schedules use the same schedule math as the API;
// "Post now" and approvals finish at once (there is no worker here), with made-up post links.
import {
  describeSchedule,
  nextFireTimes,
  validateSchedule,
  type WeeklySchedule,
} from '@aivanta/core/schedule';
import {
  type AutomationDetail,
  type AutomationStatus,
  type PublishingAccount,
  type SocialPost,
  apiRoutes,
  approveSocialPostSchema,
  automationActionSchema,
  automationInputSchema,
  createPublishingAccountSchema,
  resolveSocialPostSchema,
  routePattern,
  shareSocialPostSchema,
  updatePublishingAccountSchema,
} from '@aivanta/shared';
import { http, HttpResponse, type HttpHandler } from 'msw';
import type { z } from 'zod';
import type { MockFixtures } from './fixtures';
import { errorResponse, validationError } from './responses';
import { runSummaryOf } from './trigger-handlers';

interface Context {
  data: MockFixtures;
  at: (path: string) => string;
  wait: () => Promise<unknown>;
  scenario: () => 'error' | 'empty' | 'slow' | null;
}

type Input = z.output<typeof automationInputSchema>;
/** What is stored per automation; schedule description, next run and totals are derived. */
interface Stored {
  id: string;
  status: AutomationStatus;
  input: Input;
  createdAt: string;
  updatedAt: string;
}

const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const mask = (token: string) => `${token.slice(0, 3)}…${token.slice(-4)}`;
const message = (title: string, caption: string, hashtags: string[]) =>
  [title, caption, hashtags.join(' ')].filter(Boolean).join('\n\n');

export function automationHandlers({ data, at, wait, scenario }: Context): HttpHandler[] {
  const now = () => new Date();
  let counter = 0;
  const nextId = (prefix: string) => `${prefix}_${Date.now().toString(36)}${(counter += 1)}`;

  const accounts: PublishingAccount[] = [
    {
      id: 'pub_1',
      name: 'Shop Page',
      platform: 'facebook_page',
      pageId: '104857600123456',
      pageName: 'Lahore Leather Co.',
      tokenPreview: 'EAA…9f3c',
      graphApiVersion: null,
      status: 'ok',
      lastCheckedAt: iso(data.generatedAt - 2 * HOUR),
      lastError: null,
      createdAt: iso(data.generatedAt - 30 * 24 * HOUR),
      updatedAt: iso(data.generatedAt - 2 * HOUR),
    },
  ];

  const baseInput = (overrides: Partial<Input>): Input => ({
    name: 'Daily shop posts',
    content: {
      source:
        'Handmade leather wallets, belts and card holders, made to order in Lahore. Free delivery across Pakistan. Orders by message on the Page.',
      category: 'Products',
      language: 'English',
      tone: 'Friendly and plain',
      audience: 'Young professionals',
      instructions: 'End with a question.',
      hashtagCount: 4,
    },
    ai: { connectionId: data.providers[0]?.id ?? 'prov_1', model: null },
    platform: 'facebook_page',
    accountId: 'pub_1',
    design: { mode: 'none', imageUrls: [] },
    approvalRequired: false,
    groups: [
      { name: 'Lahore Makers', url: 'https://www.facebook.com/groups/lahoremakers' },
      { name: 'Handmade Pakistan', url: 'https://www.facebook.com/groups/handmadepk' },
    ],
    schedule: {
      timezone: 'Asia/Karachi',
      slots: [
        { weekdays: [1, 2, 3, 4, 5], time: '09:00', enabled: true },
        { weekdays: [1, 2, 3, 4, 5], time: '18:30', enabled: true },
        { weekdays: [6], time: '11:00', enabled: true },
      ],
      misfirePolicy: 'fire_once',
    },
    activate: false,
    ...overrides,
  });

  const automations: Stored[] = [
    {
      id: 'aut_1',
      status: 'active',
      input: baseInput({}),
      createdAt: iso(data.generatedAt - 14 * 24 * HOUR),
      updatedAt: iso(data.generatedAt - 3 * 24 * HOUR),
    },
    {
      id: 'aut_2',
      status: 'draft',
      input: baseInput({
        name: 'Weekend offers',
        approvalRequired: true,
        groups: [],
        schedule: {
          timezone: 'Asia/Karachi',
          slots: [{ weekdays: [6, 7], time: '10:00', enabled: true }],
          misfirePolicy: 'skip',
        },
      }),
      createdAt: iso(data.generatedAt - 2 * 24 * HOUR),
      updatedAt: iso(data.generatedAt - 2 * 24 * HOUR),
    },
  ];

  const newPost = (automation: Stored, patch: Partial<SocialPost>): SocialPost => {
    const at = patch.createdAt ?? now().toISOString();
    return {
      id: nextId('post'),
      runId: data.runs[0]?.id ?? 'run_1',
      automationId: automation.id,
      triggerId: `trg_${automation.id}`,
      state: 'published',
      scheduledFor: null,
      startedAt: at,
      contentSource: automation.input.content.source,
      content: null,
      design: { mode: automation.input.design.mode, imageUrl: automation.input.design.imageUrls[0] ?? null },
      approval: { required: automation.input.approvalRequired, decision: null, decidedAt: null },
      postId: null,
      postUrl: null,
      publishedAt: null,
      error: null,
      groups: [],
      history: [{ at, state: 'pending', message: 'Started' }],
      createdAt: at,
      updatedAt: at,
      ...patch,
    };
  };
  const written = (title: string, caption: string, hashtags: string[]) => ({
    title,
    caption,
    hashtags,
    message: message(title, caption, hashtags),
  });
  const publish = (automation: Stored, post: SocialPost) => {
    const at = now().toISOString();
    post.postId = `104857600123456_${Date.now()}`;
    post.postUrl = `https://www.facebook.com/${post.postId}`;
    post.publishedAt = at;
    post.state = 'published';
    post.error = null;
    post.groups = automation.input.groups.map((group) => ({ ...group, sharedAt: null }));
    post.history.push({ at, state: 'published', message: 'Published and confirmed on the Page' });
    post.updatedAt = at;
  };

  const first = automations[0] as Stored;
  const posts: SocialPost[] = [
    newPost(first, {
      state: 'needs_verification',
      scheduledFor: iso(data.generatedAt - 5 * HOUR),
      createdAt: iso(data.generatedAt - 5 * HOUR),
      content: written(
        'Small enough for a front pocket',
        'Our slim card holder fits six cards and a few notes. Would you carry it in the front or the back?',
        ['#cardholder', '#leather', '#lahore', '#handmade'],
      ),
      error: {
        category: 'unknown',
        message: 'Facebook did not confirm the post: Facebook did not answer within 30 s',
      },
    }),
    newPost(first, {
      state: 'failed',
      scheduledFor: iso(data.generatedAt - 29 * HOUR),
      createdAt: iso(data.generatedAt - 29 * HOUR),
      content: written(
        'A belt that outlives your jeans',
        'Full-grain leather, one solid buckle. What colour goes with everything you own?',
        ['#belt', '#leather', '#lahore', '#handmade'],
      ),
      error: { category: 'rate_limited', message: 'Facebook refused the post: Page request limit reached' },
    }),
  ];
  for (const [index, hoursAgo] of [14.5, 24, 38.5].entries()) {
    const post = newPost(first, {
      scheduledFor: iso(data.generatedAt - hoursAgo * HOUR),
      createdAt: iso(data.generatedAt - hoursAgo * HOUR),
      content: written(
        ['Cut by hand, one at a time', 'Free delivery across Pakistan', 'Your initials, pressed in'][
          index
        ] as string,
        [
          'Every wallet starts as a single piece of leather on our bench in Lahore. Which colour would you choose?',
          'Order by message and we deliver to your door at no extra cost. Where should we send yours?',
          'We can stamp up to three letters on any wallet. Whose initials would you add?',
        ][index] as string,
        ['#wallet', '#leather', '#lahore', '#handmade'],
      ),
    });
    publish(first, post);
    post.publishedAt = post.createdAt;
    posts.push(post);
  }

  const scheduleOf = (input: Input): WeeklySchedule => ({
    kind: 'weekly',
    slots: input.schedule.slots,
    timezone: input.schedule.timezone,
    startAt: null,
    endAt: null,
    maxRuns: null,
  });

  const detail = (automation: Stored): AutomationDetail => {
    const { input } = automation;
    const own = posts.filter((post) => post.automationId === automation.id);
    const latest = [...own].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    const count = (state: SocialPost['state']) => own.filter((post) => post.state === state).length;
    const upcoming =
      automation.status === 'active'
        ? nextFireTimes(scheduleOf(input), { from: now(), count: 5 }).map((time) => time.toISOString())
        : [];
    const account = accounts.find((a) => a.id === input.accountId);
    return {
      id: automation.id,
      name: input.name,
      status: automation.status,
      contentSource: input.content.source,
      category: input.content.category,
      platform: input.platform,
      account: account ? { id: account.id, name: account.name, pageId: account.pageId } : null,
      schedule: { ...input.schedule, description: describeSchedule(scheduleOf(input)) },
      approvalRequired: input.approvalRequired,
      triggerId: `trg_${automation.id}`,
      nextRunAt: upcoming[0] ?? null,
      lastRunAt: latest?.startedAt ?? null,
      lastState: latest?.state ?? null,
      lastPostUrl: latest?.postUrl ?? null,
      totals: {
        published: count('published'),
        failed: count('failed'),
        needsVerification: count('needs_verification'),
        awaitingApproval: count('awaiting_approval'),
        skipped: count('skipped'),
      },
      updatedAt: automation.updatedAt,
      content: input.content,
      ai: {
        connectionId: input.ai.connectionId,
        connectionName: data.providers.find((p) => p.id === input.ai.connectionId)?.name ?? null,
        model: input.ai.model,
      },
      design: input.design,
      groups: input.groups,
      upcoming,
      createdAt: automation.createdAt,
    };
  };

  const find = (id: unknown) => automations.find((automation) => automation.id === id);
  const findPost = (id: unknown) => posts.find((post) => post.id === id);
  const notFound = (what = 'Automation') => errorResponse(404, 'not_found', `${what} not found`);
  const conflict = (text: string) => errorResponse(409, 'conflict', text);

  /** Parse and check an automation body the way the API does. */
  async function read(request: Request): Promise<Input | Response> {
    const parsed = automationInputSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return validationError(parsed.error);
    const issues = validateSchedule(scheduleOf(parsed.data), { now: now() }).map((issue) => ({
      path: `body.schedule.${issue.field}`,
      message: issue.message,
    }));
    if (!accounts.some((a) => a.id === parsed.data.accountId))
      issues.push({ path: 'body.accountId', message: 'Choose a publishing account' });
    if (!data.providers.some((p) => p.id === parsed.data.ai.connectionId))
      issues.push({ path: 'body.ai.connectionId', message: 'Choose an AI provider connection' });
    return issues.length
      ? errorResponse(400, 'validation_failed', 'Request validation failed', issues)
      : parsed.data;
  }

  return [
    http.get(at(apiRoutes.automations), async () => {
      await wait();
      const mode = scenario();
      if (mode === 'error')
        return errorResponse(500, 'internal_error', 'Simulated server error (mock scenario)');
      return HttpResponse.json({ items: mode === 'empty' ? [] : automations.map(detail) });
    }),
    http.post(at(apiRoutes.automations), async ({ request }) => {
      await wait();
      const input = await read(request);
      if (input instanceof Response) return input;
      const stamp = now().toISOString();
      const automation: Stored = {
        id: nextId('aut'),
        status: input.activate ? 'active' : 'draft',
        input,
        createdAt: stamp,
        updatedAt: stamp,
      };
      automations.unshift(automation);
      return HttpResponse.json(detail(automation), { status: 201 });
    }),
    http.get(at(routePattern(apiRoutes.automation)), async ({ params }) => {
      await wait();
      const automation = find(params.id);
      return automation ? HttpResponse.json(detail(automation)) : notFound();
    }),
    http.put(at(routePattern(apiRoutes.automation)), async ({ params, request }) => {
      await wait();
      const automation = find(params.id);
      if (!automation) return notFound();
      const input = await read(request);
      if (input instanceof Response) return input;
      automation.input = input;
      automation.updatedAt = now().toISOString();
      return HttpResponse.json(detail(automation));
    }),
    http.delete(at(routePattern(apiRoutes.automation)), async ({ params }) => {
      await wait();
      const index = automations.findIndex((automation) => automation.id === params.id);
      if (index < 0) return notFound();
      automations.splice(index, 1);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post(at(routePattern(apiRoutes.automationStatus)), async ({ params, request }) => {
      await wait();
      const automation = find(params.id);
      if (!automation) return notFound();
      const parsed = automationActionSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      const { action } = parsed.data;
      automation.status = action === 'pause' ? 'paused' : action === 'stop' ? 'stopped' : 'active';
      if (action === 'stop') {
        for (const post of posts) {
          if (post.automationId === automation.id && post.state === 'awaiting_approval') {
            post.state = 'skipped';
            post.history.push({
              at: now().toISOString(),
              state: 'skipped',
              message: 'The automation was stopped',
            });
          }
        }
      }
      automation.updatedAt = now().toISOString();
      return HttpResponse.json(detail(automation));
    }),
    http.post(at(routePattern(apiRoutes.automationRun)), async ({ params }) => {
      await wait();
      const automation = find(params.id);
      if (!automation) return notFound();
      const number = posts.filter((post) => post.automationId === automation.id).length + 1;
      const post = newPost(automation, {
        content: written(
          `Post ${number} from ${automation.input.name}`,
          `A new angle on: ${automation.input.content.source.slice(0, 120)}`,
          ['#new', '#post'].slice(0, automation.input.content.hashtagCount),
        ),
      });
      if (automation.input.approvalRequired) {
        post.state = 'awaiting_approval';
        post.history.push({
          at: post.createdAt,
          state: 'awaiting_approval',
          message: 'Waiting for approval',
        });
      } else publish(automation, post);
      posts.unshift(post);
      const run = data.runs[0];
      if (!run) return errorResponse(500, 'internal_error', 'No mock run available');
      return HttpResponse.json({ run: runSummaryOf(run), duplicate: false }, { status: 201 });
    }),
    http.get(at(routePattern(apiRoutes.automationExecutions)), async ({ params }) => {
      await wait();
      if (!find(params.id)) return notFound();
      const items = posts.filter((post) => post.automationId === params.id);
      return HttpResponse.json({ items, total: items.length, page: 1, pageSize: 100 });
    }),
    http.get(at(routePattern(apiRoutes.socialPost)), async ({ params }) => {
      await wait();
      const post = findPost(params.id);
      return post ? HttpResponse.json(post) : notFound('Execution');
    }),
    http.post(at(routePattern(apiRoutes.socialPostApprove)), async ({ params, request }) => {
      await wait();
      const post = findPost(params.id);
      const automation = find(post?.automationId);
      if (!post || !automation) return notFound('Execution');
      if (post.state !== 'awaiting_approval' || !post.content)
        return conflict('This post is not waiting for approval');
      const parsed = approveSocialPostSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      post.content = written(
        parsed.data.title ?? post.content.title,
        parsed.data.caption ?? post.content.caption,
        parsed.data.hashtags ?? post.content.hashtags,
      );
      post.approval = { required: true, decision: 'approved', decidedAt: now().toISOString() };
      publish(automation, post);
      return HttpResponse.json(post);
    }),
    http.post(at(routePattern(apiRoutes.socialPostReject)), async ({ params }) => {
      await wait();
      const post = findPost(params.id);
      if (!post) return notFound('Execution');
      if (post.state !== 'awaiting_approval') return conflict('This post is not waiting for approval');
      post.state = 'skipped';
      post.approval = { required: true, decision: 'rejected', decidedAt: now().toISOString() };
      post.history.push({ at: now().toISOString(), state: 'skipped', message: 'Rejected' });
      return HttpResponse.json(post);
    }),
    http.post(at(routePattern(apiRoutes.socialPostResolve)), async ({ params, request }) => {
      await wait();
      const post = findPost(params.id);
      const automation = find(post?.automationId);
      if (!post || !automation) return notFound('Execution');
      if (post.state !== 'needs_verification') return conflict('This post is not waiting to be checked');
      const parsed = resolveSocialPostSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      const stamp = now().toISOString();
      if (parsed.data.outcome === 'not_published') {
        post.state = 'failed';
        post.error = { category: 'unknown', message: 'The post did not reach the Page' };
        post.history.push({ at: stamp, state: 'failed', message: 'Marked as not published by a person' });
      } else if (parsed.data.outcome === 'check_again') {
        post.history.push({
          at: stamp,
          state: 'needs_verification',
          message: 'Checked again: the post was not found on the Page',
        });
      } else {
        publish(automation, post);
        if (parsed.data.outcome === 'published') post.postUrl = parsed.data.postUrl;
      }
      post.updatedAt = stamp;
      return HttpResponse.json(post);
    }),
    http.post(at(routePattern(apiRoutes.socialPostShare)), async ({ params, request }) => {
      await wait();
      const post = findPost(params.id);
      if (!post) return notFound('Execution');
      const parsed = shareSocialPostSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      const group = post.groups.find((candidate) => candidate.url === parsed.data.url);
      if (!group) return notFound('Group');
      group.sharedAt = parsed.data.shared ? now().toISOString() : null;
      return HttpResponse.json(post);
    }),

    http.get(at(apiRoutes.publishingAccounts), async () => {
      await wait();
      return HttpResponse.json({ items: accounts });
    }),
    http.post(at(apiRoutes.publishingAccounts), async ({ request }) => {
      await wait();
      const parsed = createPublishingAccountSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      if (accounts.some((a) => a.name.toLowerCase() === parsed.data.name.toLowerCase()))
        return conflict('A publishing account with this name already exists');
      const stamp = now().toISOString();
      const account: PublishingAccount = {
        id: nextId('pub'),
        name: parsed.data.name,
        platform: parsed.data.platform,
        pageId: parsed.data.pageId,
        pageName: null,
        tokenPreview: mask(parsed.data.accessToken),
        graphApiVersion: parsed.data.graphApiVersion,
        status: 'untested',
        lastCheckedAt: null,
        lastError: null,
        createdAt: stamp,
        updatedAt: stamp,
      };
      accounts.push(account);
      return HttpResponse.json(account, { status: 201 });
    }),
    http.put(at(routePattern(apiRoutes.publishingAccount)), async ({ params, request }) => {
      await wait();
      const account = accounts.find((a) => a.id === params.id);
      if (!account) return notFound('Publishing account');
      const parsed = updatePublishingAccountSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      account.name = parsed.data.name;
      account.pageId = parsed.data.pageId;
      account.graphApiVersion = parsed.data.graphApiVersion;
      if (parsed.data.accessToken) {
        account.tokenPreview = mask(parsed.data.accessToken);
        account.status = 'untested';
        account.pageName = null;
        account.lastError = null;
      }
      account.updatedAt = now().toISOString();
      return HttpResponse.json(account);
    }),
    http.post(at(routePattern(apiRoutes.publishingAccountCheck)), async ({ params }) => {
      await wait();
      const account = accounts.find((a) => a.id === params.id);
      if (!account) return notFound('Publishing account');
      account.status = 'ok';
      account.pageName = account.pageName ?? `Page ${account.pageId.slice(-4)}`;
      account.lastCheckedAt = now().toISOString();
      account.lastError = null;
      return HttpResponse.json({ ok: true, message: null, account });
    }),
    http.delete(at(routePattern(apiRoutes.publishingAccount)), async ({ params }) => {
      await wait();
      const index = accounts.findIndex((a) => a.id === params.id);
      if (index < 0) return notFound('Publishing account');
      const used = automations.filter((automation) => automation.input.accountId === params.id).length;
      if (used > 0)
        return conflict(
          `${used} automation${used === 1 ? ' publishes' : 's publish'} through this account. Change or delete ${used === 1 ? 'it' : 'them'} first.`,
        );
      accounts.splice(index, 1);
      return new HttpResponse(null, { status: 204 });
    }),
  ];
}
