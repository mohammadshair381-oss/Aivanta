// Every trigger belongs to an automation (ADR-042). A trigger made the old way (the Triggers page,
// or the API with a token) for a prompt, browser task or workflow is adopted as a `legacy`
// automation, so nothing becomes invisible once the Triggers page is gone. The trigger keeps
// running its target exactly as before. Safe to call again: an adopted trigger is left alone.
import { Types } from 'mongoose';
import type { AutomationStatusName, TriggerDoc } from './models';
import type { WorkspaceContext } from './repositories/ids';
import type { PromptRepository } from './repositories/prompts';
import type { AutomationRepository } from './repositories/social';
import type { TriggerRepository } from './repositories/triggers';
import { type TargetRepositories, lookupTarget } from './targets';

/** Targets an automation of their own already owns (never adopted as legacy). */
const AUTOMATION_TARGETS = new Set(['social_post', 'agent_task']);
const LABELS: Record<string, string> = {
  prompt: 'prompt',
  browser_task: 'browser task',
  workflow: 'workflow',
};

export type AdoptionOutcome = 'adopted' | 'already_owned' | 'skipped';

export interface AdoptionRepositories extends TargetRepositories {
  automations: AutomationRepository;
  triggers: TriggerRepository;
  prompts: PromptRepository;
}

/** What adopting `trigger` writes: a pure description, used by the migration's dry run too. */
export function legacyAutomationFor(
  trigger: Pick<TriggerDoc, 'name' | 'description' | 'enabled' | 'target' | 'createdBy'>,
  targetName: string | null,
): { name: string; instruction: string; status: AutomationStatusName } {
  const label = LABELS[trigger.target.type] ?? trigger.target.type;
  const description = (trigger.description ?? '').trim();
  return {
    name: trigger.name.slice(0, 100),
    instruction: (description || `Runs the ${label} "${targetName ?? trigger.target.id.toString()}"`).slice(
      0,
      4_000,
    ),
    status: trigger.enabled ? 'active' : 'paused',
  };
}

export async function adoptTrigger(
  repos: AdoptionRepositories,
  ctx: WorkspaceContext,
  trigger: TriggerDoc,
): Promise<AdoptionOutcome> {
  if (trigger.deletedAt || AUTOMATION_TARGETS.has(trigger.target.type)) return 'skipped';
  const owner = await repos.automations.byTrigger(ctx, trigger._id);
  if (owner) {
    if (!trigger.managed) await repos.triggers.setManaged(ctx, trigger._id, true);
    return 'already_owned';
  }
  const target = await lookupTarget(repos, ctx, {
    type: trigger.target.type,
    id: trigger.target.id.toString(),
    versionPolicy: trigger.target.versionPolicy,
    version: trigger.target.version ?? null,
  });
  // A prompt carries an AI connection; it becomes the automation's assignment (by ID, R-6).
  const prompt =
    trigger.target.type === 'prompt' ? await repos.prompts.get(ctx, trigger.target.id.toString()) : null;
  const connectionId = prompt?.settings?.connectionId ?? null;
  const fields = legacyAutomationFor(trigger, target.ok ? target.name : null);
  try {
    await repos.automations.createLegacy(ctx, {
      id: new Types.ObjectId(),
      ...fields,
      triggerId: trigger._id,
      legacyTarget: { type: trigger.target.type, id: trigger.target.id },
      ai: connectionId ? { connectionId, model: prompt?.settings?.model ?? null } : null,
      createdBy: trigger.createdBy,
    });
  } catch (err) {
    // Adopted at the same moment elsewhere: the one-trigger-per-automation index refused a second.
    if ((err as { code?: number }).code !== 11000) throw err;
  }
  await repos.triggers.setManaged(ctx, trigger._id, true);
  return 'adopted';
}
