import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noRows, type RowSelection } from '@/web/lib/row-selection';
import { itemsWalked } from '@/web/lib/testing';
import {
  type DataColumn,
  DataTable,
  type DataTableHandle,
  type DataTableProps,
} from './data-table';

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

const many: Row[] = Array.from({ length: 500 }, (_, index) => ({
  id: `r${index}`,
  payee: `P${index}`,
  amount: index,
}));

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
  vi.unstubAllGlobals();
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
    expect(screen.getByText('All matching rows selected, except 1')).toBeTruthy();
    // The header box goes from "some" to everything the query finds, not to the loaded rows.
    fireEvent.click(box('Select all loaded rows'));
    expect(selection()).toEqual({ kind: 'matching', except: new Set() });
    expect(screen.getByText('All 5,000 matching rows selected')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(selection()).toEqual(noRows);
  });

  it('selects the query itself from the header box when all of its rows are here', () => {
    const selection = showSelectable({}, rows.length);
    fireEvent.click(box('Select all loaded rows'));
    expect(selection()).toEqual({ kind: 'matching', except: new Set() });
    expect(screen.getByText('All 4 matching rows selected')).toBeTruthy();
    fireEvent.click(box('Select all loaded rows'));
    expect(selection()).toEqual(noRows);
  });

  it('says it in the singular when the query finds one row', () => {
    showSelectable({ rows: rows.slice(0, 1) }, 1);
    fireEvent.click(box('Select all loaded rows'));
    expect(screen.getByText('The matching row is selected')).toBeTruthy();
  });

  it('selects only rows from the header box while nobody knows how many there are', () => {
    const selection = showSelectable();
    fireEvent.click(box('Select all loaded rows'));
    expect(selection()).toEqual({ kind: 'rows', ids: new Set(['a', 'b', 'c', 'd']) });
  });

  it('takes the focus back when the bar that had it goes, but not from elsewhere', () => {
    showSelectable({ toolbar: <input aria-label="Search" /> });
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(box('Select Alder Rent'));
    const clear = screen.getByRole('button', { name: 'Clear selection' });
    clear.focus();
    fireEvent.click(clear);
    expect(document.activeElement).toBe(grid());
    fireEvent.click(box('Select Alder Rent'));
    screen.getByLabelText('Search').focus();
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(document.activeElement).toBe(screen.getByLabelText('Search'));
  });

  it.each([
    ['the first action', true],
    ['the words', false],
  ])('gives the focus to %s of an empty list once its last rows are gone', (_, hasAction) => {
    const table = (left: readonly Row[], value: RowSelection) => (
      <DataTable
        {...defaults}
        rows={left}
        toolbar={<input aria-label="Search" />}
        empty={<p>Nothing left {hasAction && <button type="button">Add one</button>}</p>}
        selection={{ value, onChange: vi.fn(), actions: <button type="button">Delete</button> }}
      />
    );
    const selected: RowSelection = { kind: 'rows', ids: new Set(rows.map(({ id }) => id)) };
    const { rerender } = render(table(rows, selected));
    screen.getByRole('button', { name: 'Delete' }).focus();
    rerender(table([], noRows));
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toBe(hasAction ? 'Add one' : 'Nothing left ');
    // Not from elsewhere, nor for a list that was empty from the start.
    rerender(table(rows, selected));
    screen.getByLabelText('Search').focus();
    rerender(table([], noRows));
    expect(document.activeElement).toBe(screen.getByLabelText('Search'));
    cleanup();
    render(table([], noRows));
    expect(document.activeElement).toBe(document.body);
  });

  it('starts a new range after the selection was cleared', () => {
    const selection = showSelectable();
    fireEvent.click(box('Select Corner Bakery'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    fireEvent.click(box('Select Bright Payroll'), { shiftKey: true });
    expect(selection()).toEqual({ kind: 'rows', ids: new Set(['c']) });
  });

  it('forgets where a range started once the selection is cleared or replaced', () => {
    const selection = showSelectable();
    fireEvent.click(box('Select Corner Bakery'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    fireEvent.click(box('Select all loaded rows'));
    fireEvent.click(box('Select Bright Payroll'), { shiftKey: true });
    expect(selection()).toEqual({ kind: 'rows', ids: new Set(['a', 'b', 'd']) });
  });

  it('forgets it as well when the selection is replaced from the header box', () => {
    const selection = showSelectable();
    fireEvent.click(box('Select Corner Bakery'));
    fireEvent.click(box('Select all loaded rows'));
    fireEvent.click(box('Select Bright Payroll'), { shiftKey: true });
    expect(selection()).toEqual({ kind: 'rows', ids: new Set(['a', 'b', 'd']) });
  });

  it('offers no actions when every row there is has been unticked', () => {
    const value: RowSelection = { kind: 'matching', except: new Set(['a', 'b', 'c', 'd']) };
    const selection = { value, onChange: vi.fn(), actions: <button type="button">Delete</button> };
    const deletes = () => screen.queryAllByRole('button', { name: 'Delete' }).length;
    const view = show({ selection });
    expect(deletes()).toBe(0);
    view.rerender(<DataTable {...defaults} selection={selection} more="idle" />);
    expect(deletes()).toBe(1);
    view.rerender(<DataTable {...defaults} selection={{ ...selection, matchingCount: 9 }} />);
    expect(deletes()).toBe(1);
    const some: RowSelection = { kind: 'matching', except: new Set(['a']) };
    view.rerender(<DataTable {...defaults} selection={{ ...selection, value: some }} />);
    expect(deletes()).toBe(1);
  });

  it('says how many selected rows are no longer in the list', () => {
    const value: RowSelection = { kind: 'rows', ids: new Set(['a', 'gone']) };
    show({ selection: { value, onChange: vi.fn() } });
    expect(screen.getByText('2 rows selected, 1 not shown')).toBeTruthy();
  });

  it('leaves clicks on controls in a cell to them', () => {
    const onRowActivate = vi.fn();
    const roles = ['switch', 'radio', 'button', 'combobox'];
    const cell = () => roles.map((role) => <span key={role} role={role} />);
    show({ rows: rows.slice(0, 1), onRowActivate, columns: [{ id: 'x', header: 'X', cell }] });
    for (const role of roles) fireEvent.click(screen.getByRole(role));
    expect(onRowActivate).not.toHaveBeenCalled();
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

  it('presses the control of the active row that names the key', () => {
    const onPress = vi.fn();
    const button = (row: Row) => (
      <button type="button" aria-keyshortcuts="T" onClick={() => onPress(row.id)}>
        Tags
      </button>
    );
    show({ columns: [...columns, { id: 'tags', header: 'Tags', cell: button }] });
    fireEvent.focus(grid());
    press('ArrowDown');
    press('t');
    expect(onPress.mock.calls).toEqual([['b']]);
    press('t', { metaKey: true });
    press('x');
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('says which keys it takes', () => {
    const help = () => {
      const id = grid().getAttribute('aria-describedby') ?? '';
      return document.getElementById(id)?.textContent;
    };
    const { unmount } = show();
    expect(help()).toBe('Arrow keys move between the rows.');
    unmount();
    const selection = { value: noRows, onChange: vi.fn() };
    show({ selection, onRowActivate: vi.fn(), keyHelp: 'T changes the tags.' });
    expect(help()).toBe(
      'Arrow keys move between the rows. Space selects a row. Enter opens it. T changes the tags.',
    );
  });

  it('says which keys the cards take, which may be others', () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    show({ renderCard: () => 'Card', keyHelp: 'T changes the tags.', cardKeyHelp: 'O opens it.' });
    const id = grid().getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(id)?.textContent).toBe(
      'Arrow keys move between the rows. O opens it.',
    );
  });

  it('finds a new active row when the last one has left the list', () => {
    const view = show();
    fireEvent.click(screen.getByText('Alder Rent'));
    view.rerender(<DataTable {...defaults} rows={rows.slice(2)} />);
    expect(grid().getAttribute('aria-activedescendant')).toBeNull();
    fireEvent.focus(grid());
    const active = document.getElementById(grid().getAttribute('aria-activedescendant') ?? '');
    expect(active?.dataset.row).toBe('c');
  });

  const activeRow = () =>
    document.getElementById(grid().getAttribute('aria-activedescendant') ?? '')?.dataset.row;
  const frame = () => grid().parentElement as HTMLElement;

  it('goes on from the rows in view when the active one leaves the list', () => {
    const view = show({ rows: many });
    frame().scrollTop = 9000;
    fireEvent.scroll(frame());
    fireEvent.click(screen.getByText('P228'));
    const without = many.filter(({ id }) => id !== 'r228');
    for (const key of ['ArrowDown', 'ArrowUp', 'PageDown', ' ']) {
      view.rerender(<DataTable {...defaults} rows={many} />);
      fireEvent.click(screen.getByText('P228'));
      view.rerender(<DataTable {...defaults} rows={without} />);
      press(key);
      expect(activeRow()).toBe('r225');
      expect(frame().scrollTop).toBe(9000);
    }
  });

  it('keeps its active row while a popup from a cell has a table of its own', () => {
    const inner = <DataTable {...defaults} label="Inner" rows={[{ ...rows[0], id: 'z' } as Row]} />;
    const popup = (row: Row) => row.id === 'b' && createPortal(inner, document.body);
    show({ columns: [...columns, { id: 'popup', header: 'Popup', cell: popup }] });
    const outer = screen.getByRole('grid', { name: 'Transactions' });
    const activeOf = (table: HTMLElement) =>
      document.getElementById(table.getAttribute('aria-activedescendant') ?? '')?.dataset.row;
    fireEvent.focus(outer);
    fireEvent.keyDown(outer, { key: 'ArrowDown' });
    expect(activeOf(outer)).toBe('b');
    const row = screen.getByRole('grid', { name: 'Inner' }).querySelector('[data-row]');
    fireEvent.focus(row as HTMLElement);
    expect(activeOf(outer)).toBe('b');
  });

  it('goes on from the row whose control had the focus', () => {
    show({
      rows: many,
      columns: [
        ...columns,
        {
          id: 'edit',
          header: 'Edit',
          cell: (row) => <button type="button">Edit {row.payee}</button>,
        },
      ],
    });
    fireEvent.focus(grid());
    fireEvent.focus(screen.getByRole('button', { name: 'Edit P7' }));
    fireEvent.focus(grid());
    expect(activeRow()).toBe('r7');
    press('ArrowDown');
    expect(activeRow()).toBe('r8');
  });

  it('goes to a row that the page names, drawn or not', () => {
    const table = createRef<DataTableHandle>();
    show({ rows: many, ref: table });
    const scrollTo = vi.spyOn(frame(), 'scrollTo');
    act(() => table.current?.showRow('r5'));
    expect(activeRow()).toBe('r5');
    act(() => table.current?.showRow('gone'));
    expect(activeRow(), 'there is no such row').toBe('r5');
    act(() => table.current?.showRow('r300'));
    expect(scrollTo).toHaveBeenCalled();
    frame().scrollTop = 300 * 40;
    fireEvent.scroll(frame());
    fireEvent.focus(grid());
    expect(activeRow()).toBe('r300');
  });

  it('scrolls the page as well when the frame is as tall as its rows', () => {
    const shown = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    show({ className: 'max-h-none' });
    fireEvent.focus(grid());
    expect(shown, 'the focus alone moves nothing').not.toHaveBeenCalled();
    press('ArrowDown');
    expect(shown.mock.contexts).toEqual([screen.getByText('Alder Rent').closest('tr')]);
    expect(shown).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('scrolls the page to a row that was not drawn yet', async () => {
    const shown = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    show({ rows: many });
    fireEvent.focus(grid());
    press('End');
    expect(shown, 'there is no such row yet').not.toHaveBeenCalled();
    // Without a layout the frame has nowhere to scroll by itself.
    frame().scrollTop = many.length * 40;
    fireEvent.scroll(frame());
    const last = (await screen.findByText(`P${many.length - 1}`)).closest('tr');
    expect(shown.mock.contexts).toEqual([last]);
  });

  it('does not act on a row outside the window', () => {
    const shown = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    const selection = showSelectable();
    fireEvent.click(screen.getByText('Alder Rent'));
    const row = screen.getByText('Alder Rent').closest('tr') as HTMLElement;
    const place = vi.spyOn(row, 'getBoundingClientRect');
    for (const top of [-40, window.innerHeight]) {
      place.mockReturnValue(new DOMRect(0, top, 300, 40));
      press(' ');
      expect(selection()).toEqual(noRows);
      expect(shown.mock.contexts.at(-1)).toBe(row);
    }
    // Under the bar at the top, whose height the row gives as its scroll margin.
    row.style.scrollMarginTop = '56px';
    place.mockReturnValue(new DOMRect(0, 10, 300, 40));
    press(' ');
    expect(selection()).toEqual(noRows);
    place.mockReturnValue(new DOMRect(0, 60, 300, 40));
    press(' ');
    expect(selection()).toEqual({ kind: 'rows', ids: new Set(['b']) });
  });

  it.each([
    ['both bars, which stick together', 110, 0],
    ['the bar of the selection alone, as on a phone', 0, 90],
  ])('does not act on a row under %s', (_, both, selectionBar) => {
    const shown = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    const selection = showSelectable({ footer: 'Totals' });
    fireEvent.click(box('Select Corner Bakery'));
    const before = selection();
    fireEvent.click(screen.getByText('Alder Rent'));
    const row = screen.getByText('Alder Rent').closest('tr') as HTMLElement;
    const bar = document.querySelector('[data-bottom-bar]') as HTMLElement;
    const sized = (height: number) => new DOMRect(0, 0, 300, height);
    vi.spyOn(bar.parentElement as HTMLElement, 'getBoundingClientRect').mockReturnValue(
      sized(both),
    );
    vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue(sized(selectionBar));
    const place = vi.spyOn(row, 'getBoundingClientRect');
    const covered = both + selectionBar;
    place.mockReturnValue(new DOMRect(0, window.innerHeight - covered, 300, 40));
    press(' ');
    expect(selection()).toEqual(before);
    expect(shown.mock.contexts.at(-1)).toBe(row);
    expect(row.style.scrollMarginBottom).toBe(`${covered}px`);
    place.mockReturnValue(new DOMRect(0, window.innerHeight - covered - 40, 300, 40));
    press(' ');
    expect(selection()).not.toEqual(before);
  });

  it('does not act on a row that has just been scrolled out of view', () => {
    const selection = showSelectable({ rows: many });
    fireEvent.click(screen.getByText('P0'));
    // The browser reports a scroll a moment after it happened.
    frame().scrollTop = 9000;
    press(' ');
    expect(selection()).toEqual(noRows);
  });

  it('does not act on a row hidden behind the totals', () => {
    const withTotals = columns.map((column) => ({ ...column, footer: 'Total' }));
    const selection = showSelectable({ rows: many, columns: withTotals });
    fireEvent.click(screen.getByText('P14'));
    press(' ');
    expect(selection()).toEqual(noRows);
    cleanup();
    const plain = showSelectable({ rows: many });
    fireEvent.click(screen.getByText('P14'));
    press(' ');
    expect(plain()).toEqual({ kind: 'rows', ids: new Set(['r14']) });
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

  it('reads the stored choice again for another key', () => {
    localStorage.setItem('openfin.columns.other', '{"note":true}');
    const view = show({ columnsKey: 'test' });
    view.rerender(<DataTable {...defaults} columnsKey="other" />);
    expect(screen.getByRole('columnheader', { name: 'Note' })).toBeTruthy();
  });

  it('sorts by the new values when a column changes and the rows do not', () => {
    const lengthOf = (row: Row) => row.payee.length;
    const view = show({ defaultSort: { id: 'payee', desc: false } });
    expect(payees()).toEqual(['b', 'c', 'a', 'd']);
    view.rerender(
      <DataTable {...defaults} columns={[{ id: 'payee', header: 'Payee', value: lengthOf }]} />,
    );
    expect(payees()).toEqual(['b', 'a', 'd', 'c']);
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

  it('keeps rows open when more of them arrive', async () => {
    const parts = [{ id: 'a1', payee: 'Bread', amount: -7 }];
    const first = [{ ...rows[0], parts } as Row];
    const props = { ...defaults, getSubRows: (row: Row) => row.parts };
    const view = render(<DataTable {...props} rows={first} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show parts of Corner Bakery' }));
    view.rerender(<DataTable {...props} rows={[...first, ...rows.slice(1)]} />);
    // The table library closes them a moment later unless told not to.
    await act(async () => {});
    expect(payees()).toEqual(['a', 'a1', 'b', 'c', 'd']);
  });

  it('indents each level further than the one above', () => {
    const bottom = { id: 'a2', payee: 'Rye', amount: -3 };
    const middle = { id: 'a1', payee: 'Bread', amount: -7, parts: [bottom] };
    show({ rows: [{ ...rows[0], parts: [middle] } as Row], getSubRows: (row) => row.parts });
    fireEvent.click(screen.getByRole('button', { name: 'Show parts of Corner Bakery' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show parts of Bread' }));
    const indent = (name: string) =>
      Number.parseInt(screen.getByText(name).closest('td')?.style.paddingLeft ?? '', 10);
    expect(indent('Bread')).toBeGreaterThan(indent('Corner Bakery'));
    expect(indent('Rye')).toBeGreaterThan(indent('Bread'));
  });

  it('replaces the table while loading, and when there is nothing in it', () => {
    const view = show({ loading: true, rows: [] });
    expect(screen.getByRole('status').textContent).toBe('Loading transactions');
    expect(screen.queryByRole('grid')).toBeNull();
    view.rerender(<DataTable {...defaults} rows={[]} />);
    expect(screen.getByText('Nothing to show')).toBeTruthy();
    view.rerender(<DataTable {...defaults} rows={[]} empty="No tags yet" />);
    expect(screen.getByText('No tags yet')).toBeTruthy();
  });

  it('asks for more rows near the end, once per batch', () => {
    const onEndReached = vi.fn();
    const view = show({ onEndReached, more: 'idle' });
    expect(onEndReached).toHaveBeenCalledOnce();
    expect(grid().getAttribute('aria-rowcount')).toBe('-1');
    view.rerender(<DataTable {...defaults} onEndReached={onEndReached} more="loading" />);
    view.rerender(<DataTable {...defaults} onEndReached={onEndReached} more="error" />);
    expect(onEndReached).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onEndReached).toHaveBeenCalledTimes(2);
  });

  it('draws only the rows in view', () => {
    show({ rows: many });
    expect(payees()[0]).toBe('r0');
    expect(payees().length).toBeLessThan(60);
    expect(grid().getAttribute('aria-rowcount')).toBe('501');
  });
});

it('goes back to the first row when the query changes, and stays put when rows are added', () => {
  const { rerender } = render(<DataTable {...defaults} rows={many} queryKey="by date" />);
  const frame = grid().parentElement as HTMLElement;
  frame.scrollTop = 4000;
  rerender(<DataTable {...defaults} rows={[...many]} queryKey="by date" />);
  expect(frame.scrollTop).toBe(4000);
  rerender(<DataTable {...defaults} rows={many} queryKey="by amount" />);
  expect(frame.scrollTop).toBe(0);
});

describe('records under each other', () => {
  const under: Row[] = [
    { id: 'food', payee: 'Food', amount: 1, parts: [{ id: 'tea', payee: 'Tea', amount: 2 }] },
    { id: 'car', payee: 'Car', amount: 3 },
  ];
  const showTree = (open: string[], onToggle?: (id: string) => void) =>
    show({
      rows: under,
      getSubRows: ({ parts }) => parts,
      tree: { open: new Set(open), onToggle },
    });
  const treegrid = () => screen.getByRole('treegrid');

  it('are open or not as the caller says, who hears of the button and of the arrow keys', () => {
    const onToggle = vi.fn();
    const view = showTree(['food'], onToggle);
    expect(payees()).toEqual(['food', 'tea', 'car']);
    const button = screen.getByRole('button', { name: 'What is under Food' });
    expect([button.tabIndex, button.getAttribute('aria-expanded')]).toEqual([-1, 'true']);
    fireEvent.click(button);
    expect(document.activeElement, 'whose keys go on from there').toBe(treegrid());
    fireEvent.keyDown(treegrid(), { key: 'Home' });
    fireEvent.keyDown(treegrid(), { key: 'ArrowRight' });
    fireEvent.keyDown(treegrid(), { key: 'ArrowLeft' });
    expect(onToggle.mock.calls).toEqual([['food'], ['food']]);
    view.unmount();
    showTree([], onToggle);
    expect(payees()).toEqual(['food', 'car']);
    fireEvent.focus(treegrid());
    fireEvent.keyDown(treegrid(), { key: 'ArrowRight' });
    expect(onToggle).toHaveBeenCalledTimes(3);
  });

  it('stay as they are when the caller does not listen, and lead back up all the same', () => {
    showTree(['food']);
    expect(screen.queryByRole('button', { name: 'What is under Food' })).toBeNull();
    const active = () => treegrid().querySelector<HTMLElement>('[data-active]')?.dataset.row;
    fireEvent.focus(treegrid());
    fireEvent.keyDown(treegrid(), { key: 'ArrowDown' });
    expect(active()).toBe('tea');
    fireEvent.keyDown(treegrid(), { key: 'ArrowLeft' });
    expect(active()).toBe('food');
    fireEvent.keyDown(treegrid(), { key: 'ArrowLeft' });
    expect(payees()).toEqual(['food', 'tea', 'car']);
  });
});

describe('a list of 20,000 rows', () => {
  const long: Row[] = Array.from({ length: 20_000 }, (_, index) => ({
    id: `r${index}`,
    payee: `P${index}`,
    amount: index,
  }));
  const props = { ...defaults, rows: long, getSection: () => null };

  it('is not gone through again when the table is drawn again, or for a key', () => {
    let latest: RowSelection = noRows;
    const onChange = (value: RowSelection) => {
      latest = value;
    };
    const table = (value: RowSelection) => (
      <DataTable
        {...props}
        sort={{ id: 'amount', desc: false }}
        selection={{ value, onChange, matchingCount: long.length }}
      />
    );
    const view = render(table(noRows));
    fireEvent.focus(grid());
    const walked = {
      drawn: itemsWalked(() => view.rerender(table(noRows))),
      moved: itemsWalked(() => press('ArrowDown')),
      opened: itemsWalked(() => press('Enter')),
    };
    press(' ');
    expect(latest).toEqual({ kind: 'rows', ids: new Set(['r1']) });
    view.rerender(table(latest));
    const selected = itemsWalked(() => view.rerender(table(latest)));
    for (const count of [...Object.values(walked), selected]) expect(count).toBeLessThan(100);
  });
});
