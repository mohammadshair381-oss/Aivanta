// Database documents → API contracts for triggers and runs.
import { describeSchedule } from '@aivanta/core';
import {
  type ArtifactDoc,
  type DeliveryDoc,
  type RunAttemptDoc,
  type RunDoc,
  type RunLogDoc,
  type RunStepDoc,
  type RunSummaryDoc,
  type TriggerDoc,
  type TriggerScheduleDoc,
  scheduleFromDoc,
  schedulePolicyFromDoc,
} from '@aivanta/db';
import type {
  Artifact,
  InputMapping,
  OutputAction,
  RunDetail,
  RunStatus,
  RunSummary,
  ScheduleConfig,
  TriggerDetail,
  TriggerSummary,
  TriggerType,
} from '@aivanta/shared';

const iso = (date: Date | null | undefined) => (date ? date.toISOString() : null);

export { scheduleFromDoc };

export function scheduleToContract(doc: TriggerScheduleDoc): ScheduleConfig {
  const policy = schedulePolicyFromDoc(doc);
  if (doc.kind === 'once')
    return { kind: 'once', runAt: (doc.runAt as Date).toISOString(), timezone: doc.timezone, ...policy };
  const bounds = {
    timezone: doc.timezone,
    startAt: iso(doc.startAt),
    endAt: iso(doc.endAt),
    maxRuns: doc.maxRuns,
    ...policy,
  };
  if (doc.kind === 'weekly') {
    const slots = (doc.slots ?? []).map((slot) => ({
      weekdays: [...slot.weekdays],
      time: slot.time,
      enabled: slot.enabled,
    }));
    return { kind: 'weekly', slots, ...bounds };
  }
  return doc.kind === 'cron'
    ? { kind: 'cron', cron: doc.cron ?? '', ...bounds }
    : { kind: 'interval', intervalSeconds: doc.intervalSeconds ?? 0, ...bounds };
}

export function scheduleToDoc(config: ScheduleConfig): TriggerScheduleDoc {
  const empty = { cron: null, intervalSeconds: null, runAt: null, startAt: null, endAt: null, maxRuns: null };
  const policy = {
    misfirePolicy: config.misfirePolicy,
    catchUpLimit: config.catchUpLimit,
    jitterSeconds: config.jitterSeconds,
  };
  if (config.kind === 'once')
    return { ...empty, ...policy, kind: 'once', runAt: new Date(config.runAt), timezone: config.timezone };
  const bounds = {
    timezone: config.timezone,
    startAt: config.startAt ? new Date(config.startAt) : null,
    endAt: config.endAt ? new Date(config.endAt) : null,
    maxRuns: config.maxRuns,
    ...policy,
  };
  if (config.kind === 'weekly') return { ...empty, kind: 'weekly', slots: config.slots, ...bounds };
  return config.kind === 'cron'
    ? { ...empty, kind: 'cron', cron: config.cron.trim(), ...bounds }
    : { ...empty, kind: 'interval', intervalSeconds: config.intervalSeconds, ...bounds };
}

export interface Lookups {
  /** Target names by ID (prompts now; browser tasks and workflows later). */
  targetNames: ReadonlyMap<string, string>;
  /** Live trigger names and types by ID. */
  triggers: ReadonlyMap<string, { name: string; type: TriggerType }>;
}

