// Save-time validation of a trigger (P6-02…P6-07, P6-10): target and version, schedule, event
// source, input mapping against the target's variables, output actions, and chain cycles.
import {
  type ChainEdge,
  type FiringKind,
  type InputMapping as CoreInputMapping,
  type ResolveHost,
  type VariableDefinition,
  UnsafeUrlError,
  assertSafeUrl,
  findChainCycle,
  parseTemplate,
  validateInputMapping,
  validateSchedule,
} from '@triggerx/core';
import { isObjectId, type Repositories, type TriggerDoc } from '@triggerx/db';
import type { TriggerInput, triggerInputSchema } from '@triggerx/shared';
import type { z } from 'zod';
import type { ApiConfig } from '../../config';
import { ValidationError } from '../../errors';
import type { AuthContext } from '../../http/auth-context';
import { scheduleFromDoc, scheduleToDoc } from './mapping';

export type ParsedTriggerInput = z.output<typeof triggerInputSchema>;

/** Headers the HTTP stack sets itself; letting users set them could break or smuggle requests. */
const RESERVED_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
  'expect',
]);
const BODY_TEMPLATE_ROOTS = new Set(['output', 'run', 'trigger']);

interface Issue {
  path: string;
  message: string;
}

export interface ValidatedTrigger {
  targetName: string;
  variables: VariableDefinition[];
}

/** Edges of the chain graph a trigger contributes (event source → it, it → chained triggers). */
export function chainEdgesOf(trigger: {
  id: string;
  event: { sourceTriggerId: string } | null;
  outputActions: Array<{ type: string; triggerId?: unknown }>;
}): ChainEdge[] {
  const edges: ChainEdge[] = [];
  if (trigger.event) edges.push({ from: trigger.event.sourceTriggerId, to: trigger.id });
  for (const action of trigger.outputActions) {
    if (action.type === 'chain' && typeof action.triggerId === 'string')
      edges.push({ from: trigger.id, to: action.triggerId });
  }
  return edges;
}

function docEdges(doc: TriggerDoc): ChainEdge[] {
  return chainEdgesOf({
    id: doc._id.toString(),
    event: doc.event ? { sourceTriggerId: doc.event.sourceTriggerId.toString() } : null,
    outputActions: doc.outputActions as Array<{ type: string; triggerId?: unknown }>,
  });
}

