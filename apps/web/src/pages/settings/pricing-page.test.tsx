import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderRoutes } from '@/test/render';
import { PricingPage } from './pricing-page';

const renderPage = () =>
  renderRoutes([{ path: '/settings/pricing', element: <PricingPage /> }], '/settings/pricing');

describe('PricingPage', () => {
  it('shows the current prices and saves a new entry', async () => {
    const user = userEvent.setup();
    renderPage();
    const model = await screen.findByLabelText('Model for entry 1');
    expect((model as HTMLInputElement).value).toBe('mock-*');

    await user.click(screen.getByRole('button', { name: 'Add price' }));
    await user.type(screen.getByLabelText('Model for entry 2'), 'gpt-x*');
    await user.type(screen.getByLabelText(/Input price for entry 2/), '2.5');
    await user.type(screen.getByLabelText(/Output price for entry 2/), '10');
    await user.click(screen.getByRole('button', { name: 'Save pricing' }));
    expect(await screen.findByText('Pricing saved')).toBeTruthy();
  });

  it('validates prices and required fields', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByLabelText('Model for entry 1');
    // The mock keeps what earlier tests saved, so add after whatever is there.
    const entries = screen.getByRole('list', { name: 'Price entries' });
    const n = within(entries).getAllByRole('listitem').length + 1;
    await user.click(screen.getByRole('button', { name: 'Add price' }));
    await user.type(screen.getByLabelText(new RegExp(`Input price for entry ${n},`)), '-1');
    await user.click(screen.getByRole('button', { name: 'Save pricing' }));
    const added = within(entries).getAllByRole('listitem')[n - 1] as HTMLElement;
    expect(await within(added).findByText('Enter 0–100000')).toBeTruthy();
    expect(within(added).getAllByText('Required')).toHaveLength(2);
  });

  it('rejects duplicate provider and model pairs', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByLabelText('Model for entry 1');
    const entries = screen.getByRole('list', { name: 'Price entries' });
    const n = within(entries).getAllByRole('listitem').length + 1;
    await user.click(screen.getByRole('button', { name: 'Add price' }));
    // The new row defaults to OpenAI; entry 2 from the first test is openai / gpt-x*.
    await user.type(screen.getByLabelText(`Model for entry ${n}`), 'gpt-x*');
    await user.type(screen.getByLabelText(new RegExp(`Input price for entry ${n},`)), '1');
    await user.type(screen.getByLabelText(new RegExp(`Output price for entry ${n},`)), '1');
    await user.click(screen.getByRole('button', { name: 'Save pricing' }));
    expect(await screen.findByText('Duplicate entry')).toBeTruthy();
  });
});
