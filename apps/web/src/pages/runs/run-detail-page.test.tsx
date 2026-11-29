import type { RunDetail, RunSummary } from '@triggerx/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderRoutes } from '@/test/render';
import { apiUrl } from '@/test/server';
import { RunDetailPage } from './run-detail-page';

const renderRun = (id: string) =>
  renderRoutes([{ path: '/runs/:runId', element: <RunDetailPage /> }], `/runs/${id}`);

async function findRun(predicate: (run: RunDetail) => boolean): Promise<RunDetail> {
  const list = (await (await fetch(apiUrl('/api/runs?pageSize=100'))).json()) as { items: RunSummary[] };
  for (const summary of list.items) {
    const run = (await (await fetch(apiUrl(`/api/runs/${summary.id}`))).json()) as RunDetail;
    if (predicate(run)) return run;
  }
  throw new Error('no matching run in the fixtures');
}

describe('RunDetailPage (P8-12)', () => {
  it('shows the timeline, attempts with the at-least-once note, and the rendered prompt', async () => {
    const user = userEvent.setup();
    const run = await findRun((r) => r.attempts.length > 1);
    renderRun(run.id);
    const timeline = await screen.findByRole('heading', { name: 'Timeline' });
    expect(within(timeline.parentElement!).getAllByRole('listitem').length).toBe(run.timeline.length);
    await user.click(screen.getByRole('tab', { name: /Attempts/ }));
    expect(screen.getByText(/a provider call or webhook can happen more than once/)).toBeTruthy();
    expect(screen.getAllByRole('row')).toHaveLength(run.attempts.length + 1);
    expect(screen.queryByText(/exactly.once/i)).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Input' }));
    expect(screen.getByLabelText('Prompt sent').textContent).toContain('Source material');
  });

  it('shows deliveries with every try', async () => {
    const user = userEvent.setup();
    const run = await findRun((r) => r.deliveries.length > 0);
    renderRun(run.id);
    await user.click(await screen.findByRole('tab', { name: 'Deliveries' }));
    expect(screen.getByText('Delivered')).toBeTruthy();
    expect(screen.getByText(/Try 1, .*HTTP 503/)).toBeTruthy();
    expect(screen.getByText(/same Idempotency-Key on every try/)).toBeTruthy();
  });

  it('marks dead letters', async () => {
    const run = await findRun((r) => r.deadLettered);
    renderRun(run.id);
    expect(await screen.findByText('Dead letter')).toBeTruthy();
    expect(screen.getByText(/All 3 attempts failed/)).toBeTruthy();
  });

  it('cancels a running run and re-runs a finished one', async () => {
    const user = userEvent.setup();
    const running = await findRun((r) => r.status === 'running');
    const view = renderRun(running.id);
    await user.click(await screen.findByRole('button', { name: 'Cancel run' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toMatch(/may still complete \(and be billed\)/);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel run' }));
    expect(await screen.findByText('Stopping the run')).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Stopping…' })).toHaveProperty('disabled', true);
    view.unmount();

    const finished = await findRun((r) => r.status === 'succeeded');
    const second = renderRun(finished.id);
    await user.click(await screen.findByRole('button', { name: 'Run again' }));
    await waitFor(() => expect(second.router.state.location.pathname).not.toBe(`/runs/${finished.id}`));
    expect(await screen.findByText('Run queued again')).toBeTruthy();
  });
});
