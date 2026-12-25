import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
  useSearch,
} from '@tanstack/react-router';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Filter, mostRecords } from '@/shared/filters';
import { allFilterTypes } from '@/web/lib/filter-chips';
import { searchParams } from '@/web/lib/search-params';
import { Held, renderWithReference, testId } from '@/web/lib/testing';
import { useUrlFilter } from '@/web/lib/url-filter';
import { type ExtraFilter, FilterBar, type FilterBarProps } from './filter-bar';

const setWidth = (width: number) =>
  (window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport(
    { width },
  );

beforeEach(() => setWidth(1280));
afterEach(cleanup);

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const type = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
const panel = () => screen.findByRole('dialog', { name: 'Filters' });
const closed = () =>
  waitFor(() => expect(screen.queryByRole('dialog', { name: 'Filters' })).toBeNull());

function setUp(initial: Filter = {}, props: Partial<FilterBarProps> = {}) {
  const onChange = vi.fn();
  renderWithReference(
    <Held initial={initial} onChange={onChange}>
      {(value, change) => (
        <FilterBar
          {...props}
          value={value}
          onChange={(next) => change(typeof next === 'function' ? next(value) : next)}
        />
      )}
    </Held>,
  );
  return onChange;
}

describe.each([
  ['popover', 1280],
  ['sheet', 390],
])('FilterBar with a %s', (_, width) => {
  beforeEach(() => setWidth(width));

  it('applies several edits at once, and none before', async () => {
    const onChange = setUp({ text: 'tea' });
    press(/^Filters/);
    const dialog = await panel();
    type('Smallest amount', '10');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Pending' }));
    // The label, because happy-dom counts a click on the box inside it twice.
    fireEvent.click(within(dialog).getByText('Income'));
    expect(onChange).not.toHaveBeenCalled();
    press('Apply');
    expect(onChange).toHaveBeenCalledWith({
      text: 'tea',
      minAmount: 1000,
      status: 'pending',
      kinds: ['income'],
    });
    await closed();
  });

  it('filters by which way the money went, and by how reports count it', async () => {
    const onChange = setUp({ text: 'tea' }, { types: allFilterTypes });
    press(/^Filters/);
    await panel();
    const choose = (group: string, name: string) => {
      const choices = screen.getByRole('group', { name: group });
      fireEvent.click(within(choices).getByRole('radio', { name }));
    };
    choose('Direction', 'Money in');
    choose('In reports', 'Left out');
    choose('Counts in reports as', 'Spending');
    press('Apply');
    expect(onChange).toHaveBeenLastCalledWith({
      text: 'tea',
      direction: 'in',
      inReports: false,
      countsAs: 'expense',
    });
    await closed();

    press(/^Filters/);
    await panel();
    choose('Direction', 'Any');
    choose('In reports', 'In reports');
    choose('Counts in reports as', 'Income');
    press('Apply');
    expect(onChange).toHaveBeenLastCalledWith({
      text: 'tea',
      inReports: true,
      countsAs: 'income',
    });
  });

  it('forgets the edits on Cancel', async () => {
    const onChange = setUp();
    press(/^Filters/);
    await panel();
    type('Contains', 'coffee');
    press('Cancel');
    await closed();
    press(/^Filters/);
    await panel();
    expect(screen.getByLabelText<HTMLInputElement>('Contains').value).toBe('');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('refuses amounts the wrong way round', async () => {
    const onChange = setUp();
    press(/^Filters/);
    await panel();
    type('Smallest amount', '20');
    type('Largest amount', '10');
    press('Apply');
    expect((await screen.findByRole('alert')).textContent).toMatch(/below the smallest/);
    expect(onChange).not.toHaveBeenCalled();
    type('Largest amount', '30');
    press('Apply');
    expect(onChange).toHaveBeenCalledWith({ minAmount: 2000, maxAmount: 3000 });
  });
});

describe('FilterBar', () => {
  it('leaves out the types that only the register needs, unless a page asks for them', async () => {
    setUp();
    press(/^Filters/);
    const dialog = within(await panel());
    for (const name of ['Direction', 'In reports', 'Counts in reports as']) {
      expect(dialog.queryByRole('group', { name })).toBeNull();
    }
    expect(dialog.getByRole('radio', { name: 'Pending' })).toBeTruthy();
  });

  it('does not apply more than fits in a URL', async () => {
    const payeeIds = Array.from({ length: mostRecords + 1 }, (_, index) => testId(100 + index));
    const onChange = setUp({ payeeIds });
    press(/^Filters/);
    await panel();
    press('Apply');
    expect((await screen.findByRole('alert')).textContent).toMatch(/too many records/);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('keeps an amount it cannot read, and does not apply without it', async () => {
    const onChange = setUp({ minAmount: 1000 });
    press(/^Filters/);
    await panel();
    const field = screen.getByLabelText<HTMLInputElement>('Smallest amount');
    act(() => field.focus());
    type('Smallest amount', '5');
    type('Smallest amount', '5x');
    act(() => screen.getByLabelText('Largest amount').focus());
    expect(field.value).toBe('5x');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    press('Apply');
    expect(onChange).not.toHaveBeenCalled();
    expect(field.value).toBe('5x');
  });

  it('shows a category without those under it beside the picker, and takes it off', async () => {
    const onChange = setUp({ categoryIds: [testId(14)], ownCategoryIds: [testId(10)] });
    press(/^Filters/);
    await panel();
    expect(screen.getByText('Also Food itself')).toBeTruthy();
    press('Take off: Also Food itself');
    press('Apply');
    expect(onChange).toHaveBeenCalledWith({ categoryIds: [testId(14)] });
  });

  it('shows what is left out of a choice, and takes it off', async () => {
    const except = { categoryIds: [testId(11)] };
    const onChange = setUp({ categoryIds: [testId(10)], except: { ...except, noPayee: true } });
    press(/^Filters/);
    await panel();
    press('Take off: But not No payee');
    press('Apply');
    expect(onChange).toHaveBeenCalledWith({ categoryIds: [testId(10)], except });
  });

  it('picks categories with those under them, or none at all, and can turn that around', async () => {
    const onChange = setUp({ categoryIds: [testId(10)] });
    press(/^Filters/);
    await panel();
    fireEvent.click(screen.getByRole('combobox', { name: /^Category/ }));
    const groceries = await screen.findByRole('option', { name: 'Groceries' });
    expect(groceries.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByRole('option', { name: 'Uncategorised' }));
    fireEvent.click(screen.getByText('All except these'));
    press('Apply');
    expect(onChange).toHaveBeenCalledWith({
      categoryIds: [testId(10)],
      uncategorised: true,
      exclude: ['categories'],
    });
  });

  it('shows only the types a page asks for, but every filter that is active', async () => {
    setUp({ status: 'pending' }, { types: ['tag'] });
    expect(screen.getByText('Status: Pending')).toBeTruthy();
    press(/^Filters/);
    const dialog = await panel();
    expect(within(dialog).getByRole('group', { name: 'Tag' })).toBeTruthy();
    expect(within(dialog).queryByRole('radio')).toBeNull();
    expect(within(dialog).queryByRole('textbox')).toBeNull();
  });

  it('takes off one filter or all, and keeps the focus in the bar', () => {
    const onChange = setUp({ text: 'tea', reviewed: false });
    press('Remove Text: “tea”');
    expect(onChange).toHaveBeenLastCalledWith({ reviewed: false });
    press('Clear all');
    expect(onChange).toHaveBeenLastCalledWith({});
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Filters' }));
  });

  it('keeps what two filters of the page report at once', async () => {
    const report: Record<string, (value: string) => void> = {};
    const onChange = vi.fn();
    const own = (key: string): ExtraFilter => ({
      key,
      label: key,
      value: undefined,
      chip: String,
      control: (value, change) => {
        report[key] = change;
        return value;
      },
    });
    renderWithReference(
      <FilterBar value={{}} onChange={onChange} extra={[own('from'), own('to'), own('by')]} />,
    );
    press(/^Filters/);
    await panel();
    act(() => {
      report.from?.('here');
      report.to?.('there');
    });
    press('Apply');
    expect(onChange).toHaveBeenCalledWith(expect.any(Function), { from: 'here', to: 'there' });
  });

  it('has a control for each kind of filter', async () => {
    const onChange = setUp();
    press(/^Filters/);
    const dialog = within(await panel());
    const pick = async (picker: RegExp, ...names: (string | RegExp)[]) => {
      fireEvent.click(screen.getByRole('combobox', { name: picker, hidden: true }));
      for (const name of names) fireEvent.click(await screen.findByRole('option', { name }));
      fireEvent.keyDown(screen.getByRole('combobox', { name: /^Search/ }), { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    };
    await pick(/^Account/, 'Everyday', /Old savings/);
    await pick(/^Tag/, 'Untagged', 'Work');
    await pick(/^Payee/, /Northside Fuel/);
    fireEvent.click(dialog.getByRole('radio', { name: 'Not yet' }));
    fireEvent.click(dialog.getByRole('radio', { name: 'Flagged' }));
    fireEvent.click(dialog.getByRole('radio', { name: 'With files' }));
    press('Apply');
    expect(onChange).toHaveBeenCalledWith({
      accountIds: [testId(1), testId(2)],
      tagIds: [testId(31)],
      untagged: true,
      payeeIds: [testId(41)],
      reviewed: false,
      flagged: true,
      hasFiles: true,
    });
  });
});

const paidWith: Omit<ExtraFilter, 'value'> = {
  key: 'paid',
  label: 'Paid with',
  chip: (value) => `Paid with ${value}`,
  control: (value, onChange) => (
    <input
      aria-label="Paid with"
      value={value ?? ''}
      onChange={(event) => onChange(event.target.value || undefined)}
    />
  ),
};

function UrlPage() {
  const [filter, setFilter] = useUrlFilter();
  const { paid }: { paid?: string } = useSearch({ strict: false });
  return (
    <>
      <FilterBar value={filter} onChange={setFilter} extra={[{ ...paidWith, value: paid }]} />
      <output>{JSON.stringify(filter)}</output>
      <button type="button" onClick={() => setFilter({ text: '1.50', untagged: true })}>
        Set
      </button>
    </>
  );
}

describe('a filter in the URL', () => {
  async function openPage(url: string, loader?: () => Promise<void>) {
    const history = createMemoryHistory({ initialEntries: [url] });
    const router = createRouter({
      routeTree: createRootRoute({
        component: UrlPage,
        loaderDeps: ({ search }) => search,
        loader,
      }),
      history,
      ...searchParams,
    });
    // biome-ignore lint/suspicious/noExplicitAny: not the router the app registers
    renderWithReference(<RouterProvider router={router as any} />);
    await screen.findByRole('button', { name: 'Set' });
    return history;
  }
  const shown = () => document.querySelector('output')?.textContent;
  const chips = () =>
    screen
      .queryAllByRole('button', { name: /^Remove/ })
      .map((button) => button.getAttribute('aria-label'));

  it('is kept beside the other search params', async () => {
    const history = await openPage('/?view=1.0&status=pending');
    expect(shown()).toBe('{"status":"pending"}');
    await act(async () => press('Set'));
    expect(shown()).toBe('{"text":"1.50","untagged":true}');
    expect(history.location.search).toBe('?view=1.0&q=1.50&tag=none');

    await act(async () => press('Clear all'));
    expect(history.location.search).toBe('?view=1.0');
    await act(async () => history.back());
    expect(shown()).toBe('{"text":"1.50","untagged":true}');
  });

  it('loses every part that was taken off, however quickly', async () => {
    const history = await openPage('/?q=tea&status=pending&reviewed=yes&paid=cash');
    await act(async () => {
      press('Remove Text: “tea”');
      press('Remove Status: Pending');
      press('Remove Paid with cash');
    });
    expect(chips()).toEqual(['Remove Reviewed']);
    expect(history.location.search).toBe('?reviewed=yes');
  });

  it('changes together with a filter of the page itself, in one step', async () => {
    const history = await openPage('/?view=list&q=tea');
    press(/^Filters/);
    await panel();
    type('Paid with', 'cash');
    type('Contains', 'coffee');
    expect(history.location.search).toBe('?view=list&q=tea');
    await act(async () => press('Apply'));
    expect(history.location.search).toBe('?view=list&paid=cash&q=coffee');
    expect(chips()).toEqual(['Remove Text: “coffee”', 'Remove Paid with cash']);
    await act(async () => history.back());
    expect(chips()).toEqual(['Remove Text: “tea”']);
    await act(async () => history.forward());

    await act(async () => press('Clear all'));
    expect(history.location.search).toBe('?view=list');
  });

  it('keeps the edits of an earlier Apply that the page does not show yet', async () => {
    let isSlow = false;
    let finish = () => {};
    const history = await openPage('/?q=tea&status=pending', async () => {
      if (isSlow) await new Promise<void>((resolve) => (finish = resolve));
    });
    isSlow = true;
    const apply = async (name: string, text: string) => {
      press(/^Filters/);
      await panel();
      type(name, text);
      await act(async () => press('Apply'));
      await closed();
    };
    await apply('Paid with', 'cash');
    await apply('Smallest amount', '5');
    expect(chips(), 'not shown yet').toEqual(['Remove Text: “tea”', 'Remove Status: Pending']);
    await apply('Contains', '');
    await act(async () => finish());
    expect(history.location.search).toBe('?paid=cash&amount=500..&status=pending');
    expect(chips()).toEqual([
      'Remove Amount: 5.00 or more',
      'Remove Status: Pending',
      'Remove Paid with cash',
    ]);
  });

  it('takes the focus only when the last part was taken off here', async () => {
    const history = await openPage('/');
    await act(async () => press('Set'));
    await act(async () => press('Remove Text: “1.50”'));
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Remove Tag: Untagged');
    await act(async () => history.go(-2));
    expect(chips()).toEqual([]);
    expect(document.activeElement).toBe(document.body);
  });

  it('closes the panel when it changes, so that no older edits are applied', async () => {
    const history = await openPage('/?q=tea');
    await act(async () => press('Set'));
    press(/^Filters/);
    await panel();
    type('Contains', 'coffee');
    await act(async () => history.back());
    await closed();
    expect(shown()).toBe('{"text":"tea"}');
    press(/^Filters/);
    await panel();
    expect(screen.getByLabelText<HTMLInputElement>('Contains').value).toBe('tea');
  });
});
