// The browser task editor's form model (P9-11): text-friendly fields converted to and from the
// API's task content. Steps are validated with the shared step schema, field by field.
import {
  type BrowserStep,
  type BrowserTaskDetail,
  type PromptVariable,
  type SaveBrowserTask,
  browserStepSchema,
} from '@triggerx/shared';
import { z } from 'zod';

const isInt = (text: string, min: number, max: number) => {
  const n = Number(text.trim());
  return text.trim() !== '' && Number.isInteger(n) && n >= min && n <= max;
};

export const taskFormSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(100, 'At most 100 characters'),
    description: z.string().max(500),
    tagsText: z.string().max(1_000),
    startUrl: z
      .string()
      .trim()
      .regex(/^https?:\/\/\S+$/i, 'Enter an http(s) URL'),
    allowedDomainsText: z.string().max(5_000),
    sessionProfileId: z.string(),
    viewportWidth: z.string(),
    viewportHeight: z.string(),
    timeoutSeconds: z.string(),
    stepTimeoutSeconds: z.string(),
    captureHtml: z.boolean(),
    variables: z.array(z.custom<PromptVariable>()),
    steps: z.array(z.custom<BrowserStep>()).max(100, 'At most 100 steps'),
  })
  .superRefine((v, ctx) => {
    const fail = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });
    if (!isInt(v.viewportWidth, 320, 3_840)) fail(['viewportWidth'], '320 to 3,840 pixels');
    if (!isInt(v.viewportHeight, 240, 2_160)) fail(['viewportHeight'], '240 to 2,160 pixels');
    if (!isInt(v.timeoutSeconds, 10, 1_800)) fail(['timeoutSeconds'], '10 to 1,800 seconds');
    if (!isInt(v.stepTimeoutSeconds, 1, 120)) fail(['stepTimeoutSeconds'], '1 to 120 seconds');
    for (const domain of domainsOf(v.allowedDomainsText)) {
      if (!/^(\*\.)?[a-z0-9.-]+(:\d+)?$/i.test(domain))
        fail(['allowedDomainsText'], `"${domain}" is not a host name`);
    }
    v.steps.forEach((step, index) => {
      const parsed = browserStepSchema.safeParse(step);
      if (!parsed.success) {
        for (const issue of parsed.error.issues)
          fail(['steps', index, ...issue.path.map(String)], issue.message);
      }
    });
  });

export type TaskFormValues = z.infer<typeof taskFormSchema>;

export const domainsOf = (text: string) => [
  ...new Set(
    text
      .split(/[\s,]+/)
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean),
  ),
];
const tagsOf = (text: string) => [
  ...new Set(
    text
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean),
  ),
];

let counter = 0;
const stepId = () => `s${Date.now().toString(36)}${(counter += 1).toString(36)}`;
const css = (value = '') => ({ by: 'css' as const, value, name: null });
const base = () => ({ id: stepId(), label: '', timeoutMs: null, retries: 0 });

/** A new step of `type` with every field present (forms edit complete objects). */
export function newStep(type: BrowserStep['type']): BrowserStep {
  switch (type) {
    case 'goto':
      return { ...base(), type, url: 'https://' };
    case 'click':
    case 'hover':
      return { ...base(), type, selector: css() };
    case 'fill':
    case 'select':
      return { ...base(), type, selector: css(), value: '' };
    case 'check':
      return { ...base(), type, selector: css(), checked: true };
    case 'press':
      return { ...base(), type, selector: null, key: 'Enter' };
    case 'wait_for':
      return { ...base(), type, mode: 'selector', selector: css(), url: null, ms: null };
    case 'scroll':
      return { ...base(), type, to: 'bottom', selector: null };
    case 'extract':
      return { ...base(), type, selector: css(), what: 'text', attribute: null, saveAs: 'value' };
    case 'screenshot':
      return { ...base(), type, target: 'page', selector: null, fullPage: false };
    case 'assert':
      return { ...base(), type, condition: 'visible', selector: css(), value: '' };
    case 'set_variable':
      return { ...base(), type, name: 'value', value: '' };
    case 'for_each_element':
      return {
        ...base(),
        type,
        selector: css(),
        max: 50,
        fields: [{ name: 'text', selector: '', what: 'text', attribute: null }],
        saveAs: 'items',
      };
    case 'ai_extract':
      return {
        ...base(),
        type,
        promptId: '',
        inputVariable: 'input',
        source: 'page_text',
        selector: null,
        saveAs: 'data',
      };
  }
}

export const STEP_LABELS: Record<BrowserStep['type'], string> = {
  goto: 'Go to a URL',
  click: 'Click',
  fill: 'Type into a field',
  select: 'Choose an option',
  check: 'Tick a checkbox',
  press: 'Press a key',
  hover: 'Hover',
  wait_for: 'Wait',
  scroll: 'Scroll',
  extract: 'Read data',
  screenshot: 'Take a screenshot',
  assert: 'Check the page',
  set_variable: 'Set a value',
  for_each_element: 'Read each item',
  ai_extract: 'Read with AI',
};

export function emptyTaskForm(): TaskFormValues {
  return {
    name: '',
    description: '',
    tagsText: '',
    startUrl: 'https://',
    allowedDomainsText: '',
    sessionProfileId: 'none',
    viewportWidth: '1280',
    viewportHeight: '800',
    timeoutSeconds: '120',
    stepTimeoutSeconds: '15',
    captureHtml: false,
    variables: [],
    steps: [newStep('screenshot')],
  };
}

export function formFromDetail(task: BrowserTaskDetail): TaskFormValues {
  return {
    name: task.name,
    description: task.description,
    tagsText: task.tags.join(', '),
    startUrl: task.startUrl,
    allowedDomainsText: task.allowedDomains.join('\n'),
    sessionProfileId: task.sessionProfileId ?? 'none',
    viewportWidth: String(task.viewport.width),
    viewportHeight: String(task.viewport.height),
    timeoutSeconds: String(task.timeoutSeconds),
    stepTimeoutSeconds: String(Math.round(task.stepTimeoutMs / 1000)),
    captureHtml: task.captureHtml,
    variables: task.variables,
    steps: task.steps,
  };
}

export function saveFromForm(v: TaskFormValues, baseVersion: number, note: string): SaveBrowserTask {
  return {
    name: v.name.trim(),
    description: v.description.trim(),
    tags: tagsOf(v.tagsText),
    startUrl: v.startUrl.trim(),
    allowedDomains: domainsOf(v.allowedDomainsText),
    sessionProfileId: v.sessionProfileId === 'none' ? null : v.sessionProfileId,
    viewport: { width: Number(v.viewportWidth), height: Number(v.viewportHeight) },
    timeoutSeconds: Number(v.timeoutSeconds),
    stepTimeoutMs: Number(v.stepTimeoutSeconds) * 1000,
    captureHtml: v.captureHtml,
    variables: v.variables.map((variable) => ({ ...variable, options: variable.options ?? [] })),
    steps: v.steps,
    baseVersion,
    note,
  };
}
