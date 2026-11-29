// The workflow builder (P10-08) and run overlay (P10-09) in mock mode.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderRoutes } from '@/test/render';
import { overlaysOf } from '../runs/run-workflow-section';
import { WorkflowBuilderPage } from './workflow-builder-page';

const renderBuilder = (path: string) =>
  renderRoutes(
    [
      { path: '/workflows/:workflowId', element: <WorkflowBuilderPage /> },
      { path: '/runs/:runId', element: <p>Run page</p> },
    ],
    path,
  );

const canvasNode = (id: string) => document.querySelector(`[data-node-id="${id}"]`) as HTMLElement | null;

describe('WorkflowBuilderPage', () => {
  it('draws the graph, edits a step in the side panel, undoes it, and saves a new version', async () => {
    const user = userEvent.setup();
    renderBuilder('/workflows/wf_2');
    expect(await screen.findByRole('heading', { name: 'Ticket escalation' })).toBeTruthy();
    await waitFor(() => expect(canvasNode('urgent')).not.toBeNull());
    // The condition node shows its two exits.
    expect(within(canvasNode('urgent') as HTMLElement).getByText('true')).toBeTruthy();

    // A plain click: jsdom's synthetic mousedown has no `view`, which React Flow's drag handler needs.
    fireEvent.click(within(canvasNode('note') as HTMLElement).getByText('Mark routine'));
    const panel = await screen.findByRole('region', { name: 'Step settings' });
    const name = within(panel).getByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'Mark as routine');
    expect(within(canvasNode('note') as HTMLElement).getByText('Mark as routine')).toBeTruthy();

    // Add a step from the palette, then undo it.
    const palette = await screen.findByRole('list', { name: 'Step types' });
    await user.click(within(palette).getByRole('button', { name: /Delay/ }));
    await waitFor(() => expect(canvasNode('delay_1')).not.toBeNull());
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(canvasNode('delay_1')).toBeNull());

    await user.click(screen.getByRole('button', { name: 'Save version' }));
    expect(await screen.findByText('Saved version 3')).toBeTruthy();
  });

  it('shows problems on the canvas and blocks saving a graph that cannot run', async () => {
    const user = userEvent.setup();
    renderBuilder('/workflows/new');
    expect(await screen.findByRole('heading', { name: 'New workflow' })).toBeTruthy();
    await user.type(
      within(screen.getByRole('region', { name: 'Workflow settings' })).getByRole('textbox', {
        name: 'Name',
      }),
      'Broken',
    );
    const palette = screen.getByRole('list', { name: 'Step types' });
    await user.click(within(palette).getByRole('button', { name: /Prompt/ }));
    // Not connected and no prompt chosen: both reported on the node.
    await waitFor(() =>
      expect(
        within(canvasNode('prompt_1') as HTMLElement).getByText(/needs targetId|cannot be reached/),
      ).toBeTruthy(),
    );
    expect(await screen.findByText(/2 problems to fix/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Create workflow' }));
    expect(await screen.findByText('2 problems to fix before saving')).toBeTruthy();
  });

  it('runs a test with sample input and opens the run', async () => {
    const user = userEvent.setup();
    renderBuilder('/workflows/wf_1');
    await screen.findByRole('heading', { name: 'Daily digest' });
    await user.click(await screen.findByRole('button', { name: 'Test run' }));
    const input = await screen.findByRole('textbox', { name: 'Sample input (JSON)' });
    await user.clear(input);
    await user.type(input, '{{"topic": "tides"}');
    await user.click(screen.getByRole('button', { name: 'Run' }));
    expect(await screen.findByText('Run page')).toBeTruthy();
  });
});

describe('run overlay (P10-09)', () => {
  const step = (
    nodeId: string,
    status: 'succeeded' | 'failed' | 'skipped',
    key = nodeId,
    durationMs: number | null = 100,
  ) => ({
    key,
    nodeId,
    type: 'http',
    label: nodeId,
    status,
    exit: null,
    attempt: 1,
    startedAt: null,
    finishedAt: null,
    durationMs,
    resumeAt: null,
    input: null,
    output: null,
    error: null,
  });

  it('summarises each node, adding up loop iterations and surfacing failures', () => {
    const overlays = overlaysOf([
      step('fetch', 'succeeded'),
      step('enrich', 'succeeded', 'each#0/enrich', 100),
      step('enrich', 'failed', 'each#1/enrich', 50),
      step('note', 'skipped', 'note', null),
    ]);
    expect(overlays.get('fetch')).toEqual({ status: 'succeeded', durationMs: 100, runs: 1 });
    expect(overlays.get('enrich')).toEqual({ status: 'failed', durationMs: 150, runs: 2 });
    expect(overlays.get('note')).toEqual({ status: 'skipped', durationMs: null, runs: 1 });
  });
});
