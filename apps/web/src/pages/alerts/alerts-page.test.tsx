import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderRoutes } from '@/test/render';
import { AlertsPage } from './alerts-page';

const renderPage = (path = '/alerts') => renderRoutes([{ path: '/alerts', element: <AlertsPage /> }], path);

describe('AlertsPage (P11-03, P11-04)', () => {
  it('lists rules with firing ones first and their last measurement', async () => {
    renderPage();
    const cards = await screen.findAllByRole('listitem');
    expect(within(cards[0] as HTMLElement).getByText('Firing')).toBeTruthy();
    expect(screen.getByText(/failed 3 times in a row/, { selector: 'p' })).toBeTruthy();
    expect(screen.getByText('Off')).toBeTruthy();
  });

  it('creates a failure-rate alert with a channel', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'New alert' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'Too many failures');
    await user.click(within(dialog).getByLabelText('Watch for'));
    await user.click(await screen.findByRole('option', { name: 'Failure rate' }));
    const rate = within(dialog).getByLabelText('Failure rate');
    await user.clear(rate);
    await user.type(rate, '40');
    await user.click(await within(dialog).findByLabelText(/#ops-alerts/));
    await user.click(within(dialog).getByRole('button', { name: 'Create alert' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText('Too many failures')).toBeTruthy();
    expect(screen.getByText(/40% or more of runs fail in 60 min/)).toBeTruthy();
  });

  it('validates the form before saving', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'New alert' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Create alert' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('Name the alert');
  });

  it('sends a channel test only after confirming', async () => {
    const user = userEvent.setup();
    renderPage('/alerts?tab=channels');
    const slack = (await screen.findByText('#ops-alerts (Slack)')).closest('li') as HTMLElement;
    expect(within(slack).getByText(/hooks\.slack\.com/)).toBeTruthy();
    expect(within(slack).queryByText(/XXXX/)).toBeNull();
    await user.click(within(slack).getByRole('button', { name: 'Send test' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm.textContent).toContain('A real message goes to');
    await user.click(within(confirm).getByRole('button', { name: 'Send test' }));
    expect(await screen.findByText('Test queued')).toBeTruthy();
  });

  it('adds a webhook channel and reports invalid URLs', async () => {
    const user = userEvent.setup();
    renderPage('/alerts?tab=channels');
    await user.click(await screen.findByRole('button', { name: 'Add channel' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'Discord');
    await user.type(within(dialog).getByLabelText('Webhook URL'), 'ftp://nope');
    await user.click(within(dialog).getByRole('button', { name: 'Add channel' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('Enter an http(s) URL');
    await user.clear(within(dialog).getByLabelText('Webhook URL'));
    await user.type(within(dialog).getByLabelText('Webhook URL'), 'https://discord.com/api/webhooks/1/x');
    await user.click(within(dialog).getByRole('button', { name: 'Add channel' }));
    expect(await screen.findByText('Discord')).toBeTruthy();
  });
});
