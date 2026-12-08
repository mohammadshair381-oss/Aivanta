// The fixed rules a task plan must pass (design §5.3). The AI proposes; these decide. Pure: no I/O.
//  - the engine must be the one the target allows;
//  - timing counts only when its phrase is quoted from the instruction, and the structured timing
//    must agree with that phrase and be a valid schedule (an invented schedule is dropped: the task
//    then runs once, now);
//  - verification paths stay inside the target folder, verification pages inside the target site;
//  - retries, time limits and concurrency come from Aivanta (taskRunPolicy), never from the AI.
import { DateTime } from 'luxon';
import { type Schedule, nextFireTimes, validateSchedule } from '../triggers/schedule';

export type TaskTargetKindName = 'folder' | 'website' | 'facebook_page' | 'webhook' | 'email' | 'show_me';
export type TaskEngineName = 'agent_folder' | 'agent_website' | 'answer' | 'social_post';

/** The plan as the AI returns it (mirrors `taskPlanSchema` in @aivanta/shared). */
export interface TaskPlanLike {
  summary: string;
  engine: TaskEngineName;
  steps: string[];
  constraints: string[];
  timing_kind: 'none' | 'once' | 'weekly' | 'interval' | 'cron';
  timing_phrase: string;
  timing_weekdays: number[];
  timing_time: string;
  timing_interval_seconds: number;
  timing_cron: string;
  timing_run_at: string;
  verification: Array<{ type: string; path: string; text: string; url: string }>;
  clarification: string;
}

export const ENGINES_FOR_TARGET: Record<TaskTargetKindName, readonly TaskEngineName[]> = {
  folder: ['agent_folder'],
  website: ['agent_website'],
  facebook_page: ['social_post'],
  webhook: ['answer'],
  email: ['answer'],
  show_me: ['answer'],
};

const VERIFICATION_FOR_ENGINE: Record<TaskEngineName, readonly string[]> = {
  agent_folder: ['file_changed', 'file_exists', 'file_contains', 'agent_report'],
  agent_website: ['page_contains', 'agent_report'],
  answer: [],
  social_post: [],
};

/** The JSON Schema the AI must answer with: flat, no unions, every field required. */
export const TASK_PLAN_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'One plain sentence: what will happen, where, and when.' },
    engine: { type: 'string', enum: ['agent_folder', 'agent_website', 'answer', 'social_post'] },
    steps: { type: 'array', items: { type: 'string' }, description: 'Up to 10 short steps.' },
    constraints: { type: 'array', items: { type: 'string' }, description: 'Limits the task must respect.' },
    timing_kind: { type: 'string', enum: ['none', 'once', 'weekly', 'interval', 'cron'] },
    timing_phrase: {
      type: 'string',
      description:
        'The exact words of the instruction that state when to run, copied verbatim; empty if it states none.',
    },
    timing_weekdays: {
      type: 'array',
      items: { type: 'integer' },
      description: 'weekly: ISO weekdays 1=Mon..7=Sun.',
    },
    timing_time: {
      type: 'string',
      description: 'weekly or once: HH:mm, 24-hour, in the user timezone; else empty.',
    },
    timing_interval_seconds: { type: 'integer', description: 'interval: seconds between runs; else 0.' },
    timing_cron: { type: 'string', description: 'cron: a 5-field expression; else empty.' },
    timing_run_at: {
      type: 'string',
      description: 'once: local date and time YYYY-MM-DDTHH:mm in the user timezone; else empty.',
    },
    verification: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: {
            type: 'string',
            enum: ['file_changed', 'file_exists', 'file_contains', 'page_contains', 'agent_report'],
          },
          path: { type: 'string', description: 'A file relative to the target folder; else empty.' },
          text: { type: 'string', description: 'Text the file or page must contain; else empty.' },
          url: { type: 'string', description: 'page_contains: the page address; else empty.' },
        },
        required: ['type', 'path', 'text', 'url'],
      },
    },
    clarification: {
      type: 'string',
      description: 'One short question if the task cannot be done safely as stated; else empty.',
    },
  },
  required: [
    'summary',
    'engine',
    'steps',
    'constraints',
    'timing_kind',
    'timing_phrase',
    'timing_weekdays',
    'timing_time',
    'timing_interval_seconds',
    'timing_cron',
    'timing_run_at',
    'verification',
    'clarification',
  ],
};

