import type { WeeklySlot } from '@aivanta/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { renderRoutes } from '@/test/render';
import { server } from '@/test/server';
import { AutomationDetailPage } from './automation-detail-page';
import { AutomationEditorPage } from './automation-editor-page';
import { AutomationsPage } from './automations-page';
import { ScheduleBuilder } from '@/components/common/schedule-builder';

const routes = [
  { path: '/automations', element: <AutomationsPage /> },
  { path: '/automations/new', element: <AutomationEditorPage /> },
  { path: '/automations/:automationId', element: <AutomationDetailPage /> },
  { path: '/automations/:automationId/edit', element: <AutomationEditorPage /> },
];

/** Record the JSON bodies sent to a path (the mock handlers still answer). */
function captureBodies(method: string, path: string) {
  const bodies: unknown[] = [];
  server.events.on('request:start', ({ request }) => {
    if (request.method === method && new URL(request.url).pathname === path) {
      void request
        .clone()
        .json()
        .then((body) => bodies.push(body));
    }
  });
  return bodies;
}

function Builder({ initial, onChange }: { initial: WeeklySlot[]; onChange: (slots: WeeklySlot[]) => void }) {
  const [slots, setSlots] = useState(initial);
  return (
    <ScheduleBuilder
      slots={slots}
      onChange={(next) => {
        setSlots(next);
        onChange(next);
      }}
    />
  );
}

describe('ScheduleBuilder', () => {
  it('adds times, picks different days per time, pauses one time and removes another', async () => {
    const user = userEvent.setup();
    let latest: WeeklySlot[] = [];
    render(
      <Builder
        initial={[{ weekdays: [1, 2, 3, 4, 5], time: '09:00', enabled: true }]}
        onChange={(slots) => (latest = slots)}
      />,
    );
    // One row cannot be removed: an automation needs at least one time.
    expect(screen.getByRole('button', { name: 'Remove time 1' }).hasAttribute('disabled')).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Add a time' }));
    await user.click(screen.getByRole('button', { name: 'Add a time' }));
    expect(latest).toHaveLength(3);
    // A new row starts with the days of the row above it.
    expect(latest[2]).toEqual({ weekdays: [1, 2, 3, 4, 5], time: '12:00', enabled: true });

    const second = within(screen.getByRole('listitem', { name: 'Time 2' }));
    await user.click(second.getByRole('button', { name: 'Sat' }));
    await user.click(second.getByRole('button', { name: 'Mon' }));
    expect(latest[1]?.weekdays).toEqual([2, 3, 4, 5, 6]);
    await user.click(second.getByRole('button', { name: 'Every day' }));
    expect(latest[1]?.weekdays).toEqual([1, 2, 3, 4, 5, 6, 7]);

    await user.click(second.getByRole('switch'));
    expect(latest[1]?.enabled).toBe(false);
    expect(second.getByText('Paused')).toBeTruthy();
    // The other rows are untouched.
    expect(latest[0]).toEqual({ weekdays: [1, 2, 3, 4, 5], time: '09:00', enabled: true });

    await user.click(screen.getByRole('button', { name: 'Remove time 3' }));
    expect(latest).toHaveLength(2);
  });

  it('says so when a time has no day', async () => {
    const user = userEvent.setup();
    render(
      <Builder initial={[{ weekdays: [6], time: '11:00', enabled: true }]} onChange={() => undefined} />,
    );
    await user.click(screen.getByRole('button', { name: 'Sat' }));
    expect(screen.getByRole('alert').textContent).toBe('Choose at least one day');
  });
});

