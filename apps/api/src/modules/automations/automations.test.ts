// Publishing automations over the API: accounts, create/edit, start/pause/stop/resume, run now,
// executions (approve, reject, resolve, sharing checklist), delete, roles.
import type { FacebookPageClient } from '@aivanta/core';
import type { SocialPostDoc } from '@aivanta/db';
import type { TestDatabase } from '@aivanta/db/testing';
import {
  type AutomationDetail,
  type AutomationInput,
  type PublishingAccount,
  type SocialPost,
  apiRoutes,
} from '@aivanta/shared';
import type { Express } from 'express';
import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import {
  type TestApp,
  type TestClient,
  addMember,
  bootstrapAdmin,
  buildTestApp,
  clearDatabase,
  openTestDatabase,
} from '../../test-helpers';

const PAGE_TOKEN = 'EAAB-secret-page-access-token-9876';
let db: TestDatabase;
let app: Express;
let repos: TestApp['repos'];
let queue: TestApp['queue'];
let admin: TestClient;
let connectionId: string;
let account: PublishingAccount;
let clock = new Date('2099-03-01T10:00:00Z'); // a Sunday
const page = { ok: true, checks: [] as string[] };

/** Stands in for Meta's Graph API: the API only ever asks it for the Page's name. */
const facebook: FacebookPageClient = {
  async checkPage(auth) {
    page.checks.push(auth.accessToken);
    return page.ok
      ? { kind: 'ok', value: { id: auth.pageId, name: 'Lahore Leather' } }
      : {
          kind: 'rejected',
          status: 400,
          code: 190,
          message: 'Error validating access token',
          retryable: false,
          auth: true,
        };
  },
  publishPost: async () => ({ kind: 'unknown', message: 'not used by the API' }),
  getPost: async () => ({ kind: 'unknown', message: 'not used by the API' }),
  findPost: async () => ({ kind: 'unknown', message: 'not used by the API' }),
};

const WEEKDAYS = [1, 2, 3, 4, 5];
const body = (overrides: Partial<AutomationInput> = {}): AutomationInput => ({
  name: 'Wallet posts',
  content: {
    source: 'Handmade leather wallets, made to order in Lahore.',
    category: 'Products',
    language: 'English',
    tone: 'friendly',
    audience: 'young professionals',
    instructions: '',
    hashtagCount: 3,
  },
  ai: { connectionId, model: 'mock-echo' },
  accountId: account.id,
  schedule: {
    timezone: 'UTC',
    slots: [
      { weekdays: WEEKDAYS, time: '09:00', enabled: true },
      { weekdays: WEEKDAYS, time: '17:00', enabled: true },
      { weekdays: [6], time: '11:30', enabled: true },
    ],
    misfirePolicy: 'fire_once',
  },
  ...overrides,
});

async function create(
  client: TestClient,
  overrides: Partial<AutomationInput> = {},
): Promise<AutomationDetail> {
  const res = await client.write('post', apiRoutes.automations, body(overrides));
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as AutomationDetail;
}
const act = (client: TestClient, id: string, action: string) =>
  client.write('post', apiRoutes.automationStatus(id), { action });
const storedTrigger = (id: string) =>
  db.models.Trigger.findOne({ _id: new Types.ObjectId(id) })
    .setOptions({ crossWorkspace: true })
    .lean();
const ctx = () => ({ workspaceId: admin.me?.workspace.id as string });

