import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderRoutes } from '@/test/render';
import { MonitoringPage } from './monitoring-page';

const renderPage = (path = '/monitoring') =>
  renderRoutes([{ path: '/monitoring', element: <MonitoringPage /> }], path);

describe('Monitoring page (P11-01)', () => {
  it('shows totals, the runs chart, cost, failing triggers, queue, scheduler and workers', async () => {
    renderPage();
    const metrics = await screen.findByRole('region', { name: /Key metrics for the last 24 hours/ });
    for (const label of ['Runs', 'Success rate', 'Duration p50 / p95', 'Cost', 'Re-executions']) {
      expect(within(metrics).getByText(label)).toBeTruthy();
    }
    expect(screen.getByRole('img', { name: /Stacked bar chart of runs by status/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'By provider' })).toBeTruthy();
    expect(screen.getByText('Top failing triggers')).toBeTruthy();
    expect(screen.getByText('Scheduler lag')).toBeTruthy();
    const workers = screen.getByRole('table', { name: 'Workers' });
    expect(within(workers).getAllByRole('row')).toHaveLength(4);
    expect(within(workers).getByText('stale')).toBeTruthy();
  });

  it('switches the time range and keeps it in the URL', async () => {
    const user = userEvent.setup();
    const { router } = renderPage();
    await screen.findByRole('region', { name: /last 24 hours/ });
    await user.click(screen.getByRole('radio', { name: 'Show the last 7 days' }));
    await waitFor(() => expect(router.state.location.search).toBe('?range=7d'));
    expect(await screen.findByRole('region', { name: /last 7 days/ })).toBeTruthy();
  });

  it('shows cost by model and by trigger', async () => {
    const user = userEvent.setup();
    renderPage('/monitoring?range=30d');
    await user.click(await screen.findByRole('tab', { name: 'By model' }));
    expect(await screen.findByRole('table', { name: 'Cost by model' })).toBeTruthy();
    await user.click(screen.getByRole('tab', { name: 'By trigger' }));
    expect(await screen.findByRole('table', { name: 'Cost by trigger' })).toBeTruthy();
  });
});