export function toTriggerSummary(doc: TriggerDoc, lookups: Lookups): TriggerSummary {
  const targetId = doc.target.id.toString();
  return {
    id: doc._id.toString(),
    name: doc.name,
    description: doc.description,
    enabled: doc.enabled,
    type: doc.type,
    target: {
      type: doc.target.type,
      id: targetId,
      name: lookups.targetNames.get(targetId) ?? '(deleted)',
      versionPolicy: doc.target.versionPolicy,
      version: doc.target.version,
    },
    scheduleDescription: doc.schedule ? describeSchedule(scheduleFromDoc(doc.schedule)) : null,
    scheduleKind: doc.schedule ? scheduleFromDoc(doc.schedule).kind : null,
    nextFireAt: iso(doc.nextFireAt),
    lastFiredAt: iso(doc.lastFiredAt),
    lastRunStatus: (doc.lastRunStatus as RunStatus | null) ?? null,
    tags: doc.tags,
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export function toRunSummary(doc: RunSummaryDoc, lookups: Pick<Lookups, 'triggers'>): RunSummary {
  const triggerId = doc.triggerId?.toString() ?? null;
  return {
    id: doc._id.toString(),
    status: doc.status,
    trigger: triggerId
      ? {
          id: triggerId,
          name: lookups.triggers.get(triggerId)?.name ?? doc.triggerName ?? '(deleted)',
          type: lookups.triggers.get(triggerId)?.type ?? doc.source,
        }
      : null,
    source: doc.source,
    target: {
      type: doc.target.type,
      id: doc.target.id.toString(),
      name: doc.target.name,
      version: doc.target.version,
    },
    chainDepth: doc.chainDepth,
    attempt: doc.attempt,
    maxAttempts: doc.maxAttempts,
    createdAt: doc.createdAt.toISOString(),
    startedAt: iso(doc.startedAt),
    finishedAt: iso(doc.finishedAt),
    durationMs: doc.durationMs,
    inputTokens: doc.inputTokens,
    outputTokens: doc.outputTokens,
    costMicroUsd: doc.costMicroUsd,
    error: (doc.error as RunSummary['error']) ?? null,
    deadLettered: doc.deadLettered ?? false,
    cancelRequested: Boolean(doc.cancelRequestedAt) && doc.status === 'running',
    nextAttemptAt: iso(doc.nextAttemptAt ?? null),
  };
}

export interface RunExtras {
  attempts: RunAttemptDoc[];
  logs: RunLogDoc[];
  deliveries: DeliveryDoc[];
  /** Browser task runs (Phase 9). */
  steps?: RunStepDoc[];
  artifacts?: ArtifactDoc[];
  /** Workflow runs (Phase 10). */
  workflowSteps?: RunStepDoc[];
}

/** Everything the run page shows (P8-12): timeline, attempts, input, output, logs, deliveries. */
export function toRunDetail(doc: RunDoc, lookups: Pick<Lookups, 'triggers'>, extras: RunExtras): RunDetail {
  return {
    ...toRunSummary(doc, lookups),
    input: doc.input ?? {},
    renderedPrompt: doc.renderedPrompt ?? null,
    output: doc.output
      ? {
          format: doc.output.format,
          text: doc.output.text,
          ...(doc.output.json !== undefined ? { json: doc.output.json } : {}),
        }
      : null,
    provider: doc.provider?.name ?? null,
    model: doc.model ?? null,
    attempts: extras.attempts.map((a) => ({
      number: a.number,
      status: a.status,
      startedAt: a.startedAt.toISOString(),
      finishedAt: iso(a.finishedAt),
      durationMs: a.durationMs,
      workerId: a.workerId,
      error: (a.error as RunDetail['error']) ?? null,
      recovered: a.recovered,
    })),
    logs: extras.logs.map((l) => ({
      at: l.at.toISOString(),
      level: l.level,
      message: l.message,
      ...(l.data ? { data: l.data } : {}),
    })),
    timeline: (doc.history ?? []).map((h) => ({
      status: h.status,
      at: h.at.toISOString(),
      attempt: h.attempt,
      note: h.note,
    })),
    deliveries: extras.deliveries.map((d) => ({
      id: d._id.toString(),
      url: d.url,
      status: d.status,
      attempts: d.attempts.map((a) => ({
        at: a.at.toISOString(),
        httpStatus: a.httpStatus,
        error: a.error,
        durationMs: a.durationMs,
      })),
    })),
    parentRunId: doc.parentRunId?.toString() ?? null,
    payloadsPurged: Boolean(doc.payloadsPurgedAt),
    steps: (extras.steps ?? []).map((s) => ({
      index: s.index ?? 0,
      attempt: s.attempt,
      type: s.type,
      label: s.label,
      status: s.status as 'succeeded' | 'failed' | 'skipped',
      startedAt: (s.startedAt ?? doc.createdAt).toISOString(),
      durationMs: s.durationMs,
      detail: s.detail,
      error: s.error,
      selector: s.selector,
      screenshotId: s.screenshotId?.toString() ?? null,
    })),
    workflowSteps: (extras.workflowSteps ?? []).map((s) => ({
      key: s.key ?? '',
      nodeId: s.nodeId ?? '',
      type: s.type,
      label: s.label,
      status: s.status,
      exit: s.exit,
      attempt: s.attempt,
      startedAt: iso(s.startedAt),
      finishedAt: iso(s.finishedAt),
      durationMs: s.startedAt && s.finishedAt ? s.durationMs : null,
      resumeAt: iso(s.resumeAt),
      input: s.input ?? null,
      output: s.output ?? null,
      error: s.error,
    })),
    artifacts: (extras.artifacts ?? []).map(toArtifact),
  };
}

export function toArtifact(doc: ArtifactDoc): Artifact {
  return {
    id: doc._id.toString(),
    kind: doc.kind,
    name: doc.name,
    contentType: doc.contentType,
    sizeBytes: doc.sizeBytes,
    stepIndex: doc.stepIndex,
    createdAt: doc.createdAt.toISOString(),
  };
}

export function toTriggerDetail(
  doc: TriggerDoc,
  lookups: Lookups,
  extras: { recentRuns: RunDoc[]; webhookUrl: string | null },
): TriggerDetail {
  const sourceId = doc.event?.sourceTriggerId.toString();
  return {
    ...toTriggerSummary(doc, lookups),
    schedule: doc.schedule ? scheduleToContract(doc.schedule) : null,
    scheduleState: doc.schedule
      ? {
          misfireCount: doc.misfireCount ?? 0,
          lastMisfireAt: iso(doc.lastMisfireAt),
          completedAt: doc.nextFireAt ? null : iso(doc.scheduleCompletedAt),
          firedCount: doc.firedCount,
          lastError: doc.lastScheduleError
            ? {
                message: doc.lastScheduleError.message,
                at: doc.lastScheduleError.at.toISOString(),
                slot: doc.lastScheduleError.slot.toISOString(),
              }
            : null,
        }
      : null,
    event: doc.event
      ? {
          sourceTriggerId: sourceId as string,
          on: doc.event.on,
          sourceTriggerName: lookups.triggers.get(sourceId as string)?.name ?? null,
        }
      : null,
    webhook:
      doc.webhook && extras.webhookUrl
        ? { url: extras.webhookUrl, requireSignature: doc.webhook.requireSignature }
        : null,
    inputMapping: doc.inputMapping as InputMapping,
    retry: doc.retry,
    timeoutSeconds: doc.timeoutSeconds,
    concurrencyPolicy: doc.concurrencyPolicy,
    outputActions: doc.outputActions as OutputAction[],
    recentRuns: extras.recentRuns.map((run) => toRunSummary(run, lookups)),
    createdAt: doc.createdAt.toISOString(),
  };
}
