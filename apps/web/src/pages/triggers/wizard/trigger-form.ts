// The trigger wizard's form model: text-friendly fields (numbers, dates in the schedule's timezone,
// header lines) converted to and from the API's trigger input.
import { validateInputMapping } from '@triggerx/core/input-mapping';
import { checkCron, isValidTimezone, utcToWallTime, wallTimeToUtc } from '@triggerx/core/schedule';
import { coerceValue } from '@triggerx/core/template';
import {
  DEFAULT_RETRY_POLICY,
  DEFAULT_TIMEOUT_SECONDS,
  type InputMapping,
  type OutputAction,
  type PromptVariable,
  type ScheduleConfig,
  type TriggerDetail,
  type TriggerInput,
  concurrencyPolicySchema,
  eventConditionSchema,
  misfirePolicySchema,
  scheduleKindSchema,
  triggerTypeSchema,
} from '@triggerx/shared';
import { z } from 'zod';

export const INTERVAL_UNITS = { seconds: 1, minutes: 60, hours: 3_600, days: 86_400 } as const;
export type IntervalUnit = keyof typeof INTERVAL_UNITS;

const isInt = (text: string, min: number, max: number) => {
  const n = Number(text.trim());
  return text.trim() !== '' && Number.isInteger(n) && n >= min && n <= max;
};
const intText = (label: string, min: number, max: number) =>
  z
    .string()
    .refine(
      (v) => isInt(v, min, max),
      `${label}: a whole number from ${min.toLocaleString('en')} to ${max.toLocaleString('en')}`,
    );

const inputRowSchema = z.object({
  name: z.string(),
  /** `default` leaves the variable unmapped: its default (or the "Run now" input) applies. */
  source: z.enum(['default', 'static', 'template']),
  text: z.string().max(5_000),
});
export type InputRow = z.infer<typeof inputRowSchema>;

export const triggerFormSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(100, 'At most 100 characters'),
    description: z.string().max(500, 'At most 500 characters'),
    tagsText: z.string().max(1_000),
    enabled: z.boolean(),
    type: triggerTypeSchema,
    scheduleKind: scheduleKindSchema,
    cron: z.string(),
    intervalValue: z.string(),
    intervalUnit: z.enum(['seconds', 'minutes', 'hours', 'days']),
    runAt: z.string(),
    timezone: z.string(),
    startAt: z.string(),
    endAt: z.string(),
    maxRuns: z.string(),
    misfirePolicy: misfirePolicySchema,
    catchUpLimit: z.string(),
    jitterSeconds: z.string(),
    eventSourceId: z.string(),
    eventOn: eventConditionSchema,
    requireSignature: z.boolean(),
    /** What the trigger runs (Phase 9 adds browser tasks). */
    targetType: z.enum(['prompt', 'browser_task']),
    /** The prompt or browser task ID (named for the original, prompt-only form). */
    promptId: z.string().min(1, 'Choose what this trigger runs'),
    versionPolicy: z.enum(['latest', 'pinned']),
    pinnedVersion: z.string(),
    inputs: z.array(inputRowSchema),
    maxAttempts: intText('Attempts', 1, 10),
    backoff: z.enum(['fixed', 'exponential']),
    initialDelaySeconds: intText('First retry delay', 1, 3_600),
    maxDelaySeconds: intText('Longest retry delay', 1, 86_400),
    timeoutSeconds: intText('Timeout', 10, 3_600),
    concurrencyPolicy: concurrencyPolicySchema,
    outputWebhook: z.boolean(),
    outputUrl: z.string().trim(),
    outputHeadersText: z.string().max(20_000),
    outputBodyTemplate: z.string().max(20_000),
    /** `none`, or the trigger to fire after a run. */
    chainTriggerId: z.string(),
  })
  .superRefine((v, ctx) => {
    const fail = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (v.type === 'schedule') {
      if (!isValidTimezone(v.timezone.trim()))
        fail('timezone', 'Choose a valid timezone, e.g. Europe/Berlin');
      if (v.scheduleKind === 'cron') {
        const problem = checkCron(v.cron);
        if (problem) fail('cron', problem);
      }
      if (v.scheduleKind === 'interval' && !isInt(v.intervalValue, 1, 1_000_000))
        fail('intervalValue', 'Enter a whole number greater than 0');
      if (v.scheduleKind === 'once' && !wallTimeToUtc(v.runAt, v.timezone.trim()))
        fail('runAt', 'Choose the date and time to run');
      if (v.scheduleKind !== 'once') {
        if (v.startAt && !wallTimeToUtc(v.startAt, v.timezone.trim())) fail('startAt', 'Enter a valid date');
        if (v.endAt && !wallTimeToUtc(v.endAt, v.timezone.trim())) fail('endAt', 'Enter a valid date');
        if (v.startAt && v.endAt && v.endAt <= v.startAt) fail('endAt', 'The end must be after the start');
        if (v.maxRuns.trim() && !isInt(v.maxRuns, 1, 1_000_000))
          fail('maxRuns', 'A whole number from 1, or leave empty for no limit');
      }
      if (v.misfirePolicy === 'catch_up' && !isInt(v.catchUpLimit, 1, 100))
        fail('catchUpLimit', 'A whole number from 1 to 100');
      if (v.jitterSeconds.trim() && !isInt(v.jitterSeconds, 0, 3_600))
        fail('jitterSeconds', 'Seconds from 0 to 3,600, or leave empty');
    }
    if (v.type === 'event' && !v.eventSourceId) fail('eventSourceId', 'Choose the trigger to follow');
    if (v.versionPolicy === 'pinned' && !v.pinnedVersion) fail('pinnedVersion', 'Choose a version to pin');
    if (isInt(v.initialDelaySeconds, 1, 3_600) && isInt(v.maxDelaySeconds, 1, 86_400)) {
      if (Number(v.maxDelaySeconds) < Number(v.initialDelaySeconds))
        fail('maxDelaySeconds', 'At least the first retry delay');
    }
    if (v.outputWebhook) {
      if (!z.url({ protocol: /^https?$/ }).safeParse(v.outputUrl).success)
        fail('outputUrl', 'Enter a URL starting with https:// or http://');
      const headers = parseHeaders(v.outputHeadersText);
      if (typeof headers === 'string') fail('outputHeadersText', headers);
    }
  });

