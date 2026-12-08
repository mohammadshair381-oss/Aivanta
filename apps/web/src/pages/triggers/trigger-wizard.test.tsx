import type { TriggerDetail } from '@aivanta/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { addDaysToKey, todayIn } from '@/lib/time';
import { apiUrl } from '@/test/server';
import { renderRoutes } from '@/test/render';
import { TriggerDetailPage } from './trigger-detail-page';
import { TriggerWizardPage } from './trigger-wizard-page';
import { curlExample } from './webhook-panel';
import {
  emptyTriggerForm,
  formFromDetail,
  inputFromForm,
  mappingFromRows,
  parseHeaders,
  scheduleFromForm,
} from './wizard/trigger-form';

const renderAt = (path: string) =>
  renderRoutes(
    [
      { path: '/triggers/new', element: <TriggerWizardPage /> },
      { path: '/triggers/:triggerId/edit', element: <TriggerWizardPage /> },
      { path: '/triggers/:triggerId', element: <TriggerDetailPage /> },
      { path: '/triggers', element: <p>Trigger list</p> },
    ],
    path,
  );

/** Pick a timezone in the timezone search by typing its exact name. */
async function pickTimezone(user: ReturnType<typeof userEvent.setup>, zone: string) {
  const input = await screen.findByRole('combobox', { name: 'Timezone' });
  await user.clear(input);
  await user.type(input, `${zone}{Enter}`);
}

const getTrigger = async (id: string) =>
  (await (await fetch(apiUrl(`/api/triggers/${id}`))).json()) as TriggerDetail;

const variables = [
  {
    name: 'topic',
    type: 'string' as const,
    required: true,
    defaultValue: null,
    description: '',
    options: [],
  },
  {
    name: 'count',
    type: 'number' as const,
    required: false,
    defaultValue: '3',
    description: '',
    options: [],
  },
];

async function choose(
  user: ReturnType<typeof userEvent.setup>,
  combobox: string | RegExp,
  option: string | RegExp,
) {
  await user.click(await screen.findByRole('combobox', { name: combobox }));
  await user.click(await screen.findByRole('option', { name: option }));
}