/** A post as the worker leaves it, in the given state. */
async function seedPost(
  automation: AutomationDetail,
  state: SocialPostDoc['state'],
  patch: Parameters<TestApp['repos']['socialPosts']['transition']>[6] = {},
): Promise<SocialPostDoc> {
  const post = await repos.socialPosts.ensureForRun(ctx(), {
    runId: new Types.ObjectId(),
    automationId: new Types.ObjectId(automation.id),
    triggerId: new Types.ObjectId(automation.triggerId),
    accountId: new Types.ObjectId(account.id),
    scheduledFor: new Date('2099-03-02T09:00:00Z'),
    contentSource: automation.contentSource,
    approvalRequired: automation.approvalRequired,
    state: 'pending',
    startedAt: clock,
    message: 'Started',
    at: clock,
  });
  return (await repos.socialPosts.transition(ctx(), post._id, ['pending'], state, `Now ${state}`, clock, {
    content: {
      title: 'Made to order',
      caption: 'Each wallet is cut by hand.',
      hashtags: ['#leather'],
      message: 'Made to order\n\nEach wallet is cut by hand.\n\n#leather',
    },
    design: { mode: 'none', imageUrl: null },
    ...patch,
  })) as SocialPostDoc;
}

beforeAll(async () => {
  db = await openTestDatabase(inject('mongoUri'), 'api_automations');
});

afterAll(async () => {
  await db.dropAndClose();
});

