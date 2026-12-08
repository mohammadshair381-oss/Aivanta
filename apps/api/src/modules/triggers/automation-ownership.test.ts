// Every trigger belongs to an automation (ADR-042), without changing how today's Triggers page works:
// triggers made there are adopted as legacy automations and stay editable there (the automation
// follows); automation-owned targets cannot be created through the Triggers API; agent automations
// are admin-only; Facebook runs cannot be re-run (that would publish twice).
import type { TestDatabase } from '@aivanta/db/testing';
import { type RunDetail, apiRoutes } from '@aivanta/shared';
import type { Express } from 'express';
import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import {
  type TestClient,
  addMember,
  bootstrapAdmin,
  buildTestApp,
  clearDatabase,
  openTestDatabase,
} from '../../test-helpers';
import { createPrompt, createTrigger, fakeDns, triggerBody } from './trigger-test-helpers';

let db: TestDatabase;
let app: Express;
let repos: Awaited<ReturnType<typeof buildTestApp>>['repos'];
let admin: TestClient;
let editor: TestClient;
let promptId: string;
let ctx: { workspaceId: string };

beforeAll(async () => {
  db = await openTestDatabase(inject('mongoUri'), 'api_automation_ownership');
});
afterAll(async () => {
  await db.dropAndClose();
});
beforeEach(async () => {
  await clearDatabase(db);
  ({ app, repos } = await buildTestApp(db, { resolveHost: fakeDns }));
  admin = await bootstrapAdmin(app);
  editor = await addMember(app, admin, 'editor');
  promptId = (await createPrompt(admin)).id;
  const ws = await repos.identity.getDefaultWorkspace();
  ctx = { workspaceId: ws!._id.toString() };
});

describe('triggers made on the Triggers page (ADR-042)', () => {
  it('are adopted as legacy automations, stay editable there, and the automation follows', async () => {
    const created = await createTrigger(admin, triggerBody(promptId, { name: 'Morning digest' }));
    const automation = await repos.automations.byTrigger(ctx, created.id);
    expect(automation).toMatchObject({
      engine: 'legacy',
      planStatus: 'legacy',
      name: 'Morning digest',
      status: 'active',
      legacyTarget: { type: 'prompt' },
    });
    expect((await repos.triggers.get(ctx, created.id))?.managed).toBe(true);
    // Today's Automations page (Facebook) does not list it.
    expect((await admin.get(apiRoutes.automations)).body.items).toEqual([]);

    // Still editable on the Triggers page; the automation follows.
    const edit = await admin.write(
      'put',
      apiRoutes.trigger(created.id),
      triggerBody(promptId, { name: 'Evening digest' }),
    );
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    expect((await repos.automations.byTrigger(ctx, created.id))?.name).toBe('Evening digest');
    expect((await admin.write('put', apiRoutes.triggerEnabled(created.id), { enabled: false })).status).toBe(
      200,
    );
    expect((await repos.automations.byTrigger(ctx, created.id))?.status).toBe('paused');

    // A copy is adopted too; deleting the trigger archives its automation.
    const copy = await admin.write('post', apiRoutes.triggerDuplicate(created.id));
    expect(copy.status).toBe(201);
    expect(await repos.automations.byTrigger(ctx, (copy.body as { id: string }).id)).toMatchObject({
      engine: 'legacy',
    });
    expect((await admin.write('delete', apiRoutes.trigger(created.id))).status).toBe(204);
    expect(await repos.automations.byTrigger(ctx, created.id)).toBeNull();
    expect(await repos.automations.listAll(ctx)).toHaveLength(1);
  });

  it('cannot target what only an automation may run', async () => {
    for (const type of ['social_post', 'agent_task'] as const) {
      const res = await admin.write('post', apiRoutes.triggers, {
        ...triggerBody(promptId),
        target: { type, id: new Types.ObjectId().toString(), versionPolicy: 'latest', version: null },
      });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('Triggers for this target are created by their automation');
    }
  });
});

