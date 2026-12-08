// Publishing automations in the worker: write → design → (approval) → publish → confirm, with no
// post ever sent twice, and the scheduler firing weekly slots for as long as the trigger is on.
import { ensureIndexes, type TriggerDoc } from '@aivanta/db';
import { createTestDatabase, type TestDatabase } from '@aivanta/db/testing';
import { ProviderError } from '@aivanta/providers';
import { Types } from 'mongoose';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Engine } from '../engine/engine';
import { getRun, prepare, silent, waitFor } from '../engine/test-fixtures';
import { DEFAULT_SCHEDULER_CONFIG, createScheduler } from '../scheduler/scheduler';
import { FakeClock } from '../scheduler/test-fixtures';
import {
  type SocialHarness,
  type SocialOptions,
  createAutomation,
  fire,
  postOf,
  requestPublish,
} from './test-fixtures';

let db: TestDatabase;
const engines: Engine[] = [];
const terminal = (status: string) => ['succeeded', 'failed', 'timed_out', 'cancelled'].includes(status);

async function setup(options: SocialOptions = {}): Promise<SocialHarness> {
  const s = await createAutomation(await prepare(db), options);
  engines.push(s.startEngine());
  return s;
}
const finished = (s: SocialHarness, run: { _id: Types.ObjectId }) =>
  waitFor(
    () => getRun(s, run._id),
    (r) => terminal(r.status),
  );
const postIn = (s: SocialHarness, run: { _id: Types.ObjectId }, state: string) =>
  waitFor(
    () => postOf(s, run),
    (p) => p?.state === state,
  );
const triggerOf = (s: SocialHarness) =>
  s.repos.triggers.get(s.ctx, s.trigger._id.toString()) as Promise<TriggerDoc>;

beforeAll(async () => {
  db = await createTestDatabase(inject('mongoUri'), 'worker_social');
});

afterEach(async () => {
  await Promise.all(engines.splice(0).map((engine) => engine.stop(2_000)));
});

afterAll(async () => {
  await db.dropAndClose();
});