export function createTriggerValidator({
  repos,
  config,
  now,
  resolveHost,
}: {
  repos: Repositories;
  config: ApiConfig;
  now: () => Date;
  resolveHost?: ResolveHost;
}) {
  const ctx = (auth: AuthContext) => ({ workspaceId: auth.workspaceId });

  async function checkTarget(
    auth: AuthContext,
    input: ParsedTriggerInput,
    issues: Issue[],
  ): Promise<ValidatedTrigger | null> {
    const { target } = input;
    if (target.type !== 'prompt') {
      issues.push({
        path: 'body.target.type',
        message: 'Browser task and workflow targets become available in a later version',
      });
      return null;
    }
    const prompt = isObjectId(target.id) ? await repos.prompts.get(ctx(auth), target.id) : null;
    if (!prompt) {
      issues.push({ path: 'body.target.id', message: 'Prompt not found' });
      return null;
    }
    if (prompt.archivedAt) issues.push({ path: 'body.target.id', message: `"${prompt.name}" is archived` });
    if (target.versionPolicy === 'pinned' && target.version !== null) {
      const version = await repos.prompts.getVersion(ctx(auth), target.id, target.version);
      if (!version) {
        issues.push({ path: 'body.target.version', message: `Version ${target.version} does not exist` });
        return null;
      }
      return { targetName: prompt.name, variables: version.snapshot.variables };
    }
    return { targetName: prompt.name, variables: prompt.variables };
  }

  async function checkOutputActions(auth: AuthContext, input: ParsedTriggerInput, issues: Issue[]) {
    for (const [index, action] of input.outputActions.entries()) {
      const at = `body.outputActions.${index}`;
      if (action.type === 'webhook') {
        try {
          // Private destinations stay blocked until the delivery engine (Phase 8) adds an admin setting.
          await assertSafeUrl(action.url, { allowPrivate: false, resolve: resolveHost });
        } catch (error) {
          if (!(error instanceof UnsafeUrlError)) throw error;
          issues.push({ path: `${at}.url`, message: error.message });
        }
        for (const name of Object.keys(action.headers)) {
          if (RESERVED_HEADERS.has(name.toLowerCase()))
            issues.push({ path: `${at}.headers`, message: `The ${name} header cannot be set` });
        }
        if (action.bodyTemplate !== null) {
          const parsed = parseTemplate(action.bodyTemplate);
          for (const error of parsed.errors)
            issues.push({ path: `${at}.bodyTemplate`, message: error.message });
          for (const node of parsed.nodes) {
            if (node.kind === 'expr' && !BODY_TEMPLATE_ROOTS.has(String(node.path[0]))) {
              issues.push({
                path: `${at}.bodyTemplate`,
                message: `{{ ${node.source} }}: use output, run.* or trigger.*`,
              });
            }
          }
        }
      }
      if (action.type === 'chain') {
        const chained = isObjectId(action.triggerId)
          ? await repos.triggers.get(ctx(auth), action.triggerId)
          : null;
        if (!chained) issues.push({ path: `${at}.triggerId`, message: 'The chained trigger does not exist' });
      }
    }
  }

  async function checkChain(auth: AuthContext, input: ParsedTriggerInput, id: string, issues: Issue[]) {
    if (input.event) {
      const source = isObjectId(input.event.sourceTriggerId)
        ? await repos.triggers.get(ctx(auth), input.event.sourceTriggerId)
        : null;
      if (!source)
        issues.push({ path: 'body.event.sourceTriggerId', message: 'The source trigger does not exist' });
    }
    const all = await repos.triggers.all(ctx(auth));
    const names = new Map(all.map((t) => [t._id.toString(), t.name]));
    names.set(id, input.name);
    const existing = all.filter((t) => t._id.toString() !== id).flatMap(docEdges);
    const proposed = chainEdgesOf({ id, event: input.event, outputActions: input.outputActions });
    const cycle = findChainCycle(existing, proposed);
    if (cycle) {
      issues.push({
        path: input.event ? 'body.event.sourceTriggerId' : 'body.outputActions',
        message: `This would make triggers fire each other in a loop: ${cycle.map((t) => names.get(t) ?? t).join(' → ')}`,
      });
    }
  }

  return {
    /**
     * Validate everything that needs the database. Throws a ValidationError listing every problem,
     * so the wizard can show them all at once.
     */
    async validate(auth: AuthContext, input: ParsedTriggerInput, id: string): Promise<ValidatedTrigger> {
      const issues: Issue[] = [];
      const target = await checkTarget(auth, input, issues);
      if (input.schedule) {
        const schedule = scheduleFromDoc(scheduleToDoc(input.schedule));
        for (const issue of validateSchedule(schedule, {
          now: now(),
          minIntervalSeconds: config.triggers.minIntervalSeconds,
        })) {
          issues.push({ path: `body.schedule.${issue.field}`, message: issue.message });
        }
      }
      if (target) {
        for (const issue of validateInputMapping(
          input.inputMapping as CoreInputMapping,
          target.variables,
          input.type as FiringKind,
        )) {
          issues.push({ path: `body.inputMapping.${issue.variable}`, message: issue.message });
        }
      }
      await checkOutputActions(auth, input, issues);
      await checkChain(auth, input, id, issues);
      if (issues.length || !target)
        throw new ValidationError(issues, 'The trigger has problems that must be fixed before saving');
      return target;
    },
  };
}

export type TriggerValidator = ReturnType<typeof createTriggerValidator>;
export type { TriggerInput };
