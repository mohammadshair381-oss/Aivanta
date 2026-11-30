import { apiRoutes, type MeResponse } from '@triggerx/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { apiUrl, server } from '@/test/server';
import { renderRoutes } from '@/test/render';
import { ProvidersPage } from './providers-page';

const renderPage = () => renderRoutes([{ path: '/providers', element: <ProvidersPage /> }], '/providers');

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

describe('ProvidersPage', () => {
  it('connects a provider and only shows the masked key', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Connect provider' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Connection name'), 'OpenAI staging');
    await user.type(within(dialog).getByLabelText('API key'), 'sk-staging-key-abcdef9876');
    await user.click(within(dialog).getByRole('button', { name: 'Connect' }));
    const row = (await screen.findByText('OpenAI staging')).closest('tr') as HTMLElement;
    expect(within(row).getByText('sk-…9876')).toBeTruthy();
    expect(document.body.textContent).not.toContain('sk-staging-key-abcdef9876');
  });

  it('validates provider-specific fields before submitting', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Connect provider' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Connection name'), 'No key');
    await user.click(within(dialog).getByRole('button', { name: 'Connect' }));
    expect(await within(dialog).findByText('API key is required for this provider')).toBeTruthy();
    const temperature = within(dialog).getByLabelText('Temperature');
    await user.type(temperature, '3');
    await user.click(within(dialog).getByRole('button', { name: 'Connect' }));
    expect(await within(dialog).findByText(/Temperature must be a number from 0 to 2/)).toBeTruthy();
  });

  it('edits a connection without sending the stored key back', async () => {
    const user = userEvent.setup();
    const bodies = captureBodies('PATCH', '/api/providers/prov_1');
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Edit OpenAI production' }));
    const dialog = await screen.findByRole('dialog');
    const key = within(dialog).getByLabelText('Replace API key');
    expect(key.getAttribute('placeholder')).toBe('Leave blank to keep sk-…4f2a');
    const name = within(dialog).getByLabelText('Connection name');
    await user.clear(name);
    await user.type(name, 'OpenAI prod');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Saved "OpenAI prod"')).toBeTruthy();
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ name: 'OpenAI prod', defaultModel: 'gpt-4.1' });
    expect(bodies[0]).not.toHaveProperty('apiKey');
  });

  it('reports a failed connection test with the normalized category', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Test Gemini' }));
    expect(await screen.findByText('Gemini: Authentication failed')).toBeTruthy();
  });

  it('reports a successful connection test with latency and models', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Test Anthropic' }));
    expect(await screen.findByText('Anthropic: Connection works')).toBeTruthy();
    expect(await screen.findByText(/Responded in 240 ms · 3 models/)).toBeTruthy();
  });

  it('hides editing controls from viewers', async () => {
    server.use(
      http.get(apiUrl(apiRoutes.auth.me), () =>
        HttpResponse.json({
          user: {
            id: 'usr_9',
            name: 'Val Viewer',
            email: 'val@example.com',
            role: 'viewer',
            status: 'active',
            timezone: 'UTC',
            createdAt: '2026-01-01T00:00:00.000Z',
            lastLoginAt: null,
          },
          workspace: { id: 'ws_default', name: 'Acme Automation' },
          csrfToken: 'mock-csrf-token-0000000000',
          security: { mfaPending: false, twoFactorEnabled: false, twoFactorSetupRequired: false },
        } satisfies MeResponse),
      ),
    );
    renderPage();
    // Fixtures are shared by this file's tests; Anthropic is never renamed by them.
    expect((await screen.findAllByText('Anthropic')).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Connect provider' })).toBeNull());
    expect(screen.queryByRole('button', { name: /^Edit / })).toBeNull();
    expect(screen.queryByText('Private network endpoints')).toBeNull();
  });
});
