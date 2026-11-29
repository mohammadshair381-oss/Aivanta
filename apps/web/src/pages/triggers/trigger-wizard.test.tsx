import type { TriggerDetail } from '@triggerx/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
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
    expect(scheduleFromForm(base)).toEqual({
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
    const timezone = await screen.findByRole('combobox', { name: 'Timezone' });
    await user.clear(timezone);
    await user.type(timezone, 'Europe/Berlin');
    await waitFor(() =>
      expect(screen.getByTestId('schedule-description').textContent).toBe(
        'At 09:00, Monday through Friday (Europe/Berlin)',
      ),
    );
    expect(
      within(screen.getByRole('list', { name: 'Next fire times' })).getAllByRole('listitem'),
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
      schedule: { kind: 'cron', cron: '0 9 * * 1-5', timezone: 'Europe/Berlin' },
      target: { id: 'prm_1', versionPolicy: 'latest', version: null },
      inputMapping: { input: { source: 'static', value: 'Top stories' } },
    });
  });

  it('keeps you on a step until it is valid, including server schedule checks', async () => {
    const user = userEvent.setup();
    renderAt('/triggers/new');
    const cron = await screen.findByRole('textbox', { name: 'Cron expression' });
    await user.clear(cron);
    await user.type(cron, '61 * * * *');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText(/Invalid cron expression/)).toBeTruthy();

    await user.click(screen.getByRole('radio', { name: /Fixed interval/ }));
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
    await user.click(await screen.findByRole('radio', { name: /When a URL is called/ }));
    await user.click(screen.getByRole('switch', { name: /Require a signature/ }));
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
    expect(screen.getByRole('radio', { name: /On a schedule/ }).matches(':disabled')).toBe(true);
    await user.click(screen.getByRole('button', { name: /Review/ }));
    const name = screen.getByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'Morning briefing v2');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(async () => expect((await getTrigger('trg_1')).name).toBe('Morning briefing v2'));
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