describe('one occurrence, start to finish', () => {
  it('writes a post from the saved content source, publishes it, confirms it and records the link', async () => {
    const s = await setup({
      groups: [{ name: 'Lahore Makers', url: 'https://www.facebook.com/groups/lahoremakers' }],
    });
    const slot = new Date('2026-12-07T04:00:00Z');
    const run = await fire(s, slot);
    const done = await finished(s, run);
    expect(done.status).toBe('succeeded');

    const post = await postOf(s, run);
    expect(post).toMatchObject({
      state: 'published',
      scheduledFor: slot,
      contentSource: 'Handmade leather wallets, made to order in Lahore.',
      content: {
        title: 'Idea 1',
        caption: 'Caption number 1 about handmade wallets.',
        hashtags: ['#wallets', '#lahore'],
        message: 'Idea 1\n\nCaption number 1 about handmade wallets.\n\n#wallets #lahore',
      },
      design: { mode: 'none', imageUrl: null },
      publish: { postId: '1234567890_1', postUrl: 'https://www.facebook.com/1234567890_1' },
      error: null,
      // The manual sharing checklist: groups are listed, never posted to.
      groups: [
        { name: 'Lahore Makers', url: 'https://www.facebook.com/groups/lahoremakers', sharedAt: null },
      ],
    });
    expect(post.startedAt).toBeInstanceOf(Date);
    expect(post.publish.publishedAt).toBeInstanceOf(Date);
    expect(post.history.map((entry) => entry.state)).toEqual([
      'pending',
      'generating_content',
      'generating_design',
      'publishing',
      'published',
    ]);
    // Exactly the written text reached the Page, once.
    expect(s.page.posts).toEqual([{ id: '1234567890_1', message: post.content?.message, imageUrl: null }]);
    expect(s.page.calls).toEqual({ publish: 1, get: 1, find: 0 });

    // The model was given the saved source and the slot in the automation's timezone.
    expect(s.ai.requests).toHaveLength(1);
    expect(s.ai.requests[0]?.system).toContain('Handmade leather wallets, made to order in Lahore.');
    expect(s.ai.requests[0]?.messages[0]?.content).toBe(
      'Write the post for Monday, 7 December 2026 at 09:00 (Asia/Karachi).',
    );
    // The run shows what happened: output with the link, provider usage and cost fields.
    expect(done.output?.json).toMatchObject({
      state: 'published',
      postId: '1234567890_1',
      postUrl: 'https://www.facebook.com/1234567890_1',
    });
    expect(done).toMatchObject({ inputTokens: 100, outputTokens: 40, model: 'mock-echo' });
  });

  it('writes something new every time and tells the model what was posted before', async () => {
    const s = await setup();
    const first = await fire(s, new Date('2026-12-07T04:00:00Z'));
    await finished(s, first);
    const second = await fire(s, new Date('2026-12-07T13:00:00Z'));
    await finished(s, second);
    const [a, b] = [await postOf(s, first), await postOf(s, second)];
    expect(a.content?.caption).not.toBe(b.content?.caption);
    expect(s.ai.requests[0]?.system).toContain('(none yet)');
    expect(s.ai.requests[1]?.system).toContain('1. Idea 1 — Caption number 1 about handmade wallets.');
    expect(s.page.posts.map((p) => p.message)).toEqual([a.content?.message, b.content?.message]);
  });

  it('asks again when the answer repeats an earlier post, and fails the occurrence if it repeats twice', async () => {
    const s = await setup();
    await finished(s, await fire(s));
    const repeat = JSON.stringify({
      title: 'Idea 1',
      caption: 'Caption number 1 about handmade wallets!',
      hashtags: [],
    });

    s.ai.script.push(repeat);
    const retried = await fire(s);
    expect((await finished(s, retried)).status).toBe('succeeded');
    expect((await postOf(s, retried)).content?.title).toBe('Idea 2');
    expect(s.ai.requests.at(-1)?.messages[0]?.content).toContain('write a clearly different one');

    s.ai.script.push(repeat, repeat);
    const failed = await fire(s);
    const done = await finished(s, failed);
    expect(done.status).toBe('failed');
    expect(done.error?.message).toMatch(/repeated an earlier post twice/);
    expect(await postIn(s, failed, 'failed')).toMatchObject({ error: { category: 'validation' } });
    // Nothing went to the Page for the failed occurrence, and the automation stays on.
    expect(s.page.posts).toHaveLength(2);
    expect((await triggerOf(s)).enabled).toBe(true);
  });

  it('takes the next image in turn for each post', async () => {
    const s = await setup({ imageUrls: ['https://cdn.example.com/a.png', 'https://cdn.example.com/b.png'] });
    for (let i = 0; i < 3; i += 1) await finished(s, await fire(s));
    expect(s.page.posts.map((p) => p.imageUrl)).toEqual([
      'https://cdn.example.com/a.png',
      'https://cdn.example.com/b.png',
      'https://cdn.example.com/a.png',
    ]);
  });
});