describe('trigger form model', () => {
  it('builds schedules in the chosen timezone and rejects incomplete ones', () => {
    const base = emptyTriggerForm('Europe/Berlin');
    // New triggers start on weekdays at 09:00, as days and times rather than a cron expression.
    expect(scheduleFromForm(base)).toEqual({
      kind: 'weekly',
      slots: [{ weekdays: [1, 2, 3, 4, 5], time: '09:00', enabled: true }],
      timezone: 'Europe/Berlin',
      startAt: null,
      endAt: null,
      maxRuns: null,
      misfirePolicy: 'fire_once',
      catchUpLimit: 10,
      jitterSeconds: 0,
    });
    expect(scheduleFromForm({ ...base, scheduleKind: 'cron' })).toEqual({
      kind: 'cron',
      cron: '0 9 * * 1-5',
      timezone: 'Europe/Berlin',
      startAt: null,
      endAt: null,
      maxRuns: null,
      misfirePolicy: 'fire_once',
      catchUpLimit: 10,
      jitterSeconds: 0,
    });
    expect(
      scheduleFromForm({ ...base, scheduleKind: 'interval', intervalValue: '2', intervalUnit: 'hours' }),
    ).toMatchObject({
      kind: 'interval',
      intervalSeconds: 7_200,
    });
    expect(scheduleFromForm({ ...base, scheduleKind: 'once', runAt: '2099-01-01T08:30' })).toEqual({
      kind: 'once',
      runAt: '2099-01-01T07:30:00Z',
      timezone: 'Europe/Berlin',
      misfirePolicy: 'fire_once',
      catchUpLimit: 10,
      jitterSeconds: 0,
    });
    expect(
      scheduleFromForm({ ...base, misfirePolicy: 'catch_up', catchUpLimit: '4', jitterSeconds: '15' }),
    ).toMatchObject({ misfirePolicy: 'catch_up', catchUpLimit: 4, jitterSeconds: 15 });
    expect(scheduleFromForm({ ...base, timezone: 'Nowhere/City' })).toBeNull();
    expect(scheduleFromForm({ ...base, scheduleKind: 'interval', intervalValue: '0' })).toBeNull();
    expect(scheduleFromForm({ ...base, slots: [{ weekdays: [1], time: '', enabled: true }] })).toBeNull();
  });

  it('starts a one-time trigger tomorrow at 09:00 and reads saved weekly schedules back', () => {
    const once = emptyTriggerForm('UTC', 'once');
    expect(once.scheduleKind).toBe('once');
    expect(once.runAt).toBe(`${addDaysToKey(todayIn('UTC'), 1)}T09:00`);
    const weekly = (weekdays: number[]) =>
      formFromDetail({
        ...inputFromForm(emptyTriggerForm('UTC'), {}),
        id: 'trg_w',
        target: { type: 'prompt', id: 'prm_1', name: 'P', versionPolicy: 'latest', version: null },
        schedule: {
          kind: 'weekly',
          slots: [{ weekdays, time: '07:30', enabled: true }],
          timezone: 'UTC',
          startAt: null,
          endAt: null,
          maxRuns: null,
          misfirePolicy: 'skip',
          catchUpLimit: 10,
          jitterSeconds: 0,
        },
        event: null,
        webhook: null,
      } as unknown as TriggerDetail);
    expect(weekly([1, 2, 3, 4, 5, 6, 7])).toMatchObject({ scheduleKind: 'weekly', weeklyMode: 'daily' });
    expect(weekly([6, 7])).toMatchObject({
      weeklyMode: 'days',
      slots: [{ weekdays: [6, 7], time: '07:30', enabled: true }],
    });
  });

  it('converts input rows by variable type and reports bad values', () => {
    const ok = mappingFromRows(
      [
        { name: 'topic', source: 'template', text: '{{ payload.subject }}' },
        { name: 'count', source: 'static', text: '5' },
      ],
      variables,
      'webhook',
    );
    expect(ok).toEqual({
      mapping: {
        topic: { source: 'template', template: '{{ payload.subject }}' },
        count: { source: 'static', value: 5 },
      },
      issues: [],
    });
    const bad = mappingFromRows(
      [
        { name: 'topic', source: 'template', text: '{{ payload.subject }}' },
        { name: 'count', source: 'static', text: 'many' },
      ],
      variables,
      'schedule',
    );
    expect(bad.issues.map((i) => i.index)).toEqual([1, 0]);
    expect(bad.issues[0]?.message).toBe('count must be a number');
  });

  it('parses header lines and round-trips a saved trigger', () => {
    expect(parseHeaders('X-Team: ops\n\nAuthorization: Bearer a:b')).toEqual({
      'X-Team': 'ops',
      Authorization: 'Bearer a:b',
    });
    expect(parseHeaders('no colon here')).toBe('Line 1: write each header as "Name: value"');
    const values = {
      ...emptyTriggerForm('UTC'),
      name: 'Digest',
      scheduleKind: 'interval' as const,
      intervalValue: '90',
      intervalUnit: 'minutes' as const,
      maxRuns: '4',
      promptId: 'prm_1',
      versionPolicy: 'pinned' as const,
      pinnedVersion: '1',
      inputs: [{ name: 'topic', source: 'static' as const, text: 'News' }],
      outputWebhook: true,
      outputUrl: 'https://hooks.example.com/x',
      outputHeadersText: 'X-Team: ops',
      chainTriggerId: 'trg_9',
    };
    const input = inputFromForm(values, mappingFromRows(values.inputs, variables, 'schedule').mapping);
    expect(input.schedule).toMatchObject({ kind: 'interval', intervalSeconds: 5_400, maxRuns: 4 });
    expect(input.outputActions).toEqual([
      { type: 'store' },
      {
        type: 'webhook',
        url: 'https://hooks.example.com/x',
        headers: { 'X-Team': 'ops' },
        bodyTemplate: null,
      },
      { type: 'chain', triggerId: 'trg_9' },
    ]);
    const detail = {
      ...input,
      id: 'trg_x',
      enabled: true,
      target: { ...input.target, name: 'P' },
      event: null,
      webhook: null,
    } as unknown as TriggerDetail;
    expect(formFromDetail(detail)).toMatchObject({
      intervalValue: '90',
      intervalUnit: 'minutes',
      maxRuns: '4',
      pinnedVersion: '1',
      inputs: values.inputs,
      outputHeadersText: 'X-Team: ops',
      chainTriggerId: 'trg_9',
    });
  });

  it('shows a signed curl example only when signatures are required', () => {
    expect(curlExample('http://x/hooks/t', false)).toContain('Idempotency-Key');
    expect(curlExample('http://x/hooks/t', true)).toContain('X-TriggerX-Signature: $SIG');
  });
});

