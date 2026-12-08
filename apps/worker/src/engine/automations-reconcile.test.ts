// The maintenance reconciler's automation repairs (ADR-042): a managed trigger no live automation
// owns is turned off (and audited); an automation whose trigger is gone is archived when legacy,
// paused when not.
import { type TriggerWrite } from '@aivanta/db';
import { createTestDatabase, type TestDatabase } from '@aivanta/db/testing';
import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createMaintenance } from './maintenance';
import { type Harness, prepare, silent } from './test-fixtures';

let db: TestDatabase;
let h: Harness;

const trigger = (overrides: Partial<TriggerWrite>): TriggerWrite => ({
  name: 'Digest',
  description: '',
  tags: [],
  enabled: true,
  type: 'manual',
  schedule: null,
  event: null,
  webhook: null,
  target: { type: 'prompt', id: new Types.ObjectId(), versionPolicy: 'latest', version: null },
  inputMapping: {},
  retry: { maxAttempts: 1, backoff: 'fixed', initialDelaySeconds: 1, maxDelaySeconds: 1 },
  timeoutSeconds: 60,
  concurrencyPolicy: 'allow',
  outputActions: [{ type: 'store' }],
  nextFireAt: null,
  nextDueAt: null,
  updatedBy: null,
  ...overrides,
});

const maintenance = () =>
  createMaintenance({
    config: {
      recoveryIntervalMs: 60_000,
      reconcileIntervalMs: 60_000,
      retentionIntervalMs: 60_000,
      retentionDays: 30,
      leaseMs: 3_000,
    },
    queue: h.queue,
    repos: h.repos,
    logger: silent,
  });

beforeAll(async () => {
  db = await createTestDatabase(inject('mongoUri'), 'automations_reconcile');
});
afterAll(async () => {
  await db.dropAndClose();
});
beforeEach(async () => {
  h = await prepare(db);
});

describe('automation reconciler (ADR-042)', () => {
  it('turns off a managed trigger that no automation owns, once, and audits it', async () => {
    const orphan = await h.repos.triggers.create(
      h.ctx,
      new Types.ObjectId(),
      trigger({ name: 'Orphan', managed: true }),
      null,
    );
    const owned = await h.repos.triggers.create(
      h.ctx,
      new Types.ObjectId(),
      trigger({ name: 'Owned', managed: true }),
      null,
    );
    await h.repos.automations.createLegacy(h.ctx, {
      id: new Types.ObjectId(),
      name: 'Owned',
      instruction: 'Runs the prompt',
      triggerId: owned._id,
      legacyTarget: { type: 'prompt', id: owned.target.id },
      status: 'active',
      ai: null,
      createdBy: null,
    });
    const unmanaged = await h.repos.triggers.create(
      h.ctx,
      new Types.ObjectId(),
      trigger({ name: 'Plain' }),
      null,
    );

    expect((await maintenance().reconcile()).orphanTriggers).toBe(1);
    expect((await h.repos.triggers.get(h.ctx, orphan._id.toString()))?.enabled).toBe(false);
    expect((await h.repos.triggers.get(h.ctx, owned._id.toString()))?.enabled).toBe(true);
    expect((await h.repos.triggers.get(h.ctx, unmanaged._id.toString()))?.enabled).toBe(true);
    const [audit] = await h.repos.audit.list(h.ctx, { action: 'automation.orphan_trigger_disabled' });
    expect(audit).toMatchObject({ targetId: orphan._id.toString(), outcome: 'success' });
    // Already off: the next pass leaves it alone.
    expect((await maintenance().reconcile()).orphanTriggers).toBe(0);
  });

  it('archives a legacy automation whose trigger was deleted, and pauses any other kind', async () => {
    const legacyTrigger = await h.repos.triggers.create(
      h.ctx,
      new Types.ObjectId(),
      trigger({ name: 'Legacy', managed: true }),
      null,
    );
    const legacy = await h.repos.automations.createLegacy(h.ctx, {
      id: new Types.ObjectId(),
      name: 'Legacy',
      instruction: 'Runs the prompt',
      triggerId: legacyTrigger._id,
      legacyTarget: { type: 'prompt', id: legacyTrigger.target.id },
      status: 'active',
      ai: null,
      createdBy: null,
    });
    const facebookId = new Types.ObjectId();
    await h.repos.automations.create(h.ctx, {
      id: facebookId,
      triggerId: new Types.ObjectId(), // a trigger that does not exist
      status: 'active',
      createdBy: null,
      name: 'Daily post',
      content: {
        source: 'Tips',
        category: '',
        language: 'English',
        tone: '',
        audience: '',
        instructions: '',
        hashtagCount: 0,
      },
      ai: { connectionId: h.connectionId, model: null },
      platform: 'facebook_page',
      accountId: new Types.ObjectId(),
      design: { mode: 'none', imageUrls: [] },
      approvalRequired: true,
      groups: [],
      engine: 'social_post',
      planStatus: 'legacy',
    });
    await h.repos.triggers.softDelete(h.ctx, legacyTrigger._id.toString(), null);

    expect((await maintenance().reconcile()).automationsWithoutTrigger).toBe(2);
    expect((await h.repos.automations.get(h.ctx, legacy._id))?.archivedAt).toBeInstanceOf(Date);
    const facebook = await h.repos.automations.get(h.ctx, facebookId);
    expect(facebook).toMatchObject({ status: 'paused', archivedAt: null });
    expect(await h.repos.audit.list(h.ctx, { action: 'automation.paused_trigger_missing' })).toHaveLength(1);
    // Nothing more to do on the next pass.
    expect((await maintenance().reconcile()).automationsWithoutTrigger).toBe(0);
  });
});
