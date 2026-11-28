import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DataTable, type DataTableColumn } from './data-table';
import { EmptyState } from './states';

interface Row {
  id: string;
  name: string;
  score: number;
}

const rows: Row[] = Array.from({ length: 23 }, (_, i) => ({
  id: `r${i + 1}`,
  name: `Item ${String(i + 1).padStart(2, '0')}`,
  score: (i * 7) % 23,
}));

const columns: DataTableColumn<Row>[] = [
  { id: 'name', header: 'Name', sortValue: (r) => r.name, cell: (r) => r.name },
  { id: 'score', header: 'Score', sortValue: (r) => r.score, cell: (r) => String(r.score) },
];

function renderTable(props: Partial<Parameters<typeof DataTable<Row>>[0]> = {}) {
  return render(
    <DataTable<Row>
      caption="Items"
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      searchText={(r) => r.name}
      empty={<EmptyState title="Nothing here" />}
      {...props}
    />,
  );
}

const bodyRows = () => within(screen.getAllByRole('rowgroup')[1] as HTMLElement).getAllByRole('row');
const firstCell = () => within(bodyRows()[0] as HTMLElement).getAllByRole('cell')[0]?.textContent;

describe('DataTable', () => {
  it('paginates rows and moves between pages', async () => {
    const user = userEvent.setup();
    renderTable();
    expect(bodyRows()).toHaveLength(10);
    expect(screen.getByText('1–10 of 23')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Previous page' }) as HTMLButtonElement).disabled).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Next page' }));
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    expect(screen.getByText('21–23 of 23')).toBeTruthy();
    expect(bodyRows()).toHaveLength(3);
    expect((screen.getByRole('button', { name: 'Next page' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('filters by search text and resets to the first page', async () => {
    const user = userEvent.setup();
    renderTable();
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    await user.type(screen.getByRole('searchbox', { name: 'Search…' }), 'Item 1');
    expect(bodyRows().map((r) => within(r).getAllByRole('cell')[0]?.textContent)).toEqual([
      'Item 10',
      'Item 11',
      'Item 12',
      'Item 13',
      'Item 14',
      'Item 15',
      'Item 16',
      'Item 17',
      'Item 18',
      'Item 19',
    ]);
    expect(screen.getByText('1–10 of 10')).toBeTruthy();

    await user.clear(screen.getByRole('searchbox'));
    await user.type(screen.getByRole('searchbox'), 'zzz');
    expect(screen.getByText('No results')).toBeTruthy();
  });

  it('sorts by a column and exposes aria-sort', async () => {
    const user = userEvent.setup();
    renderTable({ initialSort: { id: 'name', direction: 'asc' } });
    const nameHeader = screen.getByRole('columnheader', { name: /Name/ });
    expect(nameHeader.getAttribute('aria-sort')).toBe('ascending');
    expect(firstCell()).toBe('Item 01');

    await user.click(within(nameHeader).getByRole('button'));
    expect(nameHeader.getAttribute('aria-sort')).toBe('descending');
    expect(firstCell()).toBe('Item 23');

    const scoreHeader = screen.getByRole('columnheader', { name: /Score/ });
    await user.click(within(scoreHeader).getByRole('button'));
    expect(scoreHeader.getAttribute('aria-sort')).toBe('ascending');
    expect(nameHeader.getAttribute('aria-sort')).toBe('none');
    expect(within(bodyRows()[0] as HTMLElement).getAllByRole('cell')[1]?.textContent).toBe('0');
  });

  it('changes the page size', async () => {
    const user = userEvent.setup();
    renderTable();
    await user.click(screen.getByRole('combobox', { name: 'Rows per page' }));
    await user.click(await screen.findByRole('option', { name: '25 / page' }));
    expect(bodyRows()).toHaveLength(23);
  });

  it('shows the empty state, a loading skeleton, and an error with retry', async () => {
    const user = userEvent.setup();
    const { rerender } = renderTable({ data: [] });
    expect(screen.getByText('Nothing here')).toBeTruthy();

    rerender(
      <DataTable<Row>
        caption="Items"
        columns={columns}
        data={undefined}
        getRowId={(r) => r.id}
        isLoading
        empty={null}
      />,
    );
    expect(screen.getByLabelText('Loading')).toBeTruthy();

    const onRetry = vi.fn();
    rerender(
      <DataTable<Row>
        caption="Items"
        columns={columns}
        data={undefined}
        getRowId={(r) => r.id}
        error={new Error('boom')}
        onRetry={onRetry}
        empty={null}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain('boom');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});