export type TriggerFormValues = z.infer<typeof triggerFormSchema>;

/** Fields validated before leaving each wizard step. */
export const STEP_FIELDS: Record<
  'when' | 'target' | 'inputs' | 'policies' | 'review',
  (keyof TriggerFormValues)[]
> = {
  when: [
    'type',
    'scheduleKind',
    'cron',
    'intervalValue',
    'runAt',
    'timezone',
    'startAt',
    'endAt',
    'maxRuns',
    'catchUpLimit',
    'jitterSeconds',
    'eventSourceId',
  ],
  target: ['targetType', 'promptId', 'versionPolicy', 'pinnedVersion'],
  inputs: ['inputs'],
  policies: [
    'maxAttempts',
    'initialDelaySeconds',
    'maxDelaySeconds',
    'timeoutSeconds',
    'outputUrl',
    'outputHeadersText',
  ],
  review: ['name', 'description', 'tagsText'],
};

export const browserTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

export function emptyTriggerForm(timezone = browserTimezone()): TriggerFormValues {
  return {
    name: '',
    description: '',
    tagsText: '',
    enabled: true,
    type: 'schedule',
    scheduleKind: 'cron',
    cron: '0 9 * * 1-5',
    intervalValue: '15',
    intervalUnit: 'minutes',
    runAt: '',
    timezone,
    startAt: '',
    endAt: '',
    maxRuns: '',
    misfirePolicy: 'fire_once',
    catchUpLimit: '10',
    jitterSeconds: '',
    eventSourceId: '',
    eventOn: 'success',
    requireSignature: false,
    targetType: 'prompt',
    promptId: '',
    versionPolicy: 'latest',
    pinnedVersion: '',
    inputs: [],
    maxAttempts: String(DEFAULT_RETRY_POLICY.maxAttempts),
    backoff: DEFAULT_RETRY_POLICY.backoff,
    initialDelaySeconds: String(DEFAULT_RETRY_POLICY.initialDelaySeconds),
    maxDelaySeconds: String(DEFAULT_RETRY_POLICY.maxDelaySeconds),
    timeoutSeconds: String(DEFAULT_TIMEOUT_SECONDS),
    concurrencyPolicy: 'allow',
    outputWebhook: false,
    outputUrl: '',
    outputHeadersText: '',
    outputBodyTemplate: '',
    chainTriggerId: 'none',
  };
}

export const parseTags = (text: string) => [
  ...new Set(
    text
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean),
  ),
];