describe('failures never disable the automation or post twice', () => {
  it('a refusal by Facebook fails the occurrence without retrying; the next one still runs', async () => {
    const s = await setup();
    s.page.state.mode = 'reject';
    const run = await fire(s);
    const done = await finished(s, run);
    expect(done).toMatchObject({ status: 'failed', attempt: 1, error: { category: 'auth' } });
    expect(await postOf(s, run)).toMatchObject({
      state: 'failed',
      error: { category: 'auth', message: 'Facebook refused the post: Permissions error' },
      publish: { attemptedAt: null, postId: null, postUrl: null },
    });
    expect(s.page.posts).toHaveLength(0);
    expect((await triggerOf(s)).enabled).toBe(true);

    s.page.state.mode = 'ok';
    const next = await fire(s);
    expect((await finished(s, next)).status).toBe('succeeded');
    expect((await postOf(s, next)).state).toBe('published');
  });

  it('retries after a rate limit or an unreachable network and still posts exactly once', async () => {
    for (const mode of ['rate_limit_once', 'not_sent_once'] as const) {
      const s = await setup();
      s.page.state.mode = mode;
      const run = await fire(s);
      const done = await finished(s, run);
      expect(done).toMatchObject({ status: 'succeeded', attempt: 2 });
      expect(s.page.calls.publish).toBe(2);
      expect(s.page.posts).toHaveLength(1);
      // The text was written once and reused by the retry.
      expect(s.ai.requests).toHaveLength(1);
      expect((await postOf(s, run)).state).toBe('published');
      await Promise.all(engines.splice(0).map((engine) => engine.stop(2_000)));
    }
  });

  it('a failing AI provider fails the occurrence and leaves no post "in progress"', async () => {
    const s = await setup({ maxAttempts: 1 });
    s.ai.script.push(new ProviderError('auth', 'The API key was rejected.'));
    const run = await fire(s);
    expect((await finished(s, run)).status).toBe('failed');
    expect(await postIn(s, run, 'failed')).toMatchObject({
      content: null,
      error: { category: 'auth', message: 'The API key was rejected.' },
    });
    expect(s.page.calls.publish).toBe(0);
  });

  it('when the answer is lost, the post is not sent again: it waits to be checked, then is found', async () => {
    const s = await setup();
    s.page.state.mode = 'lost_answer';
    const run = await fire(s);
    const done = await finished(s, run);
    // Not retried, although the trigger allows three attempts.
    expect(done).toMatchObject({ status: 'failed', attempt: 1 });
    const parked = await postOf(s, run);
    expect(parked.state).toBe('needs_verification');
    expect(parked.error?.message).toMatch(/did not confirm the post/);
    expect(parked.publish.attemptedAt).toBeInstanceOf(Date);
    expect(parked.publish.postUrl).toBeNull();
    expect(s.page.calls.publish).toBe(1);

    // "Check again": the worker looks on the Page, finds the post and confirms it without posting.
    s.page.state.mode = 'ok';
    await requestPublish(s, parked, 'needs_verification');
    const found = await postIn(s, run, 'published');
    expect(found.publish).toMatchObject({
      postId: '1234567890_1',
      postUrl: 'https://www.facebook.com/1234567890_1',
    });
    expect(s.page.calls.publish).toBe(1);
    expect(s.page.posts).toHaveLength(1);
  });

  it('after a server error nothing is retried; "publish again" by a person posts once', async () => {
    const s = await setup();
    s.page.state.mode = 'server_error';
    const run = await fire(s);
    expect((await finished(s, run)).status).toBe('failed');
    const parked = await postOf(s, run);
    expect(parked.state).toBe('needs_verification');
    expect(s.page.posts).toHaveLength(0);

    // A check finds nothing, so it stays parked — it is never assumed to be unpublished.
    s.page.state.mode = 'ok';
    await requestPublish(s, parked, 'needs_verification');
    const still = await waitFor(
      () => postOf(s, run),
      (p) => p.state === 'needs_verification' && p.publish.requests === 2,
    );
    expect(still.error?.message).toMatch(/was not found on the Page/);
    expect(s.page.calls.publish).toBe(1);

    // The owner looked at the Page and asks to publish: the attempt is cleared and it is sent once.
    await requestPublish(s, still, 'needs_verification', {
      error: null,
      publish: { attemptedAt: null, postId: null },
    });
    await postIn(s, run, 'published');
    expect(s.page.posts).toHaveLength(1);
    expect(s.page.calls.publish).toBe(2);
  });

  it('a post that Facebook accepted but that cannot be read back is not called published', async () => {
    const s = await setup();
    s.page.state.readable = false;
    const run = await fire(s);
    expect((await finished(s, run)).status).toBe('failed');
    const parked = await postOf(s, run);
    expect(parked).toMatchObject({
      state: 'needs_verification',
      publish: { postId: '1234567890_1', postUrl: null },
    });

    s.page.state.readable = true;
    await requestPublish(s, parked, 'needs_verification');
    await postIn(s, run, 'published');
    expect(s.page.calls.publish).toBe(1);
  });

  it('a run recovered after a crash mid-publish looks for the post instead of sending it again', async () => {
    for (const reachedPage of [true, false]) {
      const s = await createAutomation(await prepare(db));
      const run = await fire(s);
      // The state a worker leaves when it dies right after sending the request.
      const post = await s.repos.socialPosts.ensureForRun(s.ctx, {
        runId: run._id,
        automationId: s.automation._id,
        triggerId: s.trigger._id,
        accountId: s.accountId,
        scheduledFor: null,
        contentSource: s.automation.content.source,
        approvalRequired: false,
        state: 'pending',
        startedAt: new Date(),
        message: 'Started',
        at: new Date(),
      });
      const message = 'Idea 1\n\nCaption number 1 about handmade wallets.';
      await s.repos.socialPosts.transition(
        s.ctx,
        post._id,
        ['pending'],
        'publishing',
        'Ready to publish',
        new Date(),
        {
          content: {
            title: 'Idea 1',
            caption: 'Caption number 1 about handmade wallets.',
            hashtags: [],
            message,
          },
          design: { mode: 'none', imageUrl: null },
          publish: { attemptedAt: new Date() },
        },
      );
      if (reachedPage) s.page.add(message, null);

      engines.push(s.startEngine('w2'));
      const done = await finished(s, run);
      const after = await postOf(s, run);
      expect(s.page.calls.publish).toBe(0);
      expect(s.ai.requests).toHaveLength(0);
      if (reachedPage) {
        expect(done.status).toBe('succeeded');
        expect(after).toMatchObject({ state: 'published', publish: { postId: '1234567890_1' } });
      } else {
        expect(done).toMatchObject({ status: 'failed', attempt: 1 });
        expect(after.state).toBe('needs_verification');
      }
      expect(s.page.posts).toHaveLength(reachedPage ? 1 : 0);
      await Promise.all(engines.splice(0).map((engine) => engine.stop(2_000)));
    }
  });

  it('the same run executed twice (at-least-once delivery) publishes once', async () => {
    const s = await setup();
    const run = await fire(s);
    await finished(s, run);
    const post = await postOf(s, run);
    // A duplicate publish job for a settled post, and a second engine, change nothing.
    await s.queue.enqueue({
      id: `social:${post._id.toString()}:again`,
      workspaceId: s.ctx.workspaceId,
      type: 'social_publish',
      payload: { postId: post._id.toString() },
      maxAttempts: 3,
    });
    engines.push(s.startEngine('w2'));
    await waitFor(
      () => s.queue.get(`social:${post._id.toString()}:again`),
      (job) => job?.status === 'succeeded',
    );
    expect(s.page.posts).toHaveLength(1);
    expect(
      await db.models.SocialPost.countDocuments({ workspaceId: new Types.ObjectId(s.ctx.workspaceId) }),
    ).toBe(1);
  });
});

