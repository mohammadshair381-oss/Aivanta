import { signWebhookBody } from '@triggerx/core';
import type { TestDatabase } from '@triggerx/db/testing';
import { type WebhookCredentials, apiRoutes } from '@triggerx/shared';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { DEFAULT_TRIGGER_SETTINGS } from '../../config';
import {
  type TestClient,
  bootstrapAdmin,
  buildTestApp,
  clearDatabase,
  openTestDatabase,
} from '../../test-helpers';
import { createPrompt, createTrigger, fakeDns, hookPath, webhookTrigger } from './trigger-test-helpers';

let db: TestDatabase;
let app: Express;
let admin: TestClient;
let promptId: string;
const NOW = new Date('2099-03-01T10:00:00Z');
const unix = Math.floor(NOW.getTime() / 1000);

async function setup(triggers: Partial<typeof DEFAULT_TRIGGER_SETTINGS> = {}) {
  await clearDatabase(db);
  ({ app } = await buildTestApp(db, {
    now: () => NOW,
    resolveHost: fakeDns,
    config: { triggers: { ...DEFAULT_TRIGGER_SETTINGS, ...triggers } },
  }));
  admin = await bootstrapAdmin(app);
  promptId = (await createPrompt(admin)).id;
}

const post = (path: string, body: unknown, headers: Record<string, string> = {}) => {
  let req = request(app).post(path);
  for (const [k, v] of Object.entries(headers)) req = req.set(k, v);
  return typeof body === 'string'
    ? req.set('content-type', headers['content-type'] ?? 'application/json').send(body)
    : req.send(body as object);
};

beforeAll(async () => {
  db = await openTestDatabase(inject('mongoUri'), 'api_webhooks');
});

afterAll(async () => {
  await db.dropAndClose();
});

beforeEach(async () => {
  await setup();
});

describe('inbound webhooks (P6-06, P6-09)', () => {
  it('accepts a payload with 202 and maps it into a queued run', async () => {
    const trigger = await createTrigger(admin, webhookTrigger(promptId));
    const res = await post(hookPath(trigger.webhook!.url), { subject: 'Quarterly report' });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ runId: expect.any(String), status: 'queued', duplicate: false });
    const run = await admin.get(apiRoutes.run(res.body.runId));
    expect(run.body).toMatchObject({ source: 'webhook', input: { topic: 'Quarterly report', count: 3 } });
  });

  it('returns the existing run for a repeated Idempotency-Key', async () => {
    const trigger = await createTrigger(admin, webhookTrigger(promptId));
    const path = hookPath(trigger.webhook!.url);
    const first = await post(path, { subject: 'a' }, { 'Idempotency-Key': 'evt_123' });
    const again = await post(path, { subject: 'a' }, { 'Idempotency-Key': 'evt_123' });
    expect(again.status).toBe(202);
    expect(again.body).toEqual({ runId: first.body.runId, status: 'queued', duplicate: true });
    const other = await post(path, { subject: 'a' }, { 'Idempotency-Key': 'evt_124' });
    expect(other.body.runId).not.toBe(first.body.runId);
    expect((await admin.get(apiRoutes.runs)).body.total).toBe(2);
  });

  it('verifies HMAC signatures when required', async () => {
    const trigger = await createTrigger(
      admin,
      webhookTrigger(promptId, { webhook: { requireSignature: true } }),
    );
    const creds = (await admin.get(apiRoutes.triggerWebhook(trigger.id))).body as WebhookCredentials;
    expect(creds.secret).toMatch(/^whsec_/);
    const path = hookPath(creds.url);
    const body = JSON.stringify({ subject: 'signed' });
    expect((await post(path, body)).status).toBe(401);
    const wrong = await post(path, body, {
      'X-TriggerX-Timestamp': String(unix),
      'X-TriggerX-Signature': signWebhookBody('whsec_wrong', unix, body),
    });
    expect(wrong.status).toBe(401);
    const stale = await post(path, body, {
      'X-TriggerX-Timestamp': String(unix - 3_600),
      'X-TriggerX-Signature': signWebhookBody(creds.secret, unix - 3_600, body),
    });
    expect(stale.body.error.message).toMatch(/too old/);
    const ok = await post(path, body, {
      'X-TriggerX-Timestamp': String(unix),
      'X-TriggerX-Signature': signWebhookBody(creds.secret, unix, body),
    });
    expect(ok.status).toBe(202);
  });

  it('enforces the payload size limit, JSON and media types', async () => {
    await setup({ webhookMaxBytes: 1_024 });
    const trigger = await createTrigger(admin, webhookTrigger(promptId));
    const path = hookPath(trigger.webhook!.url);
    expect((await post(path, { subject: 'x'.repeat(2_000) })).status).toBe(413);
    expect((await post(path, '{"subject": ')).status).toBe(400);
    expect(
      (await post(path, 'subject=x', { 'content-type': 'application/x-www-form-urlencoded' })).status,
    ).toBe(415);
    const text = await post(path, 'hello', { 'content-type': 'text/plain' });
    // A text body arrives as payload.text, which this trigger does not map, so topic is missing.
    expect(text.status).toBe(422);
    expect(text.body.error.details).toEqual([{ path: 'payload.topic', message: 'topic is required' }]);
  });

  it('rate-limits each trigger separately', async () => {
    await setup({ webhooksPerMinute: 2 });
    const a = await createTrigger(admin, webhookTrigger(promptId, { name: 'A' }));
    const b = await createTrigger(admin, webhookTrigger(promptId, { name: 'B' }));
    const statuses = [];
    for (let i = 0; i < 3; i += 1)
      statuses.push((await post(hookPath(a.webhook!.url), { subject: 'x' })).status);
    expect(statuses).toEqual([202, 202, 429]);
    expect((await post(hookPath(b.webhook!.url), { subject: 'x' })).status).toBe(202);
  });

  it('rejects unknown, disabled and rotated URLs', async () => {
    expect((await post('/hooks/not-a-real-token-at-all-000000000000', {})).status).toBe(404);
    const trigger = await createTrigger(admin, webhookTrigger(promptId));
    const oldPath = hookPath(trigger.webhook!.url);
    await admin.write('put', apiRoutes.triggerEnabled(trigger.id), { enabled: false });
    expect((await post(oldPath, { subject: 'x' })).status).toBe(409);
    await admin.write('put', apiRoutes.triggerEnabled(trigger.id), { enabled: true });
    const rotated = (await admin.write('post', apiRoutes.triggerWebhookRotate(trigger.id), { part: 'url' }))
      .body as WebhookCredentials;
    expect(rotated.url).not.toBe(trigger.webhook!.url);
    expect((await post(oldPath, { subject: 'x' })).status).toBe(404);
    expect((await post(hookPath(rotated.url), { subject: 'x' })).status).toBe(202);
    const before = (await admin.get(apiRoutes.triggerWebhook(trigger.id))).body as WebhookCredentials;
    const newSecret = (
      await admin.write('post', apiRoutes.triggerWebhookRotate(trigger.id), { part: 'secret' })
    ).body as WebhookCredentials;
    expect(newSecret.secret).not.toBe(before.secret);
    expect(newSecret.url).toBe(before.url);
  });

  it('needs no session or CSRF token, and ignores cookies', async () => {
    const trigger = await createTrigger(admin, webhookTrigger(promptId));
    const res = await admin.agent
      .post(hookPath(trigger.webhook!.url))
      .send({ subject: 'from a browser session' });
    expect(res.status).toBe(202);
  });
});
