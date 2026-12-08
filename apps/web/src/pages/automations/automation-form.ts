// The automation form: its values, validation, and conversion to and from the API contract.
import type { AutomationDetail, AutomationInput, ScheduleConfig } from '@aivanta/shared';
import { z } from 'zod';
import { TIMEZONES, localTimezone } from '@/lib/timezones';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const isHttps = (value: string) => /^https:\/\/\S+$/i.test(value) && URL.canParse(value);

export const automationFormSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(100),
    source: z.string().trim().min(1, 'Describe what the posts are about').max(5_000),
    category: z.string().trim().max(80),
    language: z.string().trim().min(1, 'Choose a language').max(40),
    tone: z.string().trim().max(80),
    audience: z.string().trim().max(200),
    instructions: z.string().trim().max(2_000),
    hashtagCount: z
      .number({ error: 'Enter a number from 0 to 15' })
      .int('Enter a whole number')
      .min(0, 'Enter a number from 0 to 15')
      .max(15, 'Enter a number from 0 to 15'),
    connectionId: z.string().min(1, 'Choose an AI provider'),
    model: z.string().trim().max(200),
    accountId: z.string().min(1, 'Choose a publishing account'),
    designMode: z.enum(['none', 'image_urls']),
    /** One image link per line. */
    imageUrlsText: z.string(),
    approvalRequired: z.boolean(),
    timezone: z
      .string()
      .trim()
      .min(1, 'Choose a timezone')
      .refine((zone) => TIMEZONES.includes(zone) || zone === 'UTC', 'Choose a timezone from the list'),
    slots: z
      .array(z.object({ weekdays: z.array(z.number()), time: z.string(), enabled: z.boolean() }))
      .min(1, 'Add at least one time')
      .refine(
        (slots) => slots.every((slot) => TIME.test(slot.time) && slot.weekdays.length > 0),
        'Every row needs a time and at least one day',
      ),
    misfirePolicy: z.enum(['fire_once', 'skip']),
    groups: z.array(
      z.object({
        name: z.string().trim().min(1, 'Name is required').max(100),
        url: z.string().trim().refine(isHttps, 'Enter an https:// link'),
      }),
    ),
  })
  .superRefine((values, ctx) => {
    if (values.designMode !== 'image_urls') return;
    const urls = imageUrls(values.imageUrlsText);
    if (urls.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['imageUrlsText'], message: 'Add at least one image link' });
    } else if (urls.length > 50) {
      ctx.addIssue({ code: 'custom', path: ['imageUrlsText'], message: 'Use at most 50 images' });
    } else if (!urls.every(isHttps)) {
      ctx.addIssue({
        code: 'custom',
        path: ['imageUrlsText'],
        message: 'Every line must be an https:// link',
      });
    }
  });

export type AutomationFormValues = z.infer<typeof automationFormSchema>;

const imageUrls = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

export const emptyAutomationForm = (): AutomationFormValues => ({
  name: '',
  source: '',
  category: '',
  language: 'English',
  tone: '',
  audience: '',
  instructions: '',
  hashtagCount: 5,
  connectionId: '',
  model: '',
  accountId: '',
  designMode: 'none',
  imageUrlsText: '',
  approvalRequired: false,
  timezone: localTimezone(),
  slots: [{ weekdays: [1, 2, 3, 4, 5], time: '09:00', enabled: true }],
  misfirePolicy: 'fire_once',
  groups: [],
});

export const formFromAutomation = (a: AutomationDetail): AutomationFormValues => ({
  name: a.name,
  source: a.content.source,
  category: a.content.category,
  language: a.content.language,
  tone: a.content.tone,
  audience: a.content.audience,
  instructions: a.content.instructions,
  hashtagCount: a.content.hashtagCount,
  connectionId: a.ai.connectionId,
  model: a.ai.model ?? '',
  accountId: a.account?.id ?? '',
  designMode: a.design.mode,
  imageUrlsText: a.design.imageUrls.join('\n'),
  approvalRequired: a.approvalRequired,
  timezone: a.schedule.timezone,
  slots: a.schedule.slots.map((slot) => ({ ...slot, weekdays: [...slot.weekdays] })),
  misfirePolicy: a.schedule.misfirePolicy,
  groups: a.groups.map((group) => ({ ...group })),
});

export const inputFromForm = (v: AutomationFormValues, activate: boolean): AutomationInput => ({
  name: v.name,
  content: {
    source: v.source,
    category: v.category,
    language: v.language,
    tone: v.tone,
    audience: v.audience,
    instructions: v.instructions,
    hashtagCount: v.hashtagCount,
  },
  ai: { connectionId: v.connectionId, model: v.model || null },
  accountId: v.accountId,
  design:
    v.designMode === 'image_urls'
      ? { mode: 'image_urls', imageUrls: imageUrls(v.imageUrlsText) }
      : { mode: 'none', imageUrls: [] },
  approvalRequired: v.approvalRequired,
  groups: v.groups,
  schedule: { timezone: v.timezone, slots: v.slots, misfirePolicy: v.misfirePolicy },
  activate,
});

/** The schedule as the preview endpoint reads it; null while it is incomplete. */
export function previewSchedule(
  v: Pick<AutomationFormValues, 'slots' | 'timezone' | 'misfirePolicy'>,
): ScheduleConfig | null {
  const complete =
    v.slots.length > 0 &&
    v.slots.every((slot) => TIME.test(slot.time) && slot.weekdays.length > 0) &&
    (TIMEZONES.includes(v.timezone) || v.timezone === 'UTC');
  if (!complete) return null;
  return {
    kind: 'weekly',
    slots: v.slots,
    timezone: v.timezone,
    startAt: null,
    endAt: null,
    maxRuns: null,
    misfirePolicy: v.misfirePolicy,
    catchUpLimit: 10,
    jitterSeconds: 0,
  };
}

/** API field paths → form fields, for showing server-side validation on the right input. */
export const API_FIELD: Record<string, keyof AutomationFormValues> = {
  name: 'name',
  'content.source': 'source',
  'content.language': 'language',
  'content.hashtagCount': 'hashtagCount',
  'ai.connectionId': 'connectionId',
  'ai.model': 'model',
  accountId: 'accountId',
  'design.imageUrls': 'imageUrlsText',
  'schedule.timezone': 'timezone',
  'schedule.slots': 'slots',
};
