import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderRoutes } from '@/test/render';
import { AuditPage } from './audit-page';

const renderPage = (path = '/settings/audit') =>
  renderRoutes([{ path: '/settings/audit', element: <AuditPage /> }], path);

afterEach(() => vi.restoreAllMocks());

describe('Audit log page (P11-05)', () => {
  it('pages through events newest first', async () => {
    const user = userEvent.setup();
    const { router } = renderPage();
    const rows = await screen.findAllByRole('row');
    expect(rows.length).toBe(51); // header + 50
    expect(screen.getByText('Page 1 of 2 (64 events)')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(router.state.location.search).toContain('page=2'));
    await waitFor(() => expect(screen.getAllByRole('row').length).toBe(15));
  });

  it('filters by action and resource, keeping the filters in the URL', async () => {
    const user = userEvent.setup();
    const { router } = renderPage();
    await screen.findAllByRole('row');
    await user.click(screen.getByLabelText('Action'));
    await user.click(await screen.findByRole('option', { name: 'Secrets' }));
    await waitFor(() => expect(router.state.location.search).toContain('action=secret.'));
    await waitFor(() => {
      const actions = screen.getAllByText(/^secret\./).map((el) => el.textContent);
      expect(actions.length).toBeGreaterThan(0);
      expect(screen.queryByText('prompt.update')).toBeNull();
    });
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(router.state.location.search).toBe(''));
  });

  it('shows failures and anonymous actors, and exports the filtered events as CSV', async () => {
    const user = userEvent.setup();
    const created: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      created.push(blob as Blob);
      return 'blob:mock';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    renderPage('/settings/audit?action=user.login_failed');
    const row = (await screen.findAllByText('user.login_failed'))[0]?.closest('tr') as HTMLElement;
    expect(within(row).getByText('Anonymous')).toBeTruthy();
    expect(within(row).getByText('failed')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(created).toHaveLength(1));
    const lines = (await created[0]!.text()).trim().split('\r\n');
    expect(lines[0]).toBe('time,actor_email,actor_name,action,outcome,resource,resource_id,ip,details');
    expect(lines.slice(1).every((l) => l.includes('user.login_failed'))).toBe(true);
  });
});
