import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noRows, type RowSelection } from '@/web/lib/row-selection';
import { type DataColumn, DataTable, type DataTableProps } from './data-table';

interface Row {
  id: string;
  payee: string;
  amount: number | null;
  parts?: Row[];
}

const rows: Row[] = [
  { id: 'a', payee: 'Corner Bakery', amount: -12 },
  { id: 'b', payee: 'Alder Rent', amount: -900 },
  { id: 'c', payee: 'Bright Payroll', amount: 2400 },
  { id: 'd', payee: 'Dockside Fuel', amount: null },
];

const columns: DataColumn<Row>[] = [
  { id: 'payee', header: 'Payee', value: (row) => row.payee, hideable: false },
  { id: 'amount', header: 'Amount', value: (row) => row.amount, numeric: true },
  { id: 'note', header: 'Note', cell: () => 'none', defaultHidden: true },
];

const defaults: DataTableProps<Row> = {
  label: 'Transactions',
  rows,
  columns,
  getRowId: (row) => row.id,
  getRowLabel: (row) => row.payee,
};

const show = (props: Partial<DataTableProps<Row>> = {}) =>
  render(<DataTable {...defaults} {...props} />);

type HarnessProps = Partial<DataTableProps<Row>> & {
  matchingCount?: number;
  report: (selection: RowSelection) => void;
};

function Harness({ matchingCount, report, ...props }: HarnessProps) {
  const [value, setValue] = useState<RowSelection>(noRows);
  report(value);
  return (
    <DataTable {...defaults} {...props} selection={{ value, onChange: setValue, matchingCount }} />
  );
}

/** Renders with selection held in state, and returns a reader for the latest one. */
function showSelectable(props: Partial<DataTableProps<Row>> = {}, matchingCount?: number) {
  let latest: RowSelection = noRows;
  const report = (selection: RowSelection) => {
    latest = selection;
  };
  render(<Harness {...props} matchingCount={matchingCount} report={report} />);
  return () => latest;
}

const grid = () => screen.getByRole('grid');
const payees = () =>
  screen
    .getAllByRole('row')
    .filter((row) => row.hasAttribute('data-row'))
    .map((row) => row.getAttribute('data-row'));
const press = (key: string, init = {}) => fireEvent.keyDown(grid(), { key, ...init });
const box = (name: string) => screen.getByRole('checkbox', { name });

