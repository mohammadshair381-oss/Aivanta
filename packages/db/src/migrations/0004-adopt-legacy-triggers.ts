import { Types } from 'mongoose';
import type { Database } from '../connection';
import { MigrationError, type Migration } from './runner';

type Db = NonNullable<Database['connection']['db']>;
type ObjectId = Types.ObjectId;

/**
 * Simplified automations (ADR-042): every trigger belongs to an automation.
 *  - Facebook automations (all automations before ADR-042) get `engine: 'social_post'`,
 *    `planStatus: 'legacy'` and their Facebook Page as `targetSpec`; their trigger is marked managed.
 *  - Every live trigger for a prompt, browser task or workflow that no automation owns becomes a
 *    `legacy` automation pointing at it (the trigger keeps running its target exactly as before)
 *    and is marked managed.
 * Additive and idempotent: nothing is deleted, and documents already in the target state are left
 * alone. Refuses to run while two automations share one trigger (the new unique index would fail).
 * `dryRun` reports every document it would add or change, and writes nothing.
 */

interface PlanReport {
  duplicateTriggerOwners: Array<{ workspaceId: string; triggerId: string; automations: string[] }>;
  facebookBackfill: Array<{
    automationId: string;
    name: string;
    set: Record<string, unknown>;
    triggerManaged: string;
  }>;
  adopt: Array<{
    workspaceId: string;
    triggerId: string;
    triggerName: string;
    target: string;
    newAutomation: { name: string; instruction: string; status: string; aiConnectionId: string | null };
  }>;
  alreadyDone: { facebookAutomations: number; ownedTriggers: number };
  skipped: Array<{ triggerId: string; reason: string }>;
}

const LABELS: Record<string, string> = {
  prompt: 'prompt',
  browser_task: 'browser task',
  workflow: 'workflow',
};
const TARGET_COLLECTIONS: Record<string, string> = {
  prompt: 'prompts',
  browser_task: 'browserTasks',
  workflow: 'workflows',
};

async function plan(db: Db): Promise<PlanReport> {
  const automations = db.collection('automations');
  const triggers = db.collection('triggers');
  const report: PlanReport = {
    duplicateTriggerOwners: [],
    facebookBackfill: [],
    adopt: [],
    alreadyDone: { facebookAutomations: 0, ownedTriggers: 0 },
    skipped: [],
  };
  for await (const d of automations.aggregate<{ _id: { ws: ObjectId; t: ObjectId }; ids: ObjectId[] }>([
    { $match: { triggerId: { $type: 'objectId' } } },
    { $group: { _id: { ws: '$workspaceId', t: '$triggerId' }, ids: { $push: '$_id' }, n: { $sum: 1 } } },
    { $match: { n: { $gt: 1 } } },
  ])) {
    report.duplicateTriggerOwners.push({
      workspaceId: String(d._id.ws),
      triggerId: String(d._id.t),
      automations: d.ids.map(String),
    });
  }
  for await (const a of automations.find(
    {},
    { projection: { name: 1, engine: 1, planStatus: 1, targetSpec: 1, accountId: 1, triggerId: 1 } },
  )) {
    if (a.engine && a.engine !== 'social_post') continue;
    const set: Record<string, unknown> = {};
    if (!a.engine) set.engine = 'social_post';
    if (!a.planStatus) set.planStatus = 'legacy';
    if (!a.targetSpec)
      set.targetSpec = {
        kind: 'facebook_page',
        accountId: a.accountId ?? null,
        path: null,
        url: null,
        sessionId: null,
      };
    const trigger = a.triggerId
      ? await triggers.findOne({ _id: a.triggerId }, { projection: { managed: 1 } })
      : null;
    const triggerNeedsFlag = Boolean(trigger && trigger.managed !== true);
    if (Object.keys(set).length === 0 && !triggerNeedsFlag) {
      report.alreadyDone.facebookAutomations += 1;
      continue;
    }
    report.facebookBackfill.push({
      automationId: String(a._id),
      name: String(a.name),
      set,
      triggerManaged: triggerNeedsFlag
        ? `set managed=true on trigger ${String(a.triggerId)}`
        : 'already managed or missing',
    });
  }
  for await (const t of triggers.find(
    { deletedAt: null, 'target.type': { $in: ['prompt', 'browser_task', 'workflow'] } },
    {
      projection: {
        name: 1,
        description: 1,
        enabled: 1,
        target: 1,
        workspaceId: 1,
        managed: 1,
        createdBy: 1,
      },
    },
  )) {
    const owner = await automations.findOne(
      { workspaceId: t.workspaceId, triggerId: t._id, archivedAt: null },
      { projection: { _id: 1 } },
    );
    if (owner) {
      report.alreadyDone.ownedTriggers += 1;
      continue;
    }
    const collection = TARGET_COLLECTIONS[t.target.type as string];
    if (!collection) {
      report.skipped.push({
        triggerId: String(t._id),
        reason: `unknown target type ${String(t.target.type)}`,
      });
      continue;
    }
    const target = await db
      .collection(collection)
      .findOne({ _id: t.target.id }, { projection: { name: 1, settings: 1 } });
    const label = LABELS[t.target.type as string];
    const description = String(t.description ?? '').trim();
    report.adopt.push({
      workspaceId: String(t.workspaceId),
      triggerId: String(t._id),
      triggerName: String(t.name),
      target: `${label} "${target?.name ?? String(t.target.id)}"${target ? '' : ' (not found)'}`,
      newAutomation: {
        name: String(t.name).slice(0, 100),
        instruction: (description || `Runs the ${label} "${target?.name ?? String(t.target.id)}"`).slice(
          0,
          4_000,
        ),
        status: t.enabled ? 'active' : 'paused',
        aiConnectionId:
          t.target.type === 'prompt' && target?.settings?.connectionId
            ? String(target.settings.connectionId)
            : null,
      },
    });
  }
  return report;
}