/** "Name: value" per line → headers, or a message describing the first bad line. */
export function parseHeaders(text: string): Record<string, string> | string {
  const headers: Record<string, string> = {};
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (!line) continue;
    const colon = line.indexOf(':');
    const name = colon > 0 ? line.slice(0, colon).trim() : '';
    if (!/^[A-Za-z0-9-]{1,64}$/.test(name)) return `Line ${index + 1}: write each header as "Name: value"`;
    headers[name] = line.slice(colon + 1).trim();
  }
  return Object.keys(headers).length > 20 ? 'At most 20 headers' : headers;
}

function largestUnit(seconds: number): { value: string; unit: IntervalUnit } {
  for (const unit of ['days', 'hours', 'minutes'] as const) {
    if (seconds % INTERVAL_UNITS[unit] === 0) return { value: String(seconds / INTERVAL_UNITS[unit]), unit };
  }
  return { value: String(seconds), unit: 'seconds' };
}

/** The schedule the form describes, or null while it is incomplete (no preview is requested then). */
export function scheduleFromForm(v: TriggerFormValues): ScheduleConfig | null {
  const timezone = v.timezone.trim();
  if (!isValidTimezone(timezone)) return null;
  const policy = {
    misfirePolicy: v.misfirePolicy,
    catchUpLimit: isInt(v.catchUpLimit, 1, 100) ? Number(v.catchUpLimit) : 10,
    jitterSeconds: isInt(v.jitterSeconds, 0, 3_600) ? Number(v.jitterSeconds) : 0,
  };
  if (v.scheduleKind === 'once') {
    const runAt = wallTimeToUtc(v.runAt, timezone);
    return runAt ? { kind: 'once', runAt, timezone, ...policy } : null;
  }
  const bounds = {
    ...policy,
    timezone,
    startAt: v.startAt ? wallTimeToUtc(v.startAt, timezone) : null,
    endAt: v.endAt ? wallTimeToUtc(v.endAt, timezone) : null,
    maxRuns: isInt(v.maxRuns, 1, 1_000_000) ? Number(v.maxRuns) : null,
  };
  if (v.scheduleKind === 'cron')
    return v.cron.trim() ? { kind: 'cron', cron: v.cron.trim(), ...bounds } : null;
  if (!isInt(v.intervalValue, 1, 1_000_000)) return null;
  const intervalSeconds = Number(v.intervalValue) * INTERVAL_UNITS[v.intervalUnit];
  return intervalSeconds <= 31_536_000 ? { kind: 'interval', intervalSeconds, ...bounds } : null;
}

/** One row per target variable, keeping what the user already entered for variables that remain. */
export function inputRowsFor(variables: readonly PromptVariable[], current: readonly InputRow[]): InputRow[] {
  return variables.map(
    (variable) =>
      current.find((row) => row.name === variable.name) ?? {
        name: variable.name,
        source: 'default',
        text: '',
      },
  );
}

export interface RowIssue {
  index: number;
  message: string;
}

/** Convert rows to the API mapping, checking static values and templates against the variables. */
export function mappingFromRows(
  rows: readonly InputRow[],
  variables: readonly PromptVariable[],
  type: TriggerFormValues['type'],
): { mapping: InputMapping; issues: RowIssue[] } {
  const mapping: InputMapping = {};
  const issues: RowIssue[] = [];
  const byName = new Map(variables.map((v) => [v.name, v]));
  rows.forEach((row, index) => {
    const variable = byName.get(row.name);
    if (!variable || row.source === 'default') return;
    if (row.source === 'template') {
      mapping[row.name] = { source: 'template', template: row.text };
      return;
    }
    let raw: unknown = row.text;
    if (variable.type === 'json') {
      try {
        raw = JSON.parse(row.text) as unknown;
      } catch {
        issues.push({ index, message: 'Enter valid JSON' });
        return;
      }
    }
    const coerced = coerceValue(variable, raw);
    if (coerced.ok) mapping[row.name] = { source: 'static', value: coerced.value };
    else issues.push({ index, message: `${variable.name} ${coerced.message}` });
  });
  const indexOf = new Map(rows.map((row, i) => [row.name, i]));
  for (const issue of validateInputMapping(mapping, variables, type)) {
    issues.push({ index: indexOf.get(issue.variable) ?? 0, message: issue.message });
  }
  return { mapping, issues };
}