describe('Automation Manager', () => {
  it('lists automations with status, schedule, totals and the last post', async () => {
    renderRoutes(routes, '/automations');
    const row = (await screen.findByRole('link', { name: 'Daily shop posts' })).closest('tr') as HTMLElement;
    expect(within(row).getByText('Active')).toBeTruthy();
    expect(within(row).getByText('Weekdays at 09:00 and 18:30; Sat at 11:00')).toBeTruthy();
    expect(within(row).getByText(/Asia\/Karachi, next/)).toBeTruthy();
    expect(within(row).getByText(/3 published, 1 failed/)).toBeTruthy();
    expect(within(row).getByText('Needs verification')).toBeTruthy();
    const draft = screen.getByRole('link', { name: 'Weekend offers' }).closest('tr') as HTMLElement;
    expect(within(draft).getByText('Draft')).toBeTruthy();
    expect(within(draft).getByText('Never')).toBeTruthy();
  });

  it('pauses, resumes and stops an automation from the list', async () => {
    const user = userEvent.setup();
    renderRoutes(routes, '/automations');
    const row = () => screen.getByRole('link', { name: 'Daily shop posts' }).closest('tr') as HTMLElement;
    await user.click(await screen.findByRole('button', { name: 'Pause Daily shop posts' }));
    await waitFor(() => expect(within(row()).getByText('Paused')).toBeTruthy());
    await user.click(screen.getByRole('button', { name: 'Resume Daily shop posts' }));
    await waitFor(() => expect(within(row()).getByText('Active')).toBeTruthy());

    await user.click(screen.getByRole('button', { name: 'Stop Daily shop posts' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('Settings and history are kept');
    await user.click(within(dialog).getByRole('button', { name: 'Stop automation' }));
    await waitFor(() => expect(within(row()).getByText('Stopped')).toBeTruthy());
    // Stopped is not final: it can be resumed.
    await user.click(screen.getByRole('button', { name: 'Resume Daily shop posts' }));
    await waitFor(() => expect(within(row()).getByText('Active')).toBeTruthy());
  });
});

describe('automation editor', () => {
  it('explains what is missing before saving', async () => {
    const user = userEvent.setup();
    renderRoutes(routes, '/automations/new');
    await user.click(await screen.findByRole('button', { name: 'Save and start' }));
    expect(await screen.findByText('Name is required')).toBeTruthy();
    expect(screen.getByText('Describe what the posts are about')).toBeTruthy();
    expect(screen.getByText('Choose an AI provider')).toBeTruthy();
    expect(screen.getByText('Choose a publishing account')).toBeTruthy();
  });

  it('edits the content source and schedule in place and sends them to the same automation', async () => {
    const user = userEvent.setup();
    const bodies = captureBodies('PUT', '/api/automations/aut_2');
    renderRoutes(routes, '/automations/aut_2/edit');
    const source = await screen.findByLabelText('Content source');
    await user.clear(source);
    await user.type(source, 'Weekend offers on belts.');
    await user.click(screen.getByRole('button', { name: 'Add a time' }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({
      name: 'Weekend offers',
      content: { source: 'Weekend offers on belts.' },
      approvalRequired: true,
      schedule: {
        timezone: 'Asia/Karachi',
        slots: [
          { weekdays: [6, 7], time: '10:00', enabled: true },
          { weekdays: [6, 7], time: '12:00', enabled: true },
        ],
      },
    });
    // Back on the automation's page, with the new schedule.
    expect(await screen.findByRole('heading', { level: 1, name: 'Weekend offers' })).toBeTruthy();
    expect(await screen.findByText('Weekends at 10:00 and 12:00')).toBeTruthy();
  });
});

describe('automation page', () => {
  it('shows the history with statuses and links, and writes a post on request', async () => {
    const user = userEvent.setup();
    renderRoutes(routes, '/automations/aut_1');
    expect(await screen.findByRole('heading', { level: 1, name: 'Daily shop posts' })).toBeTruthy();
    const table = await screen.findByRole('table', { name: 'Posts of Daily shop posts' });
    await within(table).findByText('Cut by hand, one at a time');
    expect(within(table).getAllByText('Published')).toHaveLength(3);
    expect(within(table).getByText('Failed')).toBeTruthy();
    expect(within(table).getByText('Facebook refused the post: Page request limit reached')).toBeTruthy();
    expect(
      within(table)
        .getAllByRole('link', { name: /Open post/ })[0]
        ?.getAttribute('href'),
    ).toMatch(/^https:\/\/www\.facebook\.com\//);
    expect(screen.getByRole('list', { name: 'Upcoming posts' }).children).toHaveLength(5);

    await user.click(screen.getByRole('button', { name: 'Post now' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Post now' }),
    );
    await within(table).findByText('Post 6 from Daily shop posts');
    await waitFor(() => expect(within(table).getAllByText('Published')).toHaveLength(4));
  });

  it('settles a post that could not be confirmed, then ticks off the groups it was shared in', async () => {
    const user = userEvent.setup();
    renderRoutes(routes, '/automations/aut_1');
    expect(await screen.findByText(/could not be confirmed on the Page/)).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: 'Small enough for a front pocket' }));
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).getByText(/To avoid posting it twice, nothing more was sent/)).toBeTruthy();
    const mark = within(sheet).getByRole('button', { name: 'Mark as published' });
    expect(mark.hasAttribute('disabled')).toBe(true);
    await user.type(
      within(sheet).getByLabelText('It is on the Page: paste its link'),
      'https://www.facebook.com/104857600123456/posts/42',
    );
    await user.click(mark);

    // The same sheet now shows the published post and the manual sharing checklist.
    const list = await within(sheet).findByRole('list', { name: 'Groups to share in' });
    expect(within(sheet).getByText('Share in your groups (0 of 2 done)')).toBeTruthy();
    expect(
      within(sheet)
        .getByRole('link', { name: /Open on Facebook/ })
        .getAttribute('href'),
    ).toBe('https://www.facebook.com/104857600123456/posts/42');
    await user.click(within(list).getByRole('checkbox', { name: /Lahore Makers/ }));
    expect(await within(sheet).findByText('Share in your groups (1 of 2 done)')).toBeTruthy();
    expect(screen.queryByText(/could not be confirmed on the Page/)).toBeNull();
  });

  it('approves a waiting post after editing it', async () => {
    const user = userEvent.setup();
    const bodies: unknown[] = [];
    server.events.on('request:start', ({ request }) => {
      if (
        request.method === 'POST' &&
        /\/api\/social-posts\/[^/]+\/approve$/.test(new URL(request.url).pathname)
      ) {
        void request
          .clone()
          .json()
          .then((body) => bodies.push(body));
      }
    });
    renderRoutes(routes, '/automations/aut_2');
    await screen.findByRole('heading', { level: 1, name: 'Weekend offers' });
    await user.click(screen.getByRole('button', { name: 'Post now' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Post now' }),
    );
    expect(await screen.findByText(/1 post is waiting for your approval/)).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: 'Post 1 from Weekend offers' }));
    const sheet = await screen.findByRole('dialog');
    const caption = within(sheet).getByLabelText('Caption');
    await user.clear(caption);
    await user.type(caption, 'Edited by a person.');
    await user.click(within(sheet).getByRole('button', { name: 'Approve and publish' }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ caption: 'Edited by a person.', title: 'Post 1 from Weekend offers' });
    expect(await within(sheet).findByRole('link', { name: /Open on Facebook/ })).toBeTruthy();
    expect(screen.queryByText(/waiting for your approval/)).toBeNull();
  });
});
