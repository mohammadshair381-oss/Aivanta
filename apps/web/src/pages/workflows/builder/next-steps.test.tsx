import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import type { WorkflowEdgeDto, WorkflowNodeDto } from './graph-model';
import { NextSteps } from './next-steps';

const node = (
  id: string,
  type: WorkflowNodeDto['type'],
  config: Record<string, unknown> = {},
): WorkflowNodeDto =>
  ({
    id,
    type,
    label: id,
    config,
    position: { x: 0, y: 0 },
    retries: 0,
    timeoutSeconds: null,
    continueOnError: false,
  }) as WorkflowNodeDto;

const NODES = [
  node('start', 'start'),
  node('check', 'condition'),
  node('fetch', 'http'),
  node('done', 'end'),
];

function Harness({ selected, initial = [] }: { selected: string; initial?: WorkflowEdgeDto[] }) {
  const [edges, setEdges] = useState<WorkflowEdgeDto[]>(initial);
  return (
    <>
      <NextSteps
        node={NODES.find((n) => n.id === selected) as WorkflowNodeDto}
        nodes={NODES}
        edges={edges}
        onChange={setEdges}
        readOnly={false}
      />
      <output data-testid="edges">{edges.map((e) => e.id).join(' ')}</output>
    </>
  );
}

describe('NextSteps: connecting steps without a mouse (P12-11)', () => {
  it('connects a step after another, and its exits to next steps, by keyboard', async () => {
    const user = userEvent.setup();
    render(<Harness selected="check" />);
    expect(screen.getByText('Nothing yet: this step never runs.')).toBeTruthy();

    // "Comes after": Start → this condition.
    screen.getByRole('combobox', { name: 'Add a step before this one' }).focus();
    await user.keyboard('{Enter}');
    await user.keyboard('{Enter}'); // the first option (Start) is highlighted on open
    expect(screen.getByTestId('edges').textContent).toBe('start:next->check');

    // The condition's "true" exit goes to fetch.
    screen.getByRole('combobox', { name: 'Add a next step (true)' }).focus();
    await user.keyboard('{Enter}');
    await user.click(await screen.findByRole('option', { name: 'fetch' }));
    expect(screen.getByTestId('edges').textContent).toBe('start:next->check check:true->fetch');

    await user.click(screen.getByRole('button', { name: 'Remove: fetch' }));
    expect(screen.getByTestId('edges').textContent).toBe('start:next->check');
  });

  it('offers the error exit only for steps that can fail, and nothing before Start', () => {
    const { unmount } = render(<Harness selected="fetch" />);
    expect(screen.getByRole('combobox', { name: 'Add a next step (error)' })).toBeTruthy();
    unmount();
    render(<Harness selected="start" />);
    expect(screen.queryByRole('combobox', { name: 'Add a step before this one' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: /\(error\)/ })).toBeNull();
  });
});