function outputActionsFromForm(v: TriggerFormValues): OutputAction[] {
  const actions: OutputAction[] = [{ type: 'store' }];
  const headers = parseHeaders(v.outputHeadersText);
  if (v.outputWebhook) {
    actions.push({
      type: 'webhook',
      url: v.outputUrl,
      headers: typeof headers === 'string' ? {} : headers,
      bodyTemplate: v.outputBodyTemplate.trim() ? v.outputBodyTemplate : null,
    });
  }
  if (v.chainTriggerId !== 'none') actions.push({ type: 'chain', triggerId: v.chainTriggerId });
  return actions;
}

export function inputFromForm(v: TriggerFormValues, mapping: InputMapping): TriggerInput {
  return {
    name: v.name.trim(),
    description: v.description.trim(),
    tags: parseTags(v.tagsText),
    enabled: v.enabled,
    type: v.type,
    schedule: v.type === 'schedule' ? scheduleFromForm(v) : null,
    event: v.type === 'event' ? { sourceTriggerId: v.eventSourceId, on: v.eventOn } : null,
    webhook: v.type === 'webhook' ? { requireSignature: v.requireSignature } : null,
    target: {
      type: v.targetType,
      id: v.promptId,
      versionPolicy: v.versionPolicy,
      version: v.versionPolicy === 'pinned' ? Number(v.pinnedVersion) : null,
    },
    inputMapping: mapping,
    retry: {
      maxAttempts: Number(v.maxAttempts),
      backoff: v.backoff,
      initialDelaySeconds: Number(v.initialDelaySeconds),
      maxDelaySeconds: Number(v.maxDelaySeconds),
    },
    timeoutSeconds: Number(v.timeoutSeconds),
    concurrencyPolicy: v.concurrencyPolicy,
    outputActions: outputActionsFromForm(v),
  };
}

const textOf = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));

export function formFromDetail(t: TriggerDetail): TriggerFormValues {
  const base = emptyTriggerForm(t.schedule?.timezone);
  const s = t.schedule;
  const webhook = t.outputActions.find((a) => a.type === 'webhook');
  const chain = t.outputActions.find((a) => a.type === 'chain');
  return {
    ...base,
    name: t.name,
    description: t.description,
    tagsText: t.tags.join(', '),
    enabled: t.enabled,
    type: t.type,
    ...(s
      ? {
          scheduleKind: s.kind,
          cron: s.kind === 'cron' ? s.cron : base.cron,
          ...(s.kind === 'interval'
            ? (({ value, unit }) => ({ intervalValue: value, intervalUnit: unit }))(
                largestUnit(s.intervalSeconds),
              )
            : {}),
          runAt: s.kind === 'once' ? utcToWallTime(s.runAt, s.timezone) : '',
          startAt: s.kind !== 'once' && s.startAt ? utcToWallTime(s.startAt, s.timezone) : '',
          endAt: s.kind !== 'once' && s.endAt ? utcToWallTime(s.endAt, s.timezone) : '',
          maxRuns: s.kind !== 'once' && s.maxRuns ? String(s.maxRuns) : '',
          misfirePolicy: s.misfirePolicy,
          catchUpLimit: String(s.catchUpLimit),
          jitterSeconds: s.jitterSeconds ? String(s.jitterSeconds) : '',
        }
      : {}),
    eventSourceId: t.event?.sourceTriggerId ?? '',
    eventOn: t.event?.on ?? 'success',
    requireSignature: t.webhook?.requireSignature ?? false,
    targetType: t.target.type === 'browser_task' ? 'browser_task' : 'prompt',
    promptId: t.target.id,
    versionPolicy: t.target.versionPolicy,
    pinnedVersion: t.target.version ? String(t.target.version) : '',
    inputs: Object.entries(t.inputMapping).map(([name, entry]) =>
      entry.source === 'template'
        ? { name, source: 'template' as const, text: entry.template }
        : { name, source: 'static' as const, text: textOf(entry.value) },
    ),
    maxAttempts: String(t.retry.maxAttempts),
    backoff: t.retry.backoff,
    initialDelaySeconds: String(t.retry.initialDelaySeconds),
    maxDelaySeconds: String(t.retry.maxDelaySeconds),
    timeoutSeconds: String(t.timeoutSeconds),
    concurrencyPolicy: t.concurrencyPolicy,
    outputWebhook: Boolean(webhook),
    outputUrl: webhook?.url ?? '',
    outputHeadersText: webhook
      ? Object.entries(webhook.headers)
          .map(([k, val]) => `${k}: ${val}`)
          .join('\n')
      : '',
    outputBodyTemplate: webhook?.bodyTemplate ?? '',
    chainTriggerId: chain?.triggerId ?? 'none',
  };
}