describe('TriggerWizardPage', () => {
  it('creates a schedule trigger step by step, with a live preview', async () => {
    const user = userEvent.setup();
    const { router } = renderAt('/triggers/new');
    expect((await screen.findByRole('radio', { name: /Again and again/ })).matches(':checked')).toBe(true);
    expect(screen.getByRole('radio', { name: /On certain days/ }).matches(':checked')).toBe(true);
    await pickTimezone(user, 'Europe/Berlin');
    await waitFor(() =>
      expect(screen.getByTestId('schedule-description').textContent).toBe(
        'Weekdays at 09:00 (Europe/Berlin)',
      ),
    );
    expect(
      within(screen.getByRole('list', { name: 'Next run times' })).getAllByRole('listitem'),
    ).toHaveLength(10);

    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await choose(user, 'Prompt', 'Daily news digest');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    await choose(user, 'How input is filled', 'Fixed value');
    await user.type(await screen.findByRole('textbox', { name: 'Value of input' }), 'Top stories');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Weekday briefing');
    expect(screen.getByLabelText('Summary').textContent).toContain('Top stories');
    await user.click(screen.getByRole('button', { name: 'Create trigger' }));

    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/triggers\/trg_/));
    const created = await getTrigger(router.state.location.pathname.split('/').at(-1) ?? '');
    expect(created).toMatchObject({
      name: 'Weekday briefing',
      type: 'schedule',
      schedule: {
        kind: 'weekly',
        slots: [{ weekdays: [1, 2, 3, 4, 5], time: '09:00', enabled: true }],
        timezone: 'Europe/Berlin',
      },
      target: { id: 'prm_1', versionPolicy: 'latest', version: null },
      inputMapping: { input: { source: 'static', value: 'Top stories' } },
    });
  });

  it('keeps you on a step until it is valid, including server schedule checks', async () => {
    const user = userEvent.setup();
    renderAt('/triggers/new');
    await user.click(await screen.findByRole('radio', { name: /Custom/ }));
    const cron = await screen.findByRole('textbox', { name: 'Cron expression' });
    await user.clear(cron);
    await user.type(cron, '61 * * * *');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText(/Invalid cron expression/)).toBeTruthy();

    await user.click(screen.getByRole('radio', { name: /Every few minutes or hours/ }));
    const every = screen.getByRole('textbox', { name: 'Run every' });
    await user.clear(every);
    await user.type(every, '10');
    await choose(user, 'Interval unit', 'seconds');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findAllByText('The interval must be at least 30 seconds')).not.toHaveLength(0);
    expect(screen.getByRole('heading', { name: 'When' })).toBeTruthy();
  });

  it('creates a webhook trigger mapping the request body', async () => {
    const user = userEvent.setup();
    const { router } = renderAt('/triggers/new');
    await user.click(await screen.findByRole('radio', { name: /When a web address is called/ }));
    await user.click(screen.getByRole('switch', { name: /Only accept signed requests/ }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await choose(user, 'Prompt', 'Daily news digest');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await choose(user, 'How input is filled', 'Template');
    await user.type(
      await screen.findByRole('textbox', { name: 'Template for input' }),
      '{{{{ payload.body }}',
    );
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Inbound tickets');
    await user.click(screen.getByRole('button', { name: 'Create trigger' }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/triggers\/trg_/));
    const created = await getTrigger(router.state.location.pathname.split('/').at(-1) ?? '');
    expect(created).toMatchObject({
      type: 'webhook',
      webhook: { requireSignature: true },
      inputMapping: { input: { source: 'template', template: '{{ payload.body }}' } },
    });
  });

  it('opens an existing trigger with every step reachable and the type locked', async () => {
    const user = userEvent.setup();
    renderAt('/triggers/trg_1/edit');
    expect(await screen.findByRole('heading', { name: 'Edit Morning news briefing' })).toBeTruthy();
    // A schedule stays a schedule, but it may switch between once and repeating.
    expect(screen.getByRole('radio', { name: /When a web address is called/ }).matches(':disabled')).toBe(
      true,
    );
    expect(screen.getByRole('radio', { name: /Again and again/ }).matches(':disabled')).toBe(false);
    expect(screen.getByRole('radio', { name: /Once/ }).matches(':disabled')).toBe(false);
    await user.click(
      within(screen.getByRole('navigation', { name: 'Steps' })).getByRole('button', { name: /Save/ }),
    );
    const name = screen.getByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'Morning briefing v2');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(async () => expect((await getTrigger('trg_1')).name).toBe('Morning briefing v2'));
  });
});

