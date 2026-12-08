// What a trigger runs (Phase 9: prompts and browser tasks): one lookup shared by trigger
// validation (API) and run creation (API and worker), so both apply the same rules.
import type { VariableDefinition } from '@aivanta/core';
import type { BrowserTaskRepository } from './repositories/browser';
import type { WorkspaceContext } from './repositories/ids';
import type { PromptRepository } from './repositories/prompts';
import { type AutomationDoc, engineOf } from './models/social';
import type { AutomationRepository } from './repositories/social';
import type { WorkflowRepository } from './repositories/workflows';

export interface TargetRepositories {
  prompts: PromptRepository;
  browserTasks: BrowserTaskRepository;
  workflows: WorkflowRepository;
  automations: AutomationRepository;
}

export interface TargetRef {
  type: string;
  id: string;
  versionPolicy: 'latest' | 'pinned';
  version: number | null;
}

export type TargetLookup =
  | {
      ok: true;
      name: string;
      version: number;
      variables: VariableDefinition[];
      archived: boolean;
      /** The run's whole input, when the target supplies it itself (agent automations, ADR-042). */
      runInput?: Record<string, unknown>;
    }
  | { ok: false; field: 'type' | 'id' | 'version'; message: string };

const LABELS: Record<string, string> = {
  prompt: 'prompt',
  browser_task: 'browser task',
  workflow: 'workflow',
  social_post: 'automation',
  agent_task: 'automation',
};

const FOLDER_CHECKS = new Set(['file_changed', 'file_exists', 'file_contains']);
const strings = (value: unknown, max: number): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string' && v.trim() !== '').slice(0, max)
    : [];

/**
 * The input of an agent run started by an automation's trigger: the user's instruction and, when
 * the plan names one, the file whose exact text Aivanta checks afterwards (agent executor, ADR-039).
 * A planned folder task (ADR-044) also carries its folder, steps, limits and host checks.
 */
export function agentRunInput(
  automation: Pick<AutomationDoc, 'instruction' | 'plan'> &
    Partial<Pick<AutomationDoc, 'engine' | 'planStatus' | 'targetSpec'>>,
): Record<string, unknown> {
  const plan = (automation.plan ?? null) as Record<string, unknown> | null;
  const folderPath = automation.targetSpec?.kind === 'folder' ? automation.targetSpec.path : null;
  if (automation.engine === 'agent_folder' && automation.planStatus === 'planned' && folderPath) {
    const verification = Array.isArray(plan?.verification) ? (plan.verification as unknown[]) : [];
    return {
      instruction: automation.instruction ?? '',
      check: null,
      folder: {
        path: folderPath,
        steps: strings(plan?.steps, 10),
        constraints: strings(plan?.constraints, 10),
        checks: verification
          .filter(
            (v): v is { type: string; path: string; text?: unknown } =>
              typeof v === 'object' &&
              v !== null &&
              FOLDER_CHECKS.has(String((v as { type?: unknown }).type)) &&
              typeof (v as { path?: unknown }).path === 'string' &&
              (v as { path: string }).path !== '',
          )
          .slice(0, 3)
          .map((v) => ({ type: v.type, path: v.path, text: typeof v.text === 'string' ? v.text : '' })),
      },
    };
  }
  const websiteUrl = automation.targetSpec?.kind === 'website' ? automation.targetSpec.url : null;
  if (automation.engine === 'agent_website' && automation.planStatus === 'planned' && websiteUrl) {
    const verification = Array.isArray(plan?.verification) ? (plan.verification as unknown[]) : [];
    return {
      instruction: automation.instruction ?? '',
      check: null,
      website: {
        url: websiteUrl,
        sessionId: automation.targetSpec?.sessionId?.toString() ?? null,
        steps: strings(plan?.steps, 10),
        constraints: strings(plan?.constraints, 10),
        checks: verification
          .filter(
            (v): v is { type: string; text?: unknown } =>
              typeof v === 'object' &&
              v !== null &&
              ['page_contains', 'agent_report'].includes(String((v as { type?: unknown }).type)),
          )
          .slice(0, 3)
          .map((v) => ({ type: v.type, text: typeof v.text === 'string' ? v.text : '' })),
      },
    };
  }
  const verification = plan?.verification;
  const contains = Array.isArray(verification)
    ? (verification as Array<{ type?: unknown; path?: unknown; text?: unknown }>).find(
        (v) =>
          v.type === 'file_contains' && typeof v.path === 'string' && v.path && typeof v.text === 'string',
      )
    : undefined;
  return {
    instruction: automation.instruction ?? '',
    check: contains ? { path: contains.path, content: contains.text } : null,
  };
}