describe('agent automations are admin-only (ADR-042)', () => {
  it('lets only admins run or switch a trigger that starts an agent', async () => {
    const automationId = new Types.ObjectId();
    const triggerId = new Types.ObjectId();
    await db.connection.collection('automations').insertOne({
      _id: automationId,
      workspaceId: new Types.ObjectId(ctx.workspaceId),
      name: 'Summarize sales',
      status: 'active',
      engine: 'agent_folder',
      planStatus: 'planned',
      targetSpec: { kind: 'folder', path: 'D:\\Aivanta-OpenCode-Test' },
      instruction: 'Summarize sales.csv into summary.md',
      plan: null,
      triggerId,
      archivedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await repos.triggers.create(
      ctx,
      triggerId,
      {
        name: 'Summarize sales',
        description: '',
        tags: [],
        enabled: true,
        type: 'manual',
        schedule: null,
        event: null,
        webhook: null,
        target: { type: 'agent_task', id: automationId, versionPolicy: 'latest', version: null },
        inputMapping: {},
        retry: { maxAttempts: 1, backoff: 'fixed', initialDelaySeconds: 1, maxDelaySeconds: 1 },
        timeoutSeconds: 600,
        concurrencyPolicy: 'skip_if_running',
        outputActions: [{ type: 'store' }],
        nextFireAt: null,
        nextDueAt: null,
        updatedBy: null,
        managed: true,
      },
      null,
    );
    const id = triggerId.toString();
    expect((await editor.write('post', apiRoutes.triggerRun(id), {})).status).toBe(403);
    // Switching it on or off belongs to its task (409, for everyone), not the Triggers page.
    expect((await editor.write('put', apiRoutes.triggerEnabled(id), { enabled: false })).status).toBe(409);
    expect((await admin.write('put', apiRoutes.triggerEnabled(id), { enabled: false })).status).toBe(409);
    // It cannot be copied, by anyone, even once its automation is gone.
    expect((await admin.write('post', apiRoutes.triggerDuplicate(id))).status).toBe(409);
    await db.connection
      .collection('automations')
      .updateOne({ _id: automationId }, { $set: { archivedAt: new Date() } });
    expect((await admin.write('post', apiRoutes.triggerDuplicate(id))).status).toBe(400);
    expect((await editor.write('post', apiRoutes.triggerDuplicate(id))).status).toBe(403);
    await db.connection
      .collection('automations')
      .updateOne({ _id: automationId }, { $set: { archivedAt: null } });
    // Its trigger is changed through its automation, never on the Triggers page.
    expect((await admin.write('put', apiRoutes.trigger(id), triggerBody(promptId))).status).toBe(409);
    expect((await admin.write('delete', apiRoutes.trigger(id))).status).toBe(409);
    // An admin may run it: one queued agent run, with the automation's instruction as input.
    const run = await admin.write('post', apiRoutes.triggerRun(id), {});
    expect(run.status, JSON.stringify(run.body)).toBe(201);
    const detail = (await admin.get(apiRoutes.run((run.body as { run: { id: string } }).run.id)))
      .body as RunDetail;
    expect(detail).toMatchObject({
      status: 'queued',
      maxAttempts: 1,
      target: { type: 'agent_task', name: 'Summarize sales' },
    });
  });
});

describe('Facebook runs cannot be run again (ADR-042)', () => {
  it('refuses a re-run, which would publish the post a second time', async () => {
    const { run } = await repos.runs.createQueued(ctx, {
      idempotencyKey: 'social:1',
      triggerId: null,
      triggerName: null,
      source: 'manual',
      target: { type: 'social_post', id: new Types.ObjectId(), name: 'Daily post', version: 1 },
      maxAttempts: 1,
      chainDepth: 0,
      parentRunId: null,
      input: {},
      context: {},
      scheduledFor: null,
      retry: { maxAttempts: 1, backoff: 'fixed', initialDelaySeconds: 1, maxDelaySeconds: 1 },
      timeoutSeconds: 60,
      concurrencyPolicy: 'allow',
      outputActions: [{ type: 'store' }],
      createdBy: null,
    });
    const res = await admin.write('post', apiRoutes.runRerun(run._id.toString()));
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toContain('publish the post a second time');
  });
});
