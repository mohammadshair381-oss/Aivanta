import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { MOCK_TOTP_CODE } from '@/mocks/monitoring-fixtures';
import { renderRoutes } from '@/test/render';
import { ApiTokensPage } from './api-tokens-page';
import { SecurityPage } from './security-page';
import { describeDevice } from './security/sessions-card';

describe('Security page (P11-07)', () => {
  it('sets up two-factor sign-in and shows recovery codes once', async () => {
    const user = userEvent.setup();
    renderRoutes([{ path: '/', element: <SecurityPage /> }]);
    await user.click(await screen.findByRole('button', { name: 'Set up two-factor sign-in' }));
    expect((await screen.findByLabelText('Setup key')).textContent).toMatch(/^[A-Z2-7 ]+$/);
    const input = screen.getByLabelText('Enter the 6-digit code it shows');
    await user.type(input, '12');
    await user.click(screen.getByRole('button', { name: 'Turn on' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Enter the 6-digit code from your app');
    await user.clear(input);
    await user.type(input, '000000');
    await user.click(screen.getByRole('button', { name: 'Turn on' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/does not match/);
    await user.clear(input);
    await user.type(input, MOCK_TOTP_CODE);
    await user.click(screen.getByRole('button', { name: 'Turn on' }));
    const codes = await screen.findByRole('region', { name: 'Recovery codes' });
    expect(within(codes).getAllByRole('listitem')).toHaveLength(10);
    await user.click(within(codes).getByRole('button', { name: 'I saved them' }));
    expect(await screen.findByText(/10 recovery codes left/)).toBeTruthy();
  });

  it('lets an admin require two-factor sign-in for everyone', async () => {
    const user = userEvent.setup();
    renderRoutes([{ path: '/', element: <SecurityPage /> }]);
    const toggle = await screen.findByRole('switch', { name: 'Require for every member' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    await user.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    await user.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
  });

  it('lists sessions and signs out the others', async () => {
    const user = userEvent.setup();
    renderRoutes([{ path: '/', element: <SecurityPage /> }]);
    expect(await screen.findByText('This device')).toBeTruthy();
    expect(screen.getByText('Safari on iOS')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Sign out everywhere else' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Sign out others' }),
    );
    await waitFor(() => expect(screen.queryByText('Safari on iOS')).toBeNull());
  });

  it('names devices from their user agent', () => {
    expect(describeDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/142.0')).toEqual({
      label: 'Chrome on Windows',
      kind: 'desktop',
    });
    expect(describeDevice('curl/8.9.1')).toEqual({ label: 'curl', kind: 'cli' });
    expect(describeDevice(null).label).toBe('Unknown device');
  });
});

describe('API tokens page (P11-06)', () => {
  it('shows a new token once and revokes tokens', async () => {
    const user = userEvent.setup();
    renderRoutes([{ path: '/', element: <ApiTokensPage /> }]);
    expect(await screen.findByText('CI pipeline')).toBeTruthy();
    expect(screen.getByText('Revoked')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Create token' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'Nightly export');
    await user.click(within(dialog).getByLabelText(/^Write/));
    await user.click(within(dialog).getByRole('button', { name: 'Create token' }));
    const token = (await within(dialog).findByLabelText('New API token')) as HTMLInputElement;
    expect(token.value).toMatch(/^tx_pat_[0-9a-f]{48}$/);
    await user.click(within(dialog).getByRole('button', { name: 'Done' }));
    const row = (await screen.findByText('Nightly export')).closest('li') as HTMLElement;
    expect(within(row).getByText('read + write')).toBeTruthy();
    expect(screen.queryByDisplayValue(token.value)).toBeNull();

    await user.click(within(row).getByRole('button', { name: 'Revoke' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Revoke token' }),
    );
    await waitFor(() => expect(within(row).getByText('Revoked')).toBeTruthy());
  });
});