beforeEach(async () => {
  clock = new Date('2099-03-01T10:00:00Z');
  page.ok = true;
  page.checks = [];
  await clearDatabase(db);
  ({ app, repos, queue } = await buildTestApp(db, { now: () => clock, random: () => 0.5, facebook }));
  admin = await bootstrapAdmin(app);
  const provider = await admin.write('post', apiRoutes.providers, { name: 'Mock', type: 'mock' });
  expect(provider.status, JSON.stringify(provider.body)).toBe(201);
  connectionId = provider.body.id;
  const created = await admin.write('post', apiRoutes.publishingAccounts, {
    name: 'Lahore Leather Page',
    pageId: '1234567890',
    accessToken: PAGE_TOKEN,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  account = created.body;
});

describe('publishing accounts', () => {
  it('stores the token encrypted and never returns it', async () => {
    expect(account).toMatchObject({
      name: 'Lahore Leather Page',
      platform: 'facebook_page',
      pageId: '1234567890',
      pageName: null,
      tokenPreview: 'EAA…9876',
      graphApiVersion: null,
      status: 'untested',
    });
    expect(JSON.stringify(account)).not.toContain(PAGE_TOKEN);
    const listed = await admin.get(apiRoutes.publishingAccounts);
    expect(JSON.stringify(listed.body)).not.toContain(PAGE_TOKEN);
    const raw = await db.models.PublishingAccount.findOne({ _id: new Types.ObjectId(account.id) })
      .setOptions({ crossWorkspace: true })
      .select('+encryptedAccessToken')
      .lean();
    expect(raw?.encryptedAccessToken).toMatch(/^v1\./);
    expect(raw?.encryptedAccessToken).not.toContain(PAGE_TOKEN);
    const audit = await db.models.AuditEvent.find({}).setOptions({ crossWorkspace: true }).lean();
    expect(JSON.stringify(audit)).not.toContain(PAGE_TOKEN);
  });

  it('checks the Page with the stored token and records the result', async () => {
    const ok = await admin.write('post', apiRoutes.publishingAccountCheck(account.id));
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({
      ok: true,
      message: null,
      account: { status: 'ok', pageName: 'Lahore Leather', lastError: null },
    });
    expect(page.checks).toEqual([PAGE_TOKEN]);

    page.ok = false;
    const failed = await admin.write('post', apiRoutes.publishingAccountCheck(account.id));
    expect(failed.body).toMatchObject({
      ok: false,
      message: 'Error validating access token',
      account: { status: 'error', lastError: 'Error validating access token', pageName: 'Lahore Leather' },
    });
  });

  it('keeps the token when it is left out of an update, and resets the status when it changes', async () => {
    await admin.write('post', apiRoutes.publishingAccountCheck(account.id));
    const renamed = await admin.write('put', apiRoutes.publishingAccount(account.id), {
      name: 'Main Page',
      pageId: '1234567890',
      graphApiVersion: 'v24.0',
    });
    expect(renamed.body).toMatchObject({ name: 'Main Page', status: 'ok', graphApiVersion: 'v24.0' });
    await admin.write('post', apiRoutes.publishingAccountCheck(account.id));
    expect(page.checks.at(-1)).toBe(PAGE_TOKEN);

    const rotated = await admin.write('put', apiRoutes.publishingAccount(account.id), {
      name: 'Main Page',
      pageId: '1234567890',
      accessToken: 'EAAB-another-page-access-token-1111',
    });
    expect(rotated.body).toMatchObject({ status: 'untested', tokenPreview: 'EAA…1111', pageName: null });
    await admin.write('post', apiRoutes.publishingAccountCheck(account.id));
    expect(page.checks.at(-1)).toBe('EAAB-another-page-access-token-1111');
  });

  it('validates input, rejects duplicate names and cannot be removed while an automation uses it', async () => {
    const bad = await admin.write('post', apiRoutes.publishingAccounts, {
      name: 'X',
      pageId: 'my-page',
      accessToken: 'short',
      graphApiVersion: '24',
    });
    expect(bad.status).toBe(400);
    const dup = await admin.write('post', apiRoutes.publishingAccounts, {
      name: 'lahore leather page',
      pageId: '555555',
      accessToken: PAGE_TOKEN,
    });
    expect(dup.status).toBe(409);

    const automation = await create(admin);
    const used = await admin.write('delete', apiRoutes.publishingAccount(account.id));
    expect(used.status).toBe(409);
    expect(used.body.error.message).toMatch(/1 automation publishes through this account/);
    await admin.write('delete', apiRoutes.automation(automation.id));
    expect((await admin.write('delete', apiRoutes.publishingAccount(account.id))).status).toBe(204);
  });
});

describe('creating and editing', () => {
  it('saves a draft that does not fire until it is started', async () => {
    const draft = await create(admin);
    expect(draft).toMatchObject({
      name: 'Wallet posts',
      status: 'draft',
      contentSource: 'Handmade leather wallets, made to order in Lahore.',
      category: 'Products',
      platform: 'facebook_page',
      account: { id: account.id, name: 'Lahore Leather Page', pageId: '1234567890' },
      schedule: {
        timezone: 'UTC',
        misfirePolicy: 'fire_once',
        description: 'Weekdays at 09:00 and 17:00; Sat at 11:30 (UTC)',
      },
      approvalRequired: false,
      nextRunAt: null,
      lastRunAt: null,
      lastState: null,
      totals: { published: 0, failed: 0, needsVerification: 0, awaitingApproval: 0, skipped: 0 },
      ai: { connectionId, connectionName: 'Mock', model: 'mock-echo' },
      design: { mode: 'none', imageUrls: [] },
      groups: [],
      upcoming: [],
    });
    expect(draft.schedule.slots).toHaveLength(3);
    expect(await storedTrigger(draft.triggerId)).toMatchObject({
      enabled: false,
      nextFireAt: null,
      nextDueAt: null,
    });

    const started = await act(admin, draft.id, 'start');
    expect(started.body).toMatchObject({ status: 'active', nextRunAt: '2099-03-02T09:00:00.000Z' });
    expect(started.body.upcoming).toEqual([
      '2099-03-02T09:00:00.000Z',
      '2099-03-02T17:00:00.000Z',
      '2099-03-03T09:00:00.000Z',
      '2099-03-03T17:00:00.000Z',
      '2099-03-04T09:00:00.000Z',
    ]);
  });

  it('activates on create and stores an ordinary schedule trigger for the existing scheduler', async () => {
    const live = await create(admin, {
      activate: true,
      schedule: {
        timezone: 'Asia/Karachi',
        slots: [{ weekdays: [1, 3], time: '09:00', enabled: true }],
        misfirePolicy: 'skip',
      },
    });
    // Monday 09:00 in Karachi is 04:00 UTC.
    expect(live).toMatchObject({ status: 'active', nextRunAt: '2099-03-02T04:00:00.000Z' });
    expect(await storedTrigger(live.triggerId)).toMatchObject({
      name: 'Wallet posts',
      type: 'schedule',
      enabled: true,
      tags: ['automation'],
      schedule: {
        kind: 'weekly',
        timezone: 'Asia/Karachi',
        misfirePolicy: 'skip',
        slots: [{ weekdays: [1, 3], time: '09:00', enabled: true }],
      },
      target: { type: 'social_post', id: new Types.ObjectId(live.id), versionPolicy: 'latest' },
      concurrencyPolicy: 'queue',
      nextFireAt: new Date('2099-03-02T04:00:00Z'),
      nextDueAt: new Date('2099-03-02T04:00:00Z'),
    });
    const listed = await admin.get(apiRoutes.automations);
    expect(listed.body.items).toHaveLength(1);
    expect(listed.body.items[0]).toMatchObject({ id: live.id, status: 'active' });
    // It appears with the other schedules, e.g. on the upcoming-runs page.
    const upcoming = await admin.get(`${apiRoutes.triggerUpcoming}?days=2`);
    expect(upcoming.body.items[0]).toMatchObject({ triggerName: 'Wallet posts', targetName: 'Wallet posts' });
  });

  it('rejects settings that cannot work', async () => {
    const cases: Array<[Partial<AutomationInput>, string]> = [
      [{ ai: { connectionId: new Types.ObjectId().toString(), model: null } }, 'body.ai.connectionId'],
      [{ ai: { connectionId, model: null } }, 'body.ai.model'],
      [{ accountId: new Types.ObjectId().toString() }, 'body.accountId'],
      [
        { schedule: { timezone: 'Mars/Olympus', slots: body().schedule.slots, misfirePolicy: 'skip' } },
        'body.schedule.timezone',
      ],
    ];
    for (const [overrides, path] of cases) {
      const res = await admin.write('post', apiRoutes.automations, body(overrides));
      expect(res.status, path).toBe(400);
      expect(JSON.stringify(res.body.error.details), path).toContain(path);
    }
    for (const overrides of [
      { schedule: { timezone: 'UTC', slots: [], misfirePolicy: 'skip' } },
      {
        schedule: {
          timezone: 'UTC',
          slots: [{ weekdays: [1], time: '9am', enabled: true }],
          misfirePolicy: 'skip',
        },
      },
      {
        schedule: {
          timezone: 'UTC',
          slots: [{ weekdays: [8], time: '09:00', enabled: true }],
          misfirePolicy: 'skip',
        },
      },
      { schedule: { timezone: 'UTC', slots: body().schedule.slots, misfirePolicy: 'catch_up' } },
      { design: { mode: 'image_urls', imageUrls: [] } },
      { design: { mode: 'image_urls', imageUrls: ['http://example.com/a.png'] } },
      { groups: [{ name: 'Group', url: 'not a link' }] },
      { content: { ...body().content, source: '   ' } },
    ] as unknown as Array<Partial<AutomationInput>>) {
      const res = await admin.write('post', apiRoutes.automations, body(overrides));
      expect(res.status, JSON.stringify(overrides)).toBe(400);
    }
    // Nothing was left behind by the failed attempts.
    expect((await admin.get(apiRoutes.automations)).body.items).toHaveLength(0);
    expect(await db.models.Trigger.countDocuments({}).setOptions({ crossWorkspace: true })).toBe(0);
  });

  it('edits the content source and the schedule in place, keeping the automation and its history', async () => {
    const live = await create(admin, { activate: true });
    await seedPost(live, 'published', { publish: { postUrl: 'https://www.facebook.com/1_1' } });

    const edited = await admin.write(
      'put',
      apiRoutes.automation(live.id),
      body({
        name: 'Wallet posts (evenings)',
        content: { ...body().content, source: 'Leather belts and wallets.', tone: 'playful' },
        approvalRequired: true,
        groups: [{ name: 'Lahore Makers', url: 'https://www.facebook.com/groups/lahoremakers' }],
        schedule: {
          timezone: 'UTC',
          slots: [
            { weekdays: [1, 2, 3, 4, 5, 6, 7], time: '20:15', enabled: true },
            { weekdays: [7], time: '12:00', enabled: true },
          ],
          misfirePolicy: 'skip',
        },
      }),
    );
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(edited.body).toMatchObject({
      id: live.id,
      triggerId: live.triggerId,
      name: 'Wallet posts (evenings)',
      status: 'active',
      contentSource: 'Leather belts and wallets.',
      approvalRequired: true,
      // Sunday 10:00 now: the new Sunday 12:00 slot is next.
      nextRunAt: '2099-03-01T12:00:00.000Z',
      schedule: { description: 'Every day at 20:15; Sun at 12:00 (UTC)', misfirePolicy: 'skip' },
      totals: { published: 1 },
      lastState: 'published',
      lastPostUrl: 'https://www.facebook.com/1_1',
    });
    expect((await storedTrigger(live.triggerId))?.name).toBe('Wallet posts (evenings)');
    expect(await db.models.Automation.countDocuments({}).setOptions({ crossWorkspace: true })).toBe(1);
  });

  it('pauses a single time slot and removes one without touching the rest', async () => {
    const live = await create(admin, { activate: true });
    const slots = body().schedule.slots;
    const paused = await admin.write(
      'put',
      apiRoutes.automation(live.id),
      body({
        schedule: {
          timezone: 'UTC',
          slots: [{ ...slots[0], enabled: false } as (typeof slots)[number], ...slots.slice(1)],
          misfirePolicy: 'fire_once',
        },
      }),
    );
    // Monday 09:00 is paused, so Monday 17:00 is next.
    expect(paused.body).toMatchObject({
      nextRunAt: '2099-03-02T17:00:00.000Z',
      schedule: { description: 'Weekdays at 17:00; Sat at 11:30 (UTC)' },
    });
    expect(paused.body.schedule.slots[0]).toMatchObject({ time: '09:00', enabled: false });

    const removed = await admin.write(
      'put',
      apiRoutes.automation(live.id),
      body({ schedule: { timezone: 'UTC', slots: slots.slice(2), misfirePolicy: 'fire_once' } }),
    );
    expect(removed.body).toMatchObject({
      nextRunAt: '2099-03-07T11:30:00.000Z',
      schedule: { description: 'Sat at 11:30 (UTC)' },
    });
  });
});

describe('start, pause, stop, resume, run now, delete', () => {
  it('pause and stop switch the schedule off; resume continues at the next valid time', async () => {
    const live = await create(admin, { activate: true, approvalRequired: true });
    const waiting = await seedPost(live, 'awaiting_approval');

    const paused = await act(admin, live.id, 'pause');
    expect(paused.body).toMatchObject({ status: 'paused', nextRunAt: null, upcoming: [] });
    expect(await storedTrigger(live.triggerId)).toMatchObject({ enabled: false, nextDueAt: null });
    // Pausing keeps a post that is waiting for approval.
    expect((await repos.socialPosts.get(ctx(), waiting._id))?.state).toBe('awaiting_approval');

    // Three days later: the missed slots are not replayed, the next one is.
    clock = new Date('2099-03-04T12:00:00Z');
    expect((await admin.login('admin@example.com')).status).toBe(200); // the session expired meanwhile
    const resumed = await act(admin, live.id, 'resume');
    expect(resumed.body).toMatchObject({ status: 'active', nextRunAt: '2099-03-04T17:00:00.000Z' });

    const stopped = await act(admin, live.id, 'stop');
    expect(stopped.body).toMatchObject({
      status: 'stopped',
      nextRunAt: null,
      totals: { skipped: 1, awaitingApproval: 0 },
    });
    expect(await storedTrigger(live.triggerId)).toMatchObject({ enabled: false, nextFireAt: null });
    expect((await repos.socialPosts.get(ctx(), waiting._id))?.history.at(-1)).toMatchObject({
      state: 'skipped',
      message: 'The automation was stopped',
    });
    // Settings and history are still there, and it can be started again.
    expect((await admin.get(apiRoutes.automation(live.id))).body).toMatchObject({ name: 'Wallet posts' });
    expect((await act(admin, live.id, 'resume')).body).toMatchObject({
      status: 'active',
      nextRunAt: '2099-03-04T17:00:00.000Z',
    });
    expect((await act(admin, live.id, 'explode')).status).toBe(400);
  });

  it('cannot be switched off from the Triggers page: only the automation pauses it', async () => {
    const live = await create(admin, { activate: true });
    const toggle = await admin.write('put', apiRoutes.triggerEnabled(live.triggerId), { enabled: false });
    expect(toggle.status).toBe(409);
    expect(JSON.stringify(toggle.body)).toContain('Change or delete it on the Automations page');
    expect((await admin.get(apiRoutes.automation(live.id))).body).toMatchObject({ status: 'active' });
  });

  it('"run now" queues one extra occurrence, also while paused, and "Run now" on the trigger still works', async () => {
    const draft = await create(admin);
    const res = await admin.write('post', apiRoutes.automationRun(draft.id));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.run).toMatchObject({
      status: 'queued',
      source: 'manual',
      target: { type: 'social_post', id: draft.id, name: 'Wallet posts' },
    });
    expect(await queue.get(res.body.run.id)).toMatchObject({ type: 'run', status: 'queued' });

    const viaTrigger = await admin.write('post', apiRoutes.triggerRun(draft.triggerId), {});
    expect(viaTrigger.status).toBe(201);
    expect(viaTrigger.body.run.id).not.toBe(res.body.run.id);
  });

  it('delete archives the automation, removes its trigger and keeps the posts', async () => {
    const live = await create(admin, { activate: true });
    const post = await seedPost(live, 'published');
    expect((await admin.write('delete', apiRoutes.automation(live.id))).status).toBe(204);
    expect((await admin.get(apiRoutes.automation(live.id))).status).toBe(404);
    expect((await admin.get(apiRoutes.automations)).body.items).toHaveLength(0);
    expect((await storedTrigger(live.triggerId))?.deletedAt).toBeInstanceOf(Date);
    expect((await admin.get(apiRoutes.socialPost(post._id.toString()))).body).toMatchObject({
      state: 'published',
    });
    expect((await act(admin, live.id, 'start')).status).toBe(404);
  });

  it('protects the trigger an automation owns from being changed or deleted on its own', async () => {
    const live = await create(admin, { activate: true });
    const trigger = (await admin.get(apiRoutes.trigger(live.triggerId))).body;
    const edit = await admin.write('put', apiRoutes.trigger(live.triggerId), {
      ...trigger,
      name: 'Hijacked',
    });
    expect(edit.status).toBe(409);
    expect(edit.body.error.message).toMatch(/belongs to the automation "Wallet posts"/);
    expect((await admin.write('delete', apiRoutes.trigger(live.triggerId))).status).toBe(409);
    expect((await admin.write('post', apiRoutes.triggerDuplicate(live.triggerId))).status).toBe(409);
    expect((await storedTrigger(live.triggerId))?.deletedAt).toBeNull();
  });
});

describe('executions', () => {
  it('lists the posts of an automation with status, times, text, link and errors', async () => {
    const live = await create(admin, { activate: true });
    await seedPost(live, 'failed', { error: { category: 'auth', message: 'Facebook refused the post' } });
    clock = new Date('2099-03-01T10:05:00Z');
    await seedPost(live, 'published', {
      publish: { postId: '1_2', postUrl: 'https://www.facebook.com/1_2', publishedAt: clock },
    });
    const list = await admin.get(apiRoutes.automationExecutions(live.id));
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ total: 2, page: 1 });
    const items = list.body.items as SocialPost[];
    expect(items.map((p) => p.state).sort()).toEqual(['failed', 'published']);
    const published = items.find((p) => p.state === 'published') as SocialPost;
    expect(published).toMatchObject({
      automationId: live.id,
      triggerId: live.triggerId,
      scheduledFor: '2099-03-02T09:00:00.000Z',
      startedAt: '2099-03-01T10:05:00.000Z',
      contentSource: 'Handmade leather wallets, made to order in Lahore.',
      content: { title: 'Made to order', hashtags: ['#leather'] },
      postId: '1_2',
      postUrl: 'https://www.facebook.com/1_2',
      publishedAt: '2099-03-01T10:05:00.000Z',
      error: null,
    });
    expect(published.id).not.toBe(items.find((p) => p.state === 'failed')?.id);
    expect(items.find((p) => p.state === 'failed')?.error).toEqual({
      category: 'auth',
      message: 'Facebook refused the post',
    });
    const onlyFailed = await admin.get(`${apiRoutes.automationExecutions(live.id)}?state=failed`);
    expect(onlyFailed.body.total).toBe(1);
    expect((await admin.get(apiRoutes.automation(live.id))).body.totals).toMatchObject({
      published: 1,
      failed: 1,
    });
  });

  it('approves a waiting post (with edits) exactly once and hands it to the worker', async () => {
    const live = await create(admin, { activate: true, approvalRequired: true });
    const post = await seedPost(live, 'awaiting_approval');
    const id = post._id.toString();
    const approved = await admin.write('post', apiRoutes.socialPostApprove(id), {
      caption: 'Each wallet is cut and stitched by hand.',
      hashtags: ['#leather', '#lahore'],
    });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body).toMatchObject({
      state: 'publishing',
      approval: { required: true, decision: 'approved', decidedAt: clock.toISOString() },
      content: {
        title: 'Made to order',
        caption: 'Each wallet is cut and stitched by hand.',
        message: 'Made to order\n\nEach wallet is cut and stitched by hand.\n\n#leather #lahore',
      },
    });
    expect(await queue.get(`social:${id}:1`)).toMatchObject({
      type: 'social_publish',
      status: 'queued',
      payload: { postId: id },
    });
    // A second click, or a reject after approval, changes nothing and queues nothing.
    expect((await admin.write('post', apiRoutes.socialPostApprove(id), {})).status).toBe(409);
    expect((await admin.write('post', apiRoutes.socialPostReject(id), {})).status).toBe(409);
    expect(await queue.get(`social:${id}:2`)).toBeNull();
  });

  it('rejects a waiting post: it is skipped and never published', async () => {
    const live = await create(admin, { activate: true, approvalRequired: true });
    const post = await seedPost(live, 'awaiting_approval');
    const rejected = await admin.write('post', apiRoutes.socialPostReject(post._id.toString()), {
      reason: 'Wrong price',
    });
    expect(rejected.body).toMatchObject({ state: 'skipped', approval: { decision: 'rejected' } });
    expect(rejected.body.history.at(-1)).toMatchObject({
      state: 'skipped',
      message: 'Rejected: Wrong price',
    });
    expect(await queue.get(`social:${post._id.toString()}:1`)).toBeNull();
  });

  it('settles a post whose publication could not be confirmed', async () => {
    const live = await create(admin, {
      activate: true,
      groups: [{ name: 'Lahore Makers', url: 'https://www.facebook.com/groups/lahoremakers' }],
    });
    const parked = () =>
      seedPost(live, 'needs_verification', {
        error: { category: 'unknown', message: 'Facebook did not confirm the post' },
        publish: { attemptedAt: clock },
      });
    const resolve = (post: SocialPostDoc, input: object) =>
      admin.write('post', apiRoutes.socialPostResolve(post._id.toString()), input);

    // Found on the Page by a person: recorded with its link, and the sharing checklist appears.
    const found = await resolve(await parked(), {
      outcome: 'published',
      postUrl: 'https://www.facebook.com/1_9',
    });
    expect(found.body).toMatchObject({
      state: 'published',
      postUrl: 'https://www.facebook.com/1_9',
      error: null,
      groups: [
        { name: 'Lahore Makers', url: 'https://www.facebook.com/groups/lahoremakers', sharedAt: null },
      ],
    });

    // Not on the Page: recorded as failed; nothing is queued.
    const missing = await parked();
    expect((await resolve(missing, { outcome: 'not_published' })).body).toMatchObject({ state: 'failed' });
    expect(await queue.get(`social:${missing._id.toString()}:1`)).toBeNull();

    // Check again keeps the attempt on record (the worker only looks); publish again clears it.
    const recheck = await parked();
    expect((await resolve(recheck, { outcome: 'check_again' })).body).toMatchObject({ state: 'publishing' });
    expect((await repos.socialPosts.get(ctx(), recheck._id))?.publish.attemptedAt).toBeInstanceOf(Date);
    expect(await queue.get(`social:${recheck._id.toString()}:1`)).toMatchObject({ type: 'social_publish' });

    const again = await parked();
    expect((await resolve(again, { outcome: 'publish_again' })).body).toMatchObject({
      state: 'publishing',
      error: null,
    });
    expect((await repos.socialPosts.get(ctx(), again._id))?.publish.attemptedAt).toBeNull();
    expect(await queue.get(`social:${again._id.toString()}:1`)).toMatchObject({ type: 'social_publish' });

    // Only a post that is waiting to be checked can be settled.
    expect((await resolve(again, { outcome: 'not_published' })).status).toBe(409);
    expect((await resolve(await parked(), { outcome: 'published', postUrl: 'ftp://x' })).status).toBe(400);
  });

  it('ticks groups on the manual sharing checklist', async () => {
    const live = await create(admin, { activate: true });
    const url = 'https://www.facebook.com/groups/lahoremakers';
    const post = await seedPost(live, 'published', {
      groups: [{ name: 'Lahore Makers', url, sharedAt: null }],
    });
    const id = post._id.toString();
    const shared = await admin.write('post', apiRoutes.socialPostShare(id), { url, shared: true });
    expect(shared.body.groups).toEqual([{ name: 'Lahore Makers', url, sharedAt: clock.toISOString() }]);
    const undone = await admin.write('post', apiRoutes.socialPostShare(id), { url, shared: false });
    expect(undone.body.groups[0].sharedAt).toBeNull();
    expect(
      (await admin.write('post', apiRoutes.socialPostShare(id), { url: 'https://x.test/g', shared: true }))
        .status,
    ).toBe(404);
  });
});