export const adoptLegacyTriggers: Migration = {
  id: '0004-adopt-legacy-triggers',
  description:
    'Simplified automations: mark Facebook automations and adopt every other trigger as a legacy automation',
  async dryRun({ db }) {
    return plan(db.connection.db as Db);
  },
  async up({ db, logger }) {
    const native = db.connection.db as Db;
    const report = await plan(native);
    if (report.duplicateTriggerOwners.length) {
      throw new MigrationError(
        `${report.duplicateTriggerOwners.length} trigger(s) are owned by more than one automation; resolve them before running this migration (see the dry run).`,
      );
    }
    const automations = native.collection('automations');
    const triggers = native.collection('triggers');
    const ObjectId = Types.ObjectId;
    for (const item of report.facebookBackfill) {
      const _id = new ObjectId(item.automationId);
      if (Object.keys(item.set).length)
        await automations.updateOne({ _id, engine: { $in: [null, 'social_post'] } }, { $set: item.set });
      const doc = await automations.findOne({ _id }, { projection: { triggerId: 1 } });
      if (doc?.triggerId) await triggers.updateOne({ _id: doc.triggerId }, { $set: { managed: true } });
    }
    for (const item of report.adopt) {
      const workspaceId = new ObjectId(item.workspaceId);
      const triggerId = new ObjectId(item.triggerId);
      // Re-checked here: adopted by the app between the plan and now means nothing to do.
      const owner = await automations.findOne(
        { workspaceId, triggerId, archivedAt: null },
        { projection: { _id: 1 } },
      );
      if (!owner) {
        const trigger = await triggers.findOne(
          { _id: triggerId },
          { projection: { target: 1, createdBy: 1 } },
        );
        const at = new Date();
        await automations.insertOne({
          workspaceId,
          name: item.newAutomation.name,
          status: item.newAutomation.status,
          engine: 'legacy',
          planStatus: 'legacy',
          targetSpec: { kind: 'legacy', path: null, url: null, accountId: null, sessionId: null },
          instruction: item.newAutomation.instruction,
          plan: null,
          plannedAt: null,
          planConnectionId: null,
          managedPromptId: null,
          legacyTarget: { type: trigger?.target?.type, id: trigger?.target?.id },
          ...(item.newAutomation.aiConnectionId
            ? { ai: { connectionId: new ObjectId(item.newAutomation.aiConnectionId), model: null } }
            : {}),
          approvalRequired: false,
          groups: [],
          triggerId,
          archivedAt: null,
          createdBy: trigger?.createdBy ?? null,
          updatedBy: null,
          createdAt: at,
          updatedAt: at,
        });
      }
      await triggers.updateOne({ _id: triggerId }, { $set: { managed: true } });
    }
    logger.info(
      { facebook: report.facebookBackfill.length, adopted: report.adopt.length },
      'adopted triggers as automations',
    );
  },
};
