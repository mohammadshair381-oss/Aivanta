// Browser task editor (P9-11) and the run page's browser sections (P9-10), in mock mode.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { config } from '@/config';
import { createFixtures } from '@/mocks/fixtures';
import { createHandlers } from '@/mocks/handlers';
import { renderRoutes } from '@/test/render';
import { TEST_NOW, server } from '@/test/server';
import { ArtifactGallery, RunSteps } from '../runs/run-browser-sections';
import { BrowserTaskEditorPage } from './browser-task-editor-page';

const renderEditor = (path: string) =>
  renderRoutes(
    [
      { path: '/browser-tasks/new', element: <BrowserTaskEditorPage /> },
      { path: '/browser-tasks/:taskId', element: <BrowserTaskEditorPage /> },
      { path: '/runs/:runId', element: <p>Run page</p> },
    ],
    path,
  );

const stepNames = () =>
  within(screen.getByRole('list', { name: 'Steps' }))
    .getAllByRole('listitem')
    .map((item) => item.textContent ?? '');

describe('BrowserTaskEditorPage', () => {
  it('reorders, adds and removes steps, then saves a new version', async () => {
    const user = userEvent.setup();
    renderEditor('/browser-tasks/bt_1');
    expect(await screen.findByRole('heading', { name: 'Competitor price check' })).toBeTruthy();
    expect(stepNames()[0]).toContain('Wait for the product grid');

    await user.click(await screen.findByRole('button', { name: 'Move step 2 up' }));
    expect(stepNames()[0]).toContain('Read data');
    await user.click(screen.getByRole('button', { name: 'Remove step 4' }));
    expect(stepNames()).toHaveLength(3);

    await user.click(screen.getByRole('combobox', { name: 'Step type' }));
    await user.click(await screen.findByRole('option', { name: 'Click' }));
    await user.click(screen.getByRole('button', { name: /Add step/ }));
    // The new step opens for editing; give it a selector.
    await user.type(await screen.findByRole('textbox', { name: /Selector/ }), '#buy');
    await user.click(screen.getByRole('button', { name: 'Save version' }));
    expect(await screen.findByText('Saved version 2')).toBeTruthy();
  });

  it('saves a step whose retries were chosen from the list (stored as a number)', async () => {
    // Fresh mock data, so this test does not depend on the version saved by the one above.
    server.use(...createHandlers({ apiUrl: config.VITE_API_URL, fixtures: createFixtures(TEST_NOW) }));
    const user = userEvent.setup();
    renderEditor('/browser-tasks/bt_1');
    await user.click(await screen.findByRole('combobox', { name: 'Step type' }));
    await user.click(await screen.findByRole('option', { name: 'Click' }));
    await user.click(screen.getByRole('button', { name: /Add step/ }));
    await user.type(await screen.findByRole('textbox', { name: /Selector/ }), '#buy');
    await user.click(screen.getByRole('combobox', { name: 'Retries' }));
    await user.click(await screen.findByRole('option', { name: '1' }));
    await user.click(screen.getByRole('button', { name: 'Save version' }));
    expect(await screen.findByText('Saved version 2')).toBeTruthy();
    // Toasts outlive a test, so also check the page header, which only this save can change.
    expect(await screen.findByText(/^Version 2, updated/)).toBeTruthy();
    expect(screen.queryByText('Check this step')).toBeNull();
  });

  it('starts a test run up to a chosen step and opens the run', async () => {
    const user = userEvent.setup();
    renderEditor('/browser-tasks/bt_1');
    await screen.findByRole('heading', { name: 'Competitor price check' });
    await user.click(await screen.findByRole('combobox', { name: 'Run' }));
    await user.click(await screen.findByRole('option', { name: 'Up to step 2' }));
    await user.click(screen.getByRole('button', { name: 'Test run' }));
    expect(await screen.findByText('Run page')).toBeTruthy();
  });

  it('checks allowed sites before saving', async () => {
    const user = userEvent.setup();
    renderEditor('/browser-tasks/new');
    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Docs check');
    await user.type(screen.getByRole('textbox', { name: 'Start page' }), 'https://docs.example.com');
    await user.type(screen.getByRole('textbox', { name: /Allowed sites/ }), 'bad_host!');
    await user.click(screen.getByRole('button', { name: 'Create task' }));
    expect(await screen.findByText('"bad_host!" is not a host name')).toBeTruthy();
  });
});

describe('run steps and files (P9-10)', () => {
  const at = new Date().toISOString();
  it('shows the latest attempt with the failing selector, error and screenshot', () => {
    render(
      <RunSteps
        steps={[
          {
            index: 1,
            attempt: 1,
            type: 'goto',
            label: '',
            status: 'failed',
            startedAt: at,
            durationMs: 10,
            detail: null,
            error: 'old',
            selector: null,
            screenshotId: null,
          },
          {
            index: 1,
            attempt: 2,
            type: 'goto',
            label: 'Open',
            status: 'succeeded',
            startedAt: at,
            durationMs: 120,
            detail: null,
            error: null,
            selector: null,
            screenshotId: null,
          },
          {
            index: 2,
            attempt: 2,
            type: 'click',
            label: '',
            status: 'failed',
            startedAt: at,
            durationMs: 5_000,
            detail: null,
            error: 'Timed out',
            selector: 'css=#buy',
            screenshotId: 'a1',
          },
          {
            index: 3,
            attempt: 2,
            type: 'extract',
            label: '',
            status: 'skipped',
            startedAt: at,
            durationMs: 0,
            detail: null,
            error: null,
            selector: null,
            screenshotId: null,
          },
        ]}
      />,
    );
    const items = within(screen.getByRole('list', { name: 'Steps' })).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[1]?.textContent).toContain('css=#buy: Timed out');
    expect(screen.getByRole('img', { name: 'Screenshot of step 2' }).getAttribute('src')).toContain(
      '/api/artifacts/a1',
    );
    expect(screen.queryByText('old')).toBeNull();
  });

  it('lists screenshots and other files', () => {
    render(
      <ArtifactGallery
        artifacts={[
          {
            id: 'a1',
            kind: 'screenshot',
            name: 'Step 2 failed',
            contentType: 'image/png',
            sizeBytes: 2048,
            stepIndex: 2,
            createdAt: at,
          },
          {
            id: 'a2',
            kind: 'html',
            name: 'Step 2 failed (HTML)',
            contentType: 'text/html',
            sizeBytes: 4096,
            stepIndex: 2,
            createdAt: at,
          },
        ]}
      />,
    );
    expect(screen.getByRole('img', { name: 'Step 2 failed' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Step 2 failed (HTML)' }).getAttribute('href')).toContain(
      '/api/artifacts/a2',
    );
  });
});
