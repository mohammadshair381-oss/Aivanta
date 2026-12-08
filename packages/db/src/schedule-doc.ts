// Stored schedule ↔ the schedule math in @aivanta/core, shared by the API and the worker.
import { DEFAULT_SCHEDULE_POLICY, type Schedule, type SchedulePolicy } from '@aivanta/core';
import type { TriggerScheduleDoc } from './models';

export function scheduleFromDoc(doc: TriggerScheduleDoc): Schedule {
  if (doc.kind === 'once') return { kind: 'once', runAt: doc.runAt as Date, timezone: doc.timezone };
  const bounds = { timezone: doc.timezone, startAt: doc.startAt, endAt: doc.endAt, maxRuns: doc.maxRuns };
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

/** Policies, with defaults for schedules saved before Phase 7. */
export const schedulePolicyFromDoc = (doc: TriggerScheduleDoc): SchedulePolicy => ({
  misfirePolicy: doc.misfirePolicy ?? DEFAULT_SCHEDULE_POLICY.misfirePolicy,
  catchUpLimit: doc.catchUpLimit ?? DEFAULT_SCHEDULE_POLICY.catchUpLimit,
  jitterSeconds: doc.jitterSeconds ?? DEFAULT_SCHEDULE_POLICY.jitterSeconds,
});
