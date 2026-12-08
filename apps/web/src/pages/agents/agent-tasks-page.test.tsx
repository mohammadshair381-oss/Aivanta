import { type CreateAgentTask, type MeResponse, apiRoutes } from '@aivanta/shared';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { renderRoutes } from '@/test/render';
import { apiUrl, server } from '@/test/server';
import { AgentTasksPage, agentStatusLabel } from './agent-tasks-page';

const renderPage = () =>
  renderRoutes(
    [
      { path: '/agent-tasks', element: <AgentTasksPage /> },
      { path: '/runs/:runId', element: <p>Run page</p> },
    ],
    '/agent-tasks',
  );

describe('AgentTasksPage (ADR-039)', () => {
  it('submits the task with the file check and opens its run', async () => {
    const user = userEvent.setup();
    let sent: CreateAgentTask | null = null;
    server.use(
      http.post(apiUrl(apiRoutes.agentTasks), async ({ request }) => {
        // Read a copy and return nothing: the request falls through to the regular mock handler.
        sent = (await request.clone().json()) as CreateAgentTask;
      }),
    );
    const { router } = renderPage();
    await user.type(await screen.findByLabelText('Instruction'), 'Create a folder named Aivanta-Test');
    await user.type(screen.getByLabelText('File in the workspace'), 'Aivanta-Test/hello.txt');
    await user.type(screen.getByLabelText('Exact text it must contain'), 'Hello from OpenCode!');
    await user.click(screen.getByRole('button', { name: 'Run task' }));

    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/runs\/run_/));
    expect(sent).toEqual({
      instruction: 'Create a folder named Aivanta-Test',
      check: { path: 'Aivanta-Test/hello.txt', content: 'Hello from OpenCode!' },
      timeoutSeconds: 600,
    });
  });

  it('sends no check when no file is named, and refuses paths outside the workspace', async () => {
    const user = userEvent.setup();
    const bodies: unknown[] = [];
    server.use(
      http.post(apiUrl(apiRoutes.agentTasks), async ({ request }) => {
        bodies.push(await request.clone().json());
      }),
    );
    const { router } = renderPage();
    await user.type(await screen.findByLabelText('Instruction'), 'List the files');
    await user.type(screen.getByLabelText('File in the workspace'), '../secrets.txt');
    await user.click(screen.getByRole('button', { name: 'Run task' }));
    expect(await screen.findByText('The path cannot go up a folder (..)')).toBeTruthy();
    expect(bodies).toEqual([]);

    await user.clear(screen.getByLabelText('File in the workspace'));
    await user.click(screen.getByRole('button', { name: 'Run task' }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/runs\//));
    expect(bodies).toEqual([{ instruction: 'List the files', check: null, timeoutSeconds: 600 }]);
  });

  it('shows the form to admins only', async () => {
    server.use(
      http.get(apiUrl(apiRoutes.auth.me), () =>
        HttpResponse.json({
          user: {
            id: 'usr_9',
            name: 'Eve Editor',
            email: 'eve@example.com',
            role: 'editor',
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
    expect(await screen.findByText('Only admins can submit agent tasks.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Run task' })).toBeNull();
  });

  it('says "Completed" for an agent task that succeeded', () => {
    expect(agentStatusLabel('succeeded')).toBe('Completed');
    expect(agentStatusLabel('failed')).toBeUndefined();
  });
});
