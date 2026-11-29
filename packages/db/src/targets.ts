// What a trigger runs (Phase 9: prompts and browser tasks): one lookup shared by trigger
// validation (API) and run creation (API and worker), so both apply the same rules.
import type { VariableDefinition } from '@triggerx/core';
import type { BrowserTaskRepository } from './repositories/browser';
import type { WorkspaceContext } from './repositories/ids';
import type { PromptRepository } from './repositories/prompts';

export interface TargetRepositories {
  prompts: PromptRepository;
  browserTasks: BrowserTaskRepository;
}

export interface TargetRef {
  type: string;
  id: string;
  versionPolicy: 'latest' | 'pinned';
  version: number | null;
}

export type TargetLookup =
  | { ok: true; name: string; version: number; variables: VariableDefinition[]; archived: boolean }
  | { ok: false; field: 'type' | 'id' | 'version'; message: string };

const LABELS: Record<string, string> = { prompt: 'prompt', browser_task: 'browser task' };

/** The target's name, the version that runs and its input variables. */
export async function lookupTarget(
  repos: TargetRepositories,
  ctx: WorkspaceContext,
  target: TargetRef,
): Promise<TargetLookup> {
  const label = LABELS[target.type];
  if (!label) {
    return { ok: false, field: 'type', message: 'Workflow targets become available in a later version' };
  }
  const valid = /^[a-f0-9]{24}$/i.test(target.id);
  const doc = !valid
    ? null
    : target.type === 'prompt'
      ? await repos.prompts.get(ctx, target.id)
      : await repos.browserTasks.get(ctx, target.id);
  if (!doc) return { ok: false, field: 'id', message: `The ${label} was not found` };
  const archived = Boolean(doc.archivedAt);
  if (target.versionPolicy === 'pinned' && target.version) {
    const pinned =
      target.type === 'prompt'
        ? await repos.prompts.getVersion(ctx, target.id, target.version)
        : await repos.browserTasks.getVersion(ctx, target.id, target.version);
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
  const [prompts, tasks] = await Promise.all([
    ids('prompt').length ? repos.prompts.getMany(ctx, ids('prompt')) : [],
    ids('browser_task').length ? repos.browserTasks.getMany(ctx, ids('browser_task')) : [],
  ]);
  return new Map([...prompts, ...tasks].map((d) => [d._id.toString(), d.name]));
}