beforeEach(() => {
  localStorage.clear();
  // happy-dom does no layout, and the virtualizer draws nothing in a box without height.
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('sorting', () => {
  const sortBy = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

  it('sorts text upwards first and figures largest first, with blanks last either way', () => {
    show();
    expect(payees()).toEqual(['a', 'b', 'c', 'd']);
    sortBy('Payee');
    expect(payees()).toEqual(['b', 'c', 'a', 'd']);
    sortBy('Amount');
    expect(payees()).toEqual(['c', 'a', 'b', 'd']);
    expect(screen.getByRole('columnheader', { name: 'Amount' }).getAttribute('aria-sort')).toBe(
      'descending',
    );
    sortBy('Amount');
    expect(payees()).toEqual(['b', 'a', 'c', 'd']);
  });

  it('leaves the order to the caller when the sort is controlled and manual', () => {
    const onSortChange = vi.fn();
    show({ sort: { id: 'payee', desc: false }, onSortChange, manualSort: true });
    expect(payees()).toEqual(['a', 'b', 'c', 'd']);
    sortBy('Payee');
    expect(onSortChange).toHaveBeenCalledWith({ id: 'payee', desc: true });
    expect(payees()).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('selection', () => {
  it('selects a shift-clicked range in the order shown', () => {
    const selection = showSelectable({ defaultSort: { id: 'payee', desc: false } });
    fireEvent.click(box('Select Alder Rent'));
    fireEvent.click(box('Select Corner Bakery'), { shiftKey: true });
    expect(selection()).toEqual({ kind: 'rows', ids: new Set(['b', 'c', 'a']) });
  });

  it('offers every matching row once the loaded ones are selected', () => {
    const selection = showSelectable({}, 5000);
    fireEvent.click(box('Select all loaded rows'));
    fireEvent.click(screen.getByRole('button', { name: 'Select all 5,000 matching rows' }));
    expect(selection()).toEqual({ kind: 'matching', except: new Set() });
    fireEvent.click(box('Select Alder Rent'));
    expect(screen.getByText('4,999 rows selected')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(selection()).toEqual(noRows);
  });

  it('does not activate the row when its checkbox is clicked', () => {
    const onRowActivate = vi.fn();
    showSelectable({ onRowActivate });
    fireEvent.click(box('Select Alder Rent'));
    expect(onRowActivate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Alder Rent'));
    expect(onRowActivate).toHaveBeenCalledWith(rows[1]);
  });
});

describe('keyboard', () => {
  it('moves with the arrows, selects with space, extends with shift and opens with enter', () => {
    const onRowActivate = vi.fn();
    const selection = showSelectable({ onRowActivate });
    fireEvent.focus(grid());
    press('ArrowDown');
    press(' ');
    expect(selection()).toEqual({ kind: 'rows', ids: new Set(['b']) });
    press('ArrowDown');
    press('ArrowDown');
    press('ArrowDown');
    press(' ', { shiftKey: true });
    expect(selection()).toEqual({ kind: 'rows', ids: new Set(['b', 'c', 'd']) });
    press('Home');
    press('Enter');
    expect(onRowActivate).toHaveBeenCalledWith(rows[0]);
    const active = document.getElementById(grid().getAttribute('aria-activedescendant') ?? '');
    expect(active?.dataset.row).toBe('a');
  });

  it('leaves keys pressed inside a cell to that cell', () => {
    const onRowActivate = vi.fn();
    show({
      onRowActivate,
      columns: [{ id: 'edit', header: 'Edit', cell: () => <input aria-label="Edit" /> }],
    });
    fireEvent.keyDown(screen.getAllByRole('textbox')[0] as HTMLElement, { key: 'Enter' });
    expect(onRowActivate).not.toHaveBeenCalled();
  });
});

describe('columns', () => {
  it('hides and shows columns, and remembers the choice', async () => {
    const view = show({ columnsKey: 'test' });
    expect(screen.queryByRole('columnheader', { name: 'Note' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Columns' }));
    const chooser = await screen.findByRole('group', { name: 'Columns shown' });
    expect(within(chooser).queryByText('Payee')).toBeNull();
    fireEvent.click(within(chooser).getByText('Note'));
    fireEvent.click(within(chooser).getByText('Amount'));
    view.unmount();

    show({ columnsKey: 'test' });
    expect(screen.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
      'Payee',
      'Note',
    ]);
  });

  it('falls back to the default columns when the stored choice is unreadable', () => {
    localStorage.setItem('openfin.columns.test', '{oops');
    show({ columnsKey: 'test' });
    expect(screen.getAllByRole('columnheader')).toHaveLength(2);
  });
});

describe('rows', () => {
  it('gathers rows under their section, with a pinned section first', () => {
    show({
      defaultSort: { id: 'payee', desc: false },
      getSection: ({ amount }) =>
        amount === null
          ? { key: 'pending', label: 'Pending', pinned: true }
          : { key: amount > 0 ? 'in' : 'out', label: amount > 0 ? 'In' : 'Out' },
    });
    const order = screen.getAllByRole('row').map((row) => row.dataset.row ?? row.textContent);
    expect(order).toEqual(['PayeeAmount', 'Pending', 'd', 'Out', 'b', 'a', 'In', 'c']);
  });

  it('opens and closes the parts of a row, which cannot be selected on their own', () => {
    const parts = [{ id: 'a1', payee: 'Bread', amount: -7 }];
    showSelectable({
      rows: [{ ...rows[0], parts } as Row, ...rows.slice(1)],
      getSubRows: (row) => row.parts,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Show parts of Corner Bakery' }));
    expect(payees()).toEqual(['a', 'a1', 'b', 'c', 'd']);
    expect(screen.queryByRole('checkbox', { name: 'Select Bread' })).toBeNull();
    fireEvent.focus(screen.getByRole('treegrid'));
    fireEvent.keyDown(screen.getByRole('treegrid'), { key: 'ArrowLeft' });
    expect(payees()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('asks for more rows near the end, once per batch', () => {
    const onEndReached = vi.fn();
    const view = show({ onEndReached, more: 'idle' });
    expect(onEndReached).toHaveBeenCalledOnce();
    view.rerender(<DataTable {...defaults} onEndReached={onEndReached} more="loading" />);
    view.rerender(<DataTable {...defaults} onEndReached={onEndReached} more="error" />);
    expect(onEndReached).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onEndReached).toHaveBeenCalledTimes(2);
  });

  it('draws only the rows in view', () => {
    const many = Array.from({ length: 5000 }, (_, i) => ({
      id: `${i}`,
      payee: `P${i}`,
      amount: i,
    }));
    show({ rows: many });
    expect(payees()[0]).toBe('0');
    expect(payees().length).toBeLessThan(60);
    expect(grid().getAttribute('aria-rowcount')).toBe('5001');
  });
});