export interface TaskPlanCheck {
  /** Rule violations the AI may fix in one repair attempt; empty when the plan passes. */
  issues: string[];
  /** The checked schedule, or null when the task runs once, now. */
  schedule: Schedule | null;
  /** Why the AI's timing was not used, for the confirmation screen. */
  timingNote: string | null;
}

const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();
const WEEKDAY_WORDS: Array<[number, RegExp]> = [
  [1, /\bmon(day)?s?\b/],
  [2, /\btue(s|sday)?s?\b/],
  [3, /\bwed(nesday)?s?\b/],
  [4, /\bthu(r|rs|rsday)?s?\b/],
  [5, /\bfri(day)?s?\b/],
  [6, /\bsat(urday)?s?\b/],
  [7, /\bsun(day)?s?\b/],
];

/** The weekdays a phrase names ("every weekday", "daily", "on Mondays and Fridays"); null if none. */
function weekdaysIn(phrase: string): number[] | null {
  if (/\b(daily|every ?day|each day)\b/.test(phrase)) return [1, 2, 3, 4, 5, 6, 7];
  if (/\bweekdays?\b/.test(phrase)) return [1, 2, 3, 4, 5];
  if (/\bweekends?\b/.test(phrase)) return [6, 7];
  const named = WEEKDAY_WORDS.filter(([, re]) => re.test(phrase)).map(([d]) => d);
  return named.length ? named : null;
}