describe('approval', () => {
  it('waits for a person, publishes once after approval and ignores a second approval job', async () => {
    const s = await setup({ approvalRequired: true });
    const run = await fire(s);
    const done = await finished(s, run);
    expect(done.status).toBe('succeeded');
    const waiting = await postOf(s, run);
    expect(waiting).toMatchObject({
      state: 'awaiting_approval',
      approval: { required: true, decision: null },
      content: { title: 'Idea 1' },
    });
    expect(done.output?.json).toMatchObject({ state: 'awaiting_approval', postUrl: null });
    expect(s.page.calls.publish).toBe(0);

    const approved = await requestPublish(s, waiting, 'awaiting_approval', {
      content: {
        title: 'Edited',
        caption: 'Edited caption.',
        hashtags: [],
        message: 'Edited\n\nEdited caption.',
      },
      approval: { decision: 'approved', decidedAt: new Date() },
    });
    const published = await postIn(s, run, 'published');
    expect(published.publish.postUrl).toBe('https://www.facebook.com/1234567890_1');
    expect(s.page.posts).toEqual([
      { id: '1234567890_1', message: 'Edited\n\nEdited caption.', imageUrl: null },
    ]);

    // The same job ID again is a no-op for the queue; a stray job for a published post does nothing.
    await s.queue.enqueue({
      id: `social:${approved._id.toString()}:${approved.publish.requests}`,
      workspaceId: s.ctx.workspaceId,
      type: 'social_publish',
      payload: { postId: approved._id.toString() },
      maxAttempts: 3,
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(s.page.calls.publish).toBe(1);
  });

  it('a retryable refusal after approval is retried by the job and posts once', async () => {
    const s = await setup({ approvalRequired: true });
    const run = await fire(s);
    await finished(s, run);
    s.page.state.mode = 'not_sent_once';
    const approved = await requestPublish(s, await postOf(s, run), 'awaiting_approval');
    // The first try could not reach Facebook: the job is rescheduled; nothing is on the Page yet.
    const job = await waitFor(
      () => s.queue.get(`social:${approved._id.toString()}:1`),
      (j) => j?.status === 'queued' && j.attempt === 1,
    );
    expect(job?.lastError).toMatch(/Could not reach Facebook/);
    expect(s.page.posts).toHaveLength(0);
    expect(await postOf(s, run)).toMatchObject({ state: 'publishing', publish: { attemptedAt: null } });
  });
});

describe('stop', () => {
  it('skips an occurrence that was already queued when the automation was stopped', async () => {
    const s = await createAutomation(await prepare(db));
    const queued = await fire(s, new Date('2026-12-07T04:00:00Z'));
    await s.repos.automations.update(s.ctx, s.automation._id, { status: 'stopped' }, null);
    engines.push(s.startEngine());
    expect((await finished(s, queued)).status).toBe('succeeded');
    expect(await postOf(s, queued)).toMatchObject({ state: 'skipped', content: null });
    expect(s.ai.requests).toHaveLength(0);
    expect(s.page.calls.publish).toBe(0);
    // "Run now" by a person still works on a stopped automation.
    const manual = await fire(s);
    await finished(s, manual);
    expect((await postOf(s, manual)).state).toBe('published');
  });
});

describe('the scheduler fires weekly slots until the trigger is switched off', () => {
  const scheduler = (clock: FakeClock, workerId: string, s: SocialHarness) =>
    createScheduler({
      config: { ...DEFAULT_SCHEDULER_CONFIG, workerId },
      db,
      repos: s.repos,
      logger: silent,
      now: clock.now,
      random: () => 0.5,
      queue: s.queue,
    });
  const arm = (s: SocialHarness, nextFireAt: string | null, enabled = true) =>
    db.models.Trigger.updateOne(
      { workspaceId: new Types.ObjectId(s.ctx.workspaceId), _id: s.trigger._id },
      {
        $set: {
          enabled,
          nextFireAt: nextFireAt && new Date(nextFireAt),
          nextDueAt: nextFireAt && new Date(nextFireAt),
        },
      },
    );
  const runsOf = (s: SocialHarness) =>
    db.models.Run.find({ workspaceId: new Types.ObjectId(s.ctx.workspaceId), triggerId: s.trigger._id })
      .sort({ scheduledFor: 1 })
      .lean();

  it('one run per slot, several a day, across a restart, with no duplicates', async () => {
    await ensureIndexes(db);
    const s = await setup();
    // 09:00 and 18:00 Karachi time are 04:00 and 13:00 UTC.
    await arm(s, '2026-12-07T04:00:00Z');
    const clock = new FakeClock(Date.parse('2026-12-07T04:00:01Z'));
    const first = scheduler(clock, 'w1', s);
    expect(await first.tick()).toMatchObject({ role: 'leader', runsCreated: 1 });
    // The slot is taken: a second look, and a second scheduler, create nothing more.
    expect((await first.tick()).runsCreated).toBe(0);
    expect((await triggerOf(s)).nextFireAt).toEqual(new Date('2026-12-07T13:00:00Z'));

    clock.set('2026-12-07T13:00:02Z');
    expect((await first.tick()).runsCreated).toBe(1);
    await first.stop();

    // "Restart": a new scheduler process continues from what is stored, next morning.
    clock.set('2026-12-08T04:00:03Z');
    const second = scheduler(clock, 'w2', s);
    expect(await second.tick()).toMatchObject({ role: 'leader', runsCreated: 1 });
    await second.stop();

    const runs = await runsOf(s);
    expect(runs.map((r) => r.scheduledFor?.toISOString())).toEqual([
      '2026-12-07T04:00:00.000Z',
      '2026-12-07T13:00:00.000Z',
      '2026-12-08T04:00:00.000Z',
    ]);
    expect(runs.every((r) => r.target.type === 'social_post' && r.source === 'schedule')).toBe(true);
    for (const run of runs) await finished(s, run);
    // Three slots, three different posts on the Page, and the automation is still on.
    expect(s.page.posts).toHaveLength(3);
    expect(new Set(s.page.posts.map((p) => p.message)).size).toBe(3);
    expect(await triggerOf(s)).toMatchObject({
      enabled: true,
      firedCount: 3,
      nextFireAt: new Date('2026-12-08T13:00:00Z'),
    });
  });

  it('keeps firing after a failed occurrence', async () => {
    const s = await setup({ maxAttempts: 1 });
    await arm(s, '2026-12-07T04:00:00Z');
    const clock = new FakeClock(Date.parse('2026-12-07T04:00:01Z'));
    const sched = scheduler(clock, 'w1', s);
    s.page.state.mode = 'reject';
    await sched.tick();
    const [failed] = await runsOf(s);
    expect((await finished(s, failed as { _id: Types.ObjectId })).status).toBe('failed');

    s.page.state.mode = 'ok';
    clock.set('2026-12-07T13:00:01Z');
    expect((await sched.tick()).runsCreated).toBe(1);
    await sched.stop();
    const [, next] = await runsOf(s);
    expect((await finished(s, next as { _id: Types.ObjectId })).status).toBe('succeeded');
    expect(await triggerOf(s)).toMatchObject({ enabled: true, nextFireAt: new Date('2026-12-08T04:00:00Z') });
  });

  it('creates nothing while the trigger is off, and a paused slot is left out', async () => {
    const s = await setup();
    // Paused or stopped: the API clears the next slot, so the due scan never sees the trigger.
    await arm(s, null, false);
    const clock = new FakeClock(Date.parse('2026-12-07T13:00:01Z'));
    const sched = scheduler(clock, 'w1', s);
    expect((await sched.tick()).runsCreated).toBe(0);
    expect(await runsOf(s)).toHaveLength(0);

    // Back on with the 18:00 slot paused: only 09:00 fires.
    await db.models.Trigger.updateOne(
      { workspaceId: new Types.ObjectId(s.ctx.workspaceId), _id: s.trigger._id },
      { $set: { 'schedule.slots.1.enabled': false } },
    );
    await arm(s, '2026-12-08T04:00:00Z');
    clock.set('2026-12-08T04:00:01Z');
    expect((await sched.tick()).runsCreated).toBe(1);
    expect((await triggerOf(s)).nextFireAt).toEqual(new Date('2026-12-09T04:00:00Z'));
    await sched.stop();
  });
});