describe('roles', () => {
  it('viewers read, editors run automations, only admins hold the publishing accounts', async () => {
    const editor = await addMember(app, admin, 'editor');
    const viewer = await addMember(app, admin, 'viewer');
    const live = await create(editor, { activate: true });
    expect((await viewer.get(apiRoutes.automations)).body.items).toHaveLength(1);
    expect((await viewer.get(apiRoutes.automationExecutions(live.id))).status).toBe(200);
    expect((await viewer.get(apiRoutes.publishingAccounts)).body.items).toHaveLength(1);
    expect((await viewer.write('post', apiRoutes.automations, body())).status).toBe(403);
    expect((await act(viewer, live.id, 'pause')).status).toBe(403);
    expect((await viewer.write('post', apiRoutes.automationRun(live.id))).status).toBe(403);
    expect((await viewer.write('delete', apiRoutes.automation(live.id))).status).toBe(403);
    expect((await act(editor, live.id, 'pause')).status).toBe(200);
    for (const client of [editor, viewer]) {
      expect(
        (
          await client.write('post', apiRoutes.publishingAccounts, {
            name: 'P',
            pageId: '555555',
            accessToken: PAGE_TOKEN,
          })
        ).status,
      ).toBe(403);
      expect((await client.write('post', apiRoutes.publishingAccountCheck(account.id))).status).toBe(403);
      expect((await client.write('delete', apiRoutes.publishingAccount(account.id))).status).toBe(403);
    }
  });
});