/** The first clock time in a phrase as HH:mm ("9am", "9:30 pm", "14:50", "noon"); null if none. */
function timeIn(phrase: string): string | null {
  if (/\bnoon\b/.test(phrase)) return '12:00';
  if (/\bmidnight\b/.test(phrase)) return '00:00';
  const m = /\b(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?(?![\d])/.exec(phrase);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2] ?? '0');
  const meridiem = m[3]?.replace(/\./g, '');
  if (!m[2] && !meridiem) return null; // a bare number ("every 5") is not a clock time
  if (meridiem === 'pm' && hour < 12) hour += 12;
  if (meridiem === 'am' && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

/** Both addresses parse and share an origin. */
function sameOrigin(url: string, target: string | null | undefined): boolean {
  if (!target) return false;
  try {
    return new URL(url).origin === new URL(target).origin;
  } catch {
    return false;
  }
}

const sameSet = (a: number[], b: number[]) => [...new Set(a)].sort().join() === [...new Set(b)].sort().join();
const safeRelativePath = (p: string) =>
  p.length > 0 && !/^[a-zA-Z]:/.test(p) && !/^[\\/]/.test(p) && !p.split(/[\\/]/).includes('..');

export function validateTaskPlan(
  plan: TaskPlanLike,
  context: {
    targetKind: TaskTargetKindName;
    /** website targets: the address whose origin bounds page checks. */
    targetUrl?: string | null;
    instruction: string;
    timezone: string;
    now: Date;
  },
): TaskPlanCheck {
  const issues: string[] = [];
  const allowed = ENGINES_FOR_TARGET[context.targetKind];
  if (!allowed.includes(plan.engine)) {
    issues.push(
      `engine must be ${allowed.join(' or ')} for a ${context.targetKind} target, not ${plan.engine}`,
    );
  }

  // Verification stays inside the target.
  const kinds = VERIFICATION_FOR_ENGINE[plan.engine] ?? [];
  for (const v of plan.verification) {
    if (!kinds.includes(v.type)) {
      issues.push(`verification "${v.type}" is not available for ${plan.engine}`);
      continue;
    }
    if (v.type.startsWith('file_') && !safeRelativePath(v.path)) {
      issues.push(`verification path "${v.path}" must be relative to the target folder`);
    }
    if (v.type === 'page_contains') {
      // An empty page means "the final page the agent shows"; a named page must be on the site.
      if (v.url && !sameOrigin(v.url, context.targetUrl)) {
        issues.push(`verification page "${v.url}" must be on the target website`);
      }
    }
  }

  // Timing: only words the user wrote count.
  if (plan.timing_kind === 'none') return { issues, schedule: null, timingNote: null };
  const phrase = normalize(plan.timing_phrase);
  if (!phrase || !normalize(context.instruction).includes(phrase)) {
    return {
      issues,
      schedule: null,
      timingNote: 'No timing was found in the instruction, so the task runs once, now.',
    };
  }
  const base = { timezone: context.timezone, startAt: null, endAt: null, maxRuns: null };
  let schedule: Schedule | null = null;
  switch (plan.timing_kind) {
    case 'weekly': {
      schedule = {
        kind: 'weekly',
        ...base,
        slots: [
          { weekdays: [...new Set(plan.timing_weekdays)].sort(), time: plan.timing_time, enabled: true },
        ],
      };
      const days = weekdaysIn(phrase);
      if (days && !sameSet(days, plan.timing_weekdays))
        issues.push(`timing weekdays do not match "${plan.timing_phrase}"`);
      if (!days && plan.timing_weekdays.length !== 7)
        issues.push(`"${plan.timing_phrase}" names no weekdays`);
      const time = timeIn(phrase);
      if (time && time !== plan.timing_time)
        issues.push(`timing time ${plan.timing_time} does not match "${plan.timing_phrase}"`);
      if (!time) issues.push(`"${plan.timing_phrase}" names no time of day`);
      break;
    }
    case 'interval': {
      schedule = { kind: 'interval', ...base, intervalSeconds: plan.timing_interval_seconds };
      if (
        plan.timing_interval_seconds < 86_400 &&
        !/\b(sec(ond)?s?|min(ute)?s?|h(ou)?rs?|hourly)\b/.test(phrase)
      ) {
        issues.push(`"${plan.timing_phrase}" does not ask for runs more often than daily`);
      }
      break;
    }
    case 'cron': {
      schedule = { kind: 'cron', ...base, cron: plan.timing_cron };
      break;
    }
    case 'once': {
      const at = DateTime.fromISO(plan.timing_run_at, { zone: context.timezone });
      if (!at.isValid) {
        issues.push(`timing_run_at "${plan.timing_run_at}" is not a date and time`);
        break;
      }
      schedule = { kind: 'once', runAt: at.toJSDate(), timezone: context.timezone };
      if (!/\d|\b(today|tonight|tomorrow|noon|midnight|next)\b/.test(phrase)) {
        issues.push(`"${plan.timing_phrase}" names no date or time`);
      }
      break;
    }
  }
  if (schedule) {
    for (const issue of validateSchedule(schedule, { now: context.now }))
      issues.push(`schedule ${issue.field}: ${issue.message}`);
    if (!issues.length && schedule.kind === 'cron') {
      const [a, b] = nextFireTimes(schedule, { from: context.now, count: 2 });
      if (a && b && b.getTime() - a.getTime() < 3_600_000 && !/\b(sec(ond)?s?|min(ute)?s?)\b/.test(phrase)) {
        issues.push(`"${plan.timing_phrase}" does not ask for runs more often than hourly`);
      }
    }
  }
  return { issues, schedule: issues.length ? null : schedule, timingNote: null };
}

/** Run policy by engine (design §5.3): set by Aivanta, never by the AI. */
export function taskRunPolicy(engine: TaskEngineName): {
  maxAttempts: number;
  timeoutSeconds: number;
  concurrencyPolicy: 'allow' | 'skip_if_running' | 'queue';
} {
  switch (engine) {
    case 'agent_folder':
    case 'agent_website':
      return { maxAttempts: 1, timeoutSeconds: 600, concurrencyPolicy: 'skip_if_running' };
    case 'answer':
      return { maxAttempts: 3, timeoutSeconds: 120, concurrencyPolicy: 'allow' };
    case 'social_post':
      return { maxAttempts: 1, timeoutSeconds: 300, concurrencyPolicy: 'queue' };
  }
}