/** The target's name, the version that runs and its input variables. */
export async function lookupTarget(
  repos: TargetRepositories,
  ctx: WorkspaceContext,
  target: TargetRef,
): Promise<TargetLookup> {
  const label = LABELS[target.type];
  if (!label) return { ok: false, field: 'type', message: `Unknown target type "${target.type}"` };
  const valid = /^[a-f0-9]{24}$/i.test(target.id);
  if (target.type === 'social_post' || target.type === 'agent_task') {
    // Automations have no versions or input variables: the saved settings are what runs.
    const automation = valid ? await repos.automations.get(ctx, target.id) : null;
    if (!automation) return { ok: false, field: 'id', message: `The ${label} was not found` };
    const engine = engineOf(automation);
    const isAgent = engine === 'agent_folder' || engine === 'agent_website';
    if ((target.type === 'agent_task') !== isAgent) {
      return {
        ok: false,
        field: 'id',
        message: `The ${label} "${automation.name}" does not run this kind of task`,
      };
    }
    return {
      ok: true,
      name: automation.name,
      version: 1,
      variables: [],
      archived: Boolean(automation.archivedAt),
      ...(target.type === 'agent_task' ? { runInput: agentRunInput(automation) } : {}),
    };
  }
  const repo =
    target.type === 'prompt'
      ? repos.prompts
      : target.type === 'browser_task'
        ? repos.browserTasks
        : repos.workflows;
  const doc = valid ? await repo.get(ctx, target.id) : null;
  if (!doc) return { ok: false, field: 'id', message: `The ${label} was not found` };
  const archived = Boolean(doc.archivedAt);
  if (target.versionPolicy === 'pinned' && target.version) {
    const pinned = await repo.getVersion(ctx, target.id, target.version);
    if (!pinned) {
      return {
        ok: false,
        field: 'version',
        message: `Version ${target.version} of "${doc.name}" does not exist`,
      };
    }
    return {
      ok: true,
      name: doc.name,
      version: pinned.version,
      variables: pinned.snapshot.variables as unknown as VariableDefinition[],
      archived,
    };
  }
  return {
    ok: true,
    name: doc.name,
    version: doc.latestVersion,
    variables: doc.variables as unknown as VariableDefinition[],
    archived,
  };
}

/** Display names of many targets at once (lists). */
export async function targetNames(
  repos: TargetRepositories,
  ctx: WorkspaceContext,
  targets: Array<{ type: string; id: string }>,
): Promise<Map<string, string>> {
  const ids = (type: string) => [...new Set(targets.filter((t) => t.type === type).map((t) => t.id))];
  const [prompts, tasks, workflows, automations] = await Promise.all([
    ids('prompt').length ? repos.prompts.getMany(ctx, ids('prompt')) : [],
    ids('browser_task').length ? repos.browserTasks.getMany(ctx, ids('browser_task')) : [],
    ids('workflow').length ? repos.workflows.getMany(ctx, ids('workflow')) : [],
    ids('social_post').length || ids('agent_task').length
      ? repos.automations.getMany(ctx, [...ids('social_post'), ...ids('agent_task')])
      : [],
  ]);
  return new Map([...prompts, ...tasks, ...workflows, ...automations].map((d) => [d._id.toString(), d.name]));
}