describe('one-time triggers', () => {
  it('creates a trigger that runs once, from a date and a time picked in the calendar', async () => {
    const user = userEvent.setup();
    const { router } = renderAt('/triggers/new?when=once');
    expect((await screen.findByRole('radio', { name: /^Once/ })).matches(':checked')).toBe(true);
    await pickTimezone(user, 'UTC');

    const tomorrow = addDaysToKey(todayIn('UTC'), 1);
    await user.click(screen.getByRole('button', { name: 'Run on, date' }));
    await user.click(await screen.findByRole('button', { name: 'Tomorrow' }));
    const time = screen.getByRole('combobox', { name: 'Run on, time' });
    await user.clear(time);
    await user.type(time, '2:50 pm{Enter}');
    expect((time as HTMLInputElement).value).toBe('14:50');
    await waitFor(() =>
      expect(
        within(screen.getByRole('list', { name: 'Next run times' })).getAllByRole('listitem'),
      ).toHaveLength(1),
    );

    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await choose(user, 'Prompt', 'Daily news digest');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await choose(user, 'How input is filled', 'Fixed value');
    await user.type(await screen.findByRole('textbox', { name: 'Value of input' }), 'Launch notes');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    // The extras are summed up; nothing needs changing.
    expect(screen.getByRole('heading', { name: 'Recommended settings' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Send the launch summary');
    await user.click(screen.getByRole('button', { name: 'Create trigger' }));

    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/triggers\/trg_/));
    const created = await getTrigger(router.state.location.pathname.split('/').at(-1) ?? '');
    expect(created).toMatchObject({
      type: 'schedule',
      schedule: {
        kind: 'once',
        runAt: expect.stringMatching(new RegExp(`^${tomorrow}T14:50:00(\\.000)?Z$`)),
        timezone: 'UTC',
      },
    });
  });

  it('runs every day at several times, and switches back to once', async () => {
    const user = userEvent.setup();
    renderAt('/triggers/new');
    await pickTimezone(user, 'UTC');
    await user.click(await screen.findByRole('radio', { name: /^Every day/ }));
    // Every day: rows are times only.
    expect(screen.queryByRole('button', { name: 'Mon' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Add a time' }));
    await waitFor(() =>
      expect(screen.getByTestId('schedule-description').textContent).toBe(
        'Every day at 09:00 and 12:00 (UTC)',
      ),
    );
    await user.click(screen.getByRole('radio', { name: /^Once/ }));
    expect(screen.getByRole('button', { name: 'Run on, date' }).textContent).not.toBe('Pick a date');
  });
});

describe('TriggerDetailPage', () => {
  it('shows the webhook URL, a curl example and the secret on request', async () => {
    const user = userEvent.setup();
    renderAt('/triggers/trg_2');
    await user.click(await screen.findByRole('tab', { name: 'Webhook' }));
    expect(screen.getByLabelText('Webhook URL').textContent).toContain('/hooks/demo-token-trg-2');
    expect(screen.getByLabelText('Example request').textContent).toContain('curl -X POST');
    expect(screen.queryByText(/whsec_demo/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Show secret' }));
    expect(await screen.findByText('whsec_demo_trg_2')).toBeTruthy();
  });

  it('runs a trigger now with input overrides', async () => {
    const user = userEvent.setup();
    renderAt('/triggers/trg_6');
    await user.click(await screen.findByRole('button', { name: 'Run now' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(await within(dialog).findByRole('textbox', { name: /input/ }), 'v2.4 changes');
    await user.click(within(dialog).getByRole('button', { name: 'Run now' }));
    expect(await screen.findByText('Run queued')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('turns a trigger off and deletes it after confirmation', async () => {
    const user = userEvent.setup();
    const { router } = renderAt('/triggers/trg_9');
    const toggle = await screen.findByRole('switch', { name: 'On' });
    await user.click(toggle);
    expect(await screen.findByRole('switch', { name: 'Off' })).toHaveProperty('ariaChecked', 'false');
    await user.click(screen.getByRole('button', { name: /Delete SEO ideas on demand/ }));
    await user.click(await screen.findByRole('button', { name: 'Delete trigger' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/triggers'));
  });
});
