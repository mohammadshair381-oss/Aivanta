import { apiRoutes } from '@aivanta/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { renderRoutes } from '@/test/render';
import { apiUrl, server } from '@/test/server';
import { TriggerDetailPage } from './trigger-detail-page';
import { TriggerWizardPage } from './trigger-wizard-page';
import { UpcomingPage } from './upcoming-page';

const renderAt = (path: string) =>
  renderRoutes(
    [
      { path: '/triggers/upcoming', element: <UpcomingPage /> },
      { path: '/triggers/new', element: <TriggerWizardPage /> },
      { path: '/triggers/:triggerId', element: <TriggerDetailPage /> },
    ],
    path,
  );

describe('UpcomingPage (P7-12)', () => {
  it('lists the next 7 days by day and shows the scheduler as running', async () => {
    renderAt('/triggers/upcoming');
    expect(await screen.findByText('Scheduler running')).toBeTruthy();
    const today = await screen.findByRole('heading', { level: 2, name: /^Today/ });
    const list = today.parentElement?.querySelector('ol');
    expect(list && within(list).getAllByRole('listitem').length).toBeGreaterThan(0);
    expect(screen.getAllByRole('link', { name: 'Morning news briefing' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('warns when no worker is running the scheduler', async () => {
    server.use(
      http.get(apiUrl(apiRoutes.schedulerStatus), () =>
        HttpResponse.json({
          healthy: false,
          leaderId: 'w1',
          lastTickAt: new Date(Date.now() - 600_000).toISOString(),
          lagMs: 0,
          runsCreated: 3,
          misfires: 0,
        }),
      ),
    );
    renderAt('/triggers/upcoming');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Schedules are not firing');
    expect(alert.textContent).toContain('pnpm dev:worker');
    expect(screen.getByText('Scheduler not running')).toBeTruthy();
  });
});

describe('schedule state on the trigger page (P7-08, P7-12)', () => {
  it('pauses and resumes a schedule', async () => {
    const user = userEvent.setup();
    renderAt('/triggers/trg_1');
    await user.click(await screen.findByRole('button', { name: 'Pause' }));
    expect(await screen.findByText('Schedule paused')).toBeTruthy();
    expect(await screen.findByText('Paused')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Resume' }));
    expect(await screen.findByText('Schedule resumed')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Paused')).toBeNull());
  });

  it('reports missed runs with the trigger’s policy', async () => {
    renderAt('/triggers/trg_8');
    expect((await screen.findByText(/2 scheduled runs were missed/)).textContent).toContain(
      'Missed runs: run once to catch up.',
    );
  });

  it('offers the missed-run policy, catch-up limit and random delay in the wizard', async () => {
    const user = userEvent.setup();
    renderAt('/triggers/new');
    // These settings sit under "More options", closed until needed.
    await user.click(await screen.findByRole('button', { name: /More options/ }));
    expect(screen.queryByRole('textbox', { name: 'Catch up at most' })).toBeNull();
    await user.click(await screen.findByRole('combobox', { name: 'If Aivanta was off at a run time' }));
    await user.click(await screen.findByRole('option', { name: 'Run each missed time' }));
    expect(screen.getByRole('textbox', { name: 'Catch up at most' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Random delay' })).toBeTruthy();
  });
});
