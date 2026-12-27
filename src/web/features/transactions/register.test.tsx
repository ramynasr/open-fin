import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Filter } from '@/shared/filters';
import type { Occurrence } from '@/shared/recurring';
import type { SavedFilter } from '@/shared/saved-filters';
import type { TransactionPage, TransactionRow, TransactionTotals } from '@/shared/transactions';
import { createQueryClient } from '@/web/lib/api';
import {
  itemsWalked,
  renderWithLinks,
  renderWithReference,
  testId,
  typeInto,
} from '@/web/lib/testing';
import { testOccurrence } from '../recurring/testing';
import { AccountTransactions } from './account-transactions';
import type { RegisterSort } from './queries';
import { Register } from './register';
import { partlyFound, refusal, type SentRequest, stubServer, testRow } from './testing';

const setWidth = (width: number) =>
  (window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport(
    { width },
  );

const noTotals: TransactionTotals = { count: 0, partly: 0, currencies: [] };
/** Answers both requests of the register. */
const serve = (page: Partial<TransactionPage>, totals = noTotals) =>
  stubServer(({ path }) =>
    path === 'transactions' ? { items: [], nextCursor: null, ...page } : totals,
  );
const listed = (sent: SentRequest[]) =>
  sent.filter(({ path }) => path === 'transactions').map(({ query }) => query);

beforeEach(() => {
  localStorage.clear();
  setWidth(1280);
  // happy-dom does no layout, and the virtualizer draws nothing in a box without height.
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Harness({ initial, onOpen }: { initial: Filter; onOpen: (row: TransactionRow) => void }) {
  const [filter, setFilter] = useState(initial);
  const [view, setView] = useState<'review'>();
  const [sort, setSort] = useState<RegisterSort>({ id: 'date', desc: true });
  return (
    <Register
      filter={filter}
      view={view}
      onFilterChange={(change, own) => {
        setFilter((old) => (typeof change === 'function' ? change(old) : change));
        if (own) setView(own.view as typeof view);
      }}
      sort={sort}
      onSortChange={setSort}
      onOpen={onOpen}
      onAdd={() => {}}
    />
  );
}

function show(initial: Filter = {}) {
  const onOpen = vi.fn();
  renderWithReference(<Harness initial={initial} onOpen={onOpen} />, createQueryClient());
  return onOpen;
}

const rowOf = async (name: string) => {
  const cell = await screen.findByText(name);
  return cell.closest('tr') as HTMLElement;
};

it('has a way to print the whole list, and says on paper that this page has only a part', async () => {
  serve({ items: [testRow(100)] });
  show({ text: 'tea' });
  await rowOf('Harbour Bakery');
  const link = () => screen.getByRole('link', { name: 'Print' }).getAttribute('href');
  expect(link()).toBe('/transactions/print?q=tea');
  fireEvent.click(screen.getByRole('button', { name: /^Payee/ }));
  await waitFor(() => expect(link()).toBe('/transactions/print?q=tea&sort=payee&order=asc'));
  const note = screen.getByText(/^This page prints only the rows that are on screen/);
  expect(note.className).toContain('hidden');
  expect(note.className).toContain('print:block');
});

it('names what each row refers to, and opens it', async () => {
  const row = testRow(100, { tagIds: [testId(30)] });
  serve({ items: [row] });
  const onOpen = show();
  const line = await rowOf('Harbour Bakery');
  for (const text of ['Groceries', 'Everyday', 'Cottage', '-$12.50']) {
    expect(within(line).getByText(text)).toBeTruthy();
  }
  expect(within(line).getByText('Reviewed')).toBeTruthy();
  fireEvent.click(line);
  expect(onOpen).toHaveBeenCalledWith(row);
});

it.each([1280, 390])('marks what has files, with how many, at a width of %s', async (width) => {
  setWidth(width);
  serve({
    items: [
      testRow(100, { files: 2 }),
      testRow(101, { payeeName: 'Northside Fuel', files: 1 }),
      testRow(102, { payeeName: 'Corner Books' }),
    ],
  });
  show();
  expect(within(await rowOf('Harbour Bakery')).getByRole('img', { name: '2 files' })).toBeTruthy();
  expect(within(await rowOf('Northside Fuel')).getByRole('img', { name: '1 file' })).toBeTruthy();
  expect(within(await rowOf('Corner Books')).queryByRole('img', { name: /file/ })).toBeNull();
});

it('has the currency of each amount before the accounts are known, and without them', async () => {
  const abroad = { currency: 'USD', accountId: testId(3) } as const;
  const items = [
    testRow(100, { ...abroad, balance: 9900 }),
    testRow(101, { ...abroad, ...partlyFound(101), payeeName: 'Part' }),
  ];
  // The names never come.
  vi.stubGlobal('fetch', (input: string) => {
    const { pathname } = new URL(input, 'http://localhost');
    if (pathname === '/api/reference') return Promise.reject(new Error('down'));
    if (pathname === '/api/transactions/saved') return Promise.resolve(Response.json([]));
    const answer = pathname === '/api/transactions' ? { items, nextCursor: null } : noTotals;
    return Promise.resolve(Response.json(answer));
  });
  renderWithLinks(<Harness initial={{}} onOpen={() => {}} />, createQueryClient());
  expect((await rowOf('Harbour Bakery')).textContent).toContain('-US$12.50');
  const part = await rowOf('Part');
  expect(part.textContent).toContain('-US$6.00');
  expect(within(part).getByTitle(/The whole split is -US\$9\.00/)).toBeTruthy();
});

it('groups pending rows and months by date, and drops the groups in another order', async () => {
  const sent = serve({
    items: [
      testRow(100, { payeeName: 'Later', status: 'pending', date: '2026-01-02' }),
      testRow(101, { payeeName: 'March' }),
      testRow(102, { payeeName: 'February', date: '2026-02-01' }),
    ],
  });
  show();
  await rowOf('Later');
  const headings = () =>
    ['Pending', 'March 2026', 'February 2026'].filter((text) => screen.queryByText(text));
  expect(headings()).toHaveLength(3);
  fireEvent.click(screen.getByRole('button', { name: 'Amount' }));
  await waitFor(() => expect(headings()).toHaveLength(0));
  // Without the group, the row says it.
  expect(screen.getByLabelText('Pending')).toBeTruthy();
  expect(listed(sent)).toEqual([
    { sort: 'date', order: 'desc', limit: '200' },
    { sort: 'amount', order: 'desc', limit: '200' },
  ]);
});

it('puts what is pending last when the oldest comes first, as the server does', async () => {
  const [march, pending] = [
    testRow(100, { payeeName: 'March' }),
    testRow(101, { payeeName: 'Hold', status: 'pending', date: '2026-03-10' }),
  ];
  stubServer(({ path, query }) => {
    if (path !== 'transactions') return noTotals;
    const items = query.order === 'asc' ? [march, pending] : [pending, march];
    return { items, nextCursor: null };
  });
  show();
  await rowOf('Hold');
  const lines = () => screen.getAllByRole('row').map(({ textContent }) => textContent);
  const placeOf = (text: string) => lines().findIndex((line) => line?.startsWith(text));
  expect(placeOf('Pending')).toBeLessThan(placeOf('March 2026'));
  fireEvent.click(screen.getByRole('button', { name: 'Date' }));
  await waitFor(() => expect(placeOf('Pending')).toBeGreaterThan(placeOf('March 2026')));
});

it('shows in full, on pointing at it, what a cell may cut short', async () => {
  const notes = 'Bread for the long weekend';
  localStorage.setItem('openfin.columns.transactions', JSON.stringify({ notes: true }));
  serve({
    items: [
      testRow(100, { tagIds: [testId(30), testId(31)], notes }),
      testRow(101, { ...partlyFound(101), payeeName: 'Split', tagIds: [testId(30), testId(31)] }),
    ],
  });
  show();
  const line = within(await rowOf('Harbour Bakery'));
  for (const text of ['Harbour Bakery', 'Everyday', notes]) {
    expect(line.getByTitle(text).textContent).toBe(text);
  }
  expect(line.getByRole('button', { name: /Cottage/ }).title).toBe(
    'Cottage, Work\nChange the tags (T)',
  );
  expect(line.getByRole('button', { name: 'Groceries' }).title).toBe(
    'Groceries\nChange the category (C)',
  );
  const split = within(await rowOf('Split'));
  expect(split.getByTitle('Cottage, Work')).toBeTruthy();
  expect(split.getByTitle('Split: Groceries, Fuel')).toBeTruthy();
});

it('says when only a part of a split is counted', async () => {
  const split = partlyFound(100);
  serve({
    items: [
      testRow(100, split),
      testRow(103, { ...split, payeeName: 'Whole', matchedAmount: -900, matchedPartIds: null }),
    ],
  });
  show();
  const line = await rowOf('Harbour Bakery');
  expect(within(line).getByText('Split: Groceries, Fuel')).toBeTruthy();
  expect(within(line).getByText('-$6.00')).toBeTruthy();
  expect(within(line).getByTitle(/The whole split is -\$9\.00/).textContent).toBe('part -$6.00');
  const whole = await rowOf('Whole');
  expect(within(whole).getByText('-$9.00')).toBeTruthy();
  expect(within(whole).queryByTitle(/whole split/)).toBeNull();
});

it('opens a split into its parts, and says which of them do not count', async () => {
  const split = partlyFound(100);
  const [groceries, fuel] = split.parts ?? [];
  if (!groceries || !fuel) throw new Error('It is not split');
  const row = testRow(100, {
    ...split,
    parts: [groceries, { ...fuel, notes: 'For the drive', tagIds: [testId(30)] }],
  });
  const sent = serve({ items: [row, testRow(103, { payeeName: 'Not split' })] });
  const onOpen = show();
  const line = await rowOf('Harbour Bakery');
  expect(within(await rowOf('Not split')).queryByRole('button', { name: /parts of/ })).toBeNull();
  fireEvent.click(within(line).getByRole('button', { name: /^Show parts of Harbour Bakery/ }));

  const first = await rowOf('Part 1 of 2');
  expect(first.getAttribute('aria-level')).toBe('2');
  expect(within(first).getByText('Groceries')).toBeTruthy();
  expect(within(first).getByText('-$6.00')).toBeTruthy();
  expect(within(first).queryByText('Everyday')).toBeNull();
  const second = await rowOf('For the drive,');
  for (const text of ['Fuel', '-$3.00', 'Cottage']) {
    expect(within(second).getByText(text)).toBeTruthy();
  }
  // As a screen reader says it, with a pause between the two.
  const payee = { name: 'For the drive, does not count here' };
  expect(within(second).getByRole('cell', payee)).toBeTruthy();
  // The parts are edited in the transaction they belong to.
  expect(within(second).queryAllByRole('button')).toEqual([]);
  expect(within(second).queryByRole('checkbox')).toBeNull();
  fireEvent.click(second);
  expect(onOpen).toHaveBeenCalledWith(row);
  expect(sent.filter(({ method }) => method !== 'GET')).toEqual([]);

  fireEvent.click(within(line).getByRole('button', { name: /^Hide parts of/ }));
  expect(screen.queryByText('For the drive,')).toBeNull();
});

it('shows the parts of a split as cards on a phone', async () => {
  setWidth(390);
  serve({ items: [testRow(100, partlyFound(100))] });
  show();
  const line = await rowOf('Harbour Bakery');
  fireEvent.click(within(line).getByRole('button', { name: /^Show parts of/ }));
  const second = await rowOf('Fuel');
  expect(within(second).getByText('-$3.00')).toBeTruthy();
  expect(second.textContent).toContain('Part 2 of 2, does not count here');
  expect(within(second).queryByText('Harbour Bakery')).toBeNull();
});

it('adds up what the filter finds, one line per currency', async () => {
  serve(
    { items: [testRow(100)] },
    {
      count: 1234,
      partly: 0,
      currencies: [
        { currency: 'CAD', count: 1200, in: 5000, out: -12_000, net: -7000 },
        { currency: 'USD', count: 34, in: 100, out: 0, net: 100 },
      ],
    },
  );
  show();
  const totals = await screen.findByRole('group', { name: 'Totals' });
  await waitFor(() => expect(totals.textContent).toContain('1,234 transactions'));
  const lines = within(totals)
    .getAllByRole('listitem')
    .map((item) => item.textContent);
  expect(lines[0]).toMatch(/In.*\$50\.00.*Out.*-\$120\.00.*Net.*-\$70\.00/);
  expect(lines[1]).toMatch(/USD.*In.*US\$1\.00/);
});

it('offers the balance after each row only for one account by date', async () => {
  const items = [testRow(100, { balance: 123_456 })];
  const columns = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Columns' }));
    return within(await screen.findByRole('group', { name: 'Columns shown' }));
  };
  serve({ items });
  show();
  await rowOf('Harbour Bakery');
  expect((await columns()).queryByText('Balance')).toBeNull();
  cleanup();

  serve({ items });
  show({ accountIds: [testId(1)] });
  const line = await rowOf('Harbour Bakery');
  expect(screen.queryByRole('columnheader', { name: 'Balance' })).toBeNull();
  fireEvent.click((await columns()).getByText('Balance'));
  await waitFor(() => expect(within(line).getByText('$1,234.56')).toBeTruthy());
  fireEvent.click(screen.getByText('Amount', { selector: 'button > span' }));
  await waitFor(() => expect(screen.queryByText('$1,234.56')).toBeNull());
});

it('leaves the rows of the filter before alone until those of the new one are there', async () => {
  const answer = Promise.withResolvers<object>();
  const sent = stubServer(({ path, method, query }) => {
    if (path !== 'transactions') return method === 'GET' ? noTotals : {};
    return query.q ? answer.promise : { items: [testRow(100)], nextCursor: null };
  });
  const onOpen = show();
  const line = await rowOf('Harbour Bakery');
  const grid = screen.getByRole('treegrid');
  const isInert = (element: Element) => element.closest('[inert]') !== null;
  const selectAll = screen.getByRole('checkbox', { name: 'Select all loaded rows' });
  expect([line, selectAll].map(isInert)).toEqual([false, false]);

  const search = screen.getByRole('combobox', { name: 'Search transactions' });
  fireEvent.change(search, { target: { value: 'rope' } });
  await waitFor(() => expect([line, selectAll].map(isInert)).toEqual([true, true]));
  // What changes the filter or the order stays in use, and the table keeps the focus.
  const others = [search, grid, screen.getByRole('button', { name: 'Date' })];
  expect(others.map(isInert)).toEqual([false, false, false]);
  act(() => grid.focus());
  for (const key of ['ArrowDown', ' ', 'Enter', 'r', 'm']) fireEvent.keyDown(grid, { key });
  expect(screen.queryByRole('button', { name: 'Clear selection' })).toBeNull();
  expect(screen.queryByRole('menu')).toBeNull();
  expect(onOpen).not.toHaveBeenCalled();
  expect(sent.filter(({ method }) => method !== 'GET')).toEqual([]);

  await act(async () => answer.resolve({ items: [testRow(101, { payeeName: 'Rope' })] }));
  const found = await rowOf('Rope');
  expect([found, selectAll].map(isInert)).toEqual([false, false]);
  fireEvent.keyDown(grid, { key: 'ArrowDown' });
  fireEvent.keyDown(grid, { key: ' ' });
  expect(screen.getByText('1 row selected')).toBeTruthy();
});

it('shows no balance that a save has made wrong while the list cannot refresh', async () => {
  localStorage.setItem('openfin.columns.transactions', JSON.stringify({ balance: true }));
  let isBroken = false;
  const before = [
    testRow(101, { payeeName: 'Later', amount: -500, balance: 98_500 }),
    testRow(100, { amount: -1000, balance: 99_000 }),
  ];
  const after = [
    { ...before[0], balance: 89_500 },
    { ...before[1], amount: -10_000, matchedAmount: -10_000, balance: 90_000 },
  ] as TransactionRow[];
  let items = before;
  stubServer(({ path, method }) => {
    if (method === 'PATCH') {
      isBroken = true;
      items = after;
      const { balance: _, ...saved } = after[1] as TransactionRow;
      return saved;
    }
    if (path !== 'transactions') return noTotals;
    return isBroken ? refusal(400, 'validation', 'Not now') : { items, nextCursor: null };
  });
  const client = createQueryClient();
  renderWithReference(<AccountTransactions accountId={testId(1)} />, client);
  expect(within(await rowOf('Harbour Bakery')).getByText('$990.00')).toBeTruthy();
  fireEvent.click(screen.getByText('Harbour Bakery'));
  const dialog = await screen.findByRole('dialog', { name: 'Edit transaction' });
  fireEvent.change(within(dialog).getByLabelText('Amount'), { target: { value: '100' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect((await rowOf('Harbour Bakery')).textContent).toContain('-$100.00');
  await waitFor(() => expect(client.isFetching()).toBe(0));
  for (const wrong of ['$990.00', '$985.00']) expect(screen.queryByText(wrong)).toBeNull();

  isBroken = false;
  await act(() => client.invalidateQueries({ queryKey: ['transactions'] }));
  expect(within(await rowOf('Harbour Bakery')).getByText('$900.00')).toBeTruthy();
  expect(within(await rowOf('Later')).getByText('$895.00')).toBeTruthy();
});

it('drops a request for rows that nobody waits for any more', async () => {
  const sent = stubServer(({ path, query }) => {
    if (path !== 'transactions') return noTotals;
    if (query.q === 'rope') return new Promise(() => {});
    return { items: [testRow(100)], nextCursor: null };
  });
  show();
  await rowOf('Harbour Bakery');
  const searches = () => sent.filter(({ path, query }) => path === 'transactions' && query.q);
  const search = (text: string) =>
    fireEvent.change(screen.getByRole('combobox', { name: 'Search transactions' }), {
      target: { value: text },
    });
  search('rope');
  await waitFor(() => expect(searches()).toHaveLength(1));
  expect(searches()[0]?.signal?.aborted).toBe(false);
  search('ferry');
  await waitFor(() => expect(searches()).toHaveLength(2));
  expect(searches().map(({ signal }) => signal?.aborted)).toEqual([true, false]);
});

it('asks for the next page after the last row, once', async () => {
  const sent = stubServer(({ path, query }) => {
    if (path !== 'transactions') return noTotals;
    return query.cursor
      ? { items: [testRow(101, { payeeName: 'Second page' })], nextCursor: null }
      : { items: [testRow(100)], nextCursor: 'next' };
  });
  show();
  await rowOf('Second page');
  expect(listed(sent).map(({ cursor }) => cursor)).toEqual([undefined, 'next']);
});

it('stops saying that the next page failed while it asks for it again', async () => {
  let isBroken = true;
  stubServer(({ path, query }) => {
    if (path !== 'transactions') return noTotals;
    if (!query.cursor) return { items: [testRow(100)], nextCursor: 'next' };
    return isBroken ? refusal(400, 'validation', 'Not valid') : new Promise(() => {});
  });
  show();
  const retry = await screen.findByRole('button', { name: 'Try again' });
  isBroken = false;
  fireEvent.click(retry);
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull());
  await rowOf('Harbour Bakery');
});

it('does not call the register empty while the next answer is on its way', async () => {
  stubServer(({ path, query }) => {
    if (path !== 'transactions') return noTotals;
    return query.q ? { items: [], nextCursor: null } : new Promise(() => {});
  });
  show({ text: 'rope' });
  await screen.findByText('Nothing matches');
  fireEvent.click(screen.getByRole('button', { name: 'Clear the search and filters' }));
  await waitFor(() => expect(screen.queryByText('Nothing matches')).toBeNull());
  expect(screen.queryByText('No transactions yet')).toBeNull();
});

it('tells an empty register from a filter that finds nothing', async () => {
  serve({});
  show();
  expect(await screen.findByText('No transactions yet')).toBeTruthy();
  cleanup();
  const sent = serve({});
  show({ text: 'rope' });
  expect(await screen.findByText('Nothing matches')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Clear the search and filters' }));
  await waitFor(() => expect(listed(sent)).toHaveLength(2));
  expect(listed(sent)[1]).not.toHaveProperty('q');
});

it('says when the list could not load, and tries again', async () => {
  let isBroken = true;
  stubServer(({ path }) => {
    if (path !== 'transactions') return noTotals;
    return isBroken
      ? refusal(400, 'validation', 'Some of the values sent are not valid')
      : { items: [testRow(100)], nextCursor: null };
  });
  show();
  expect(await screen.findByText('Some of the values sent are not valid')).toBeTruthy();
  isBroken = false;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await rowOf('Harbour Bakery');
});

it('asks again for totals that could not load', async () => {
  let isBroken = true;
  stubServer(({ path }) => {
    if (path === 'transactions') return { items: [testRow(100)], nextCursor: null };
    return isBroken ? refusal(400, 'validation', 'No') : noTotals;
  });
  show();
  const totals = await screen.findByRole('group', { name: 'Totals' });
  const again = await within(totals).findByRole('button', { name: 'Try again' });
  expect(totals.textContent).toContain('The totals could not load');
  isBroken = false;
  again.focus();
  fireEvent.click(again);
  await waitFor(() => expect(totals.textContent).toBe('0 transactions'));
  expect(document.activeElement, 'the button that had it is gone').toBe(totals);
});

it('shows cards on a phone, with a choice of order', async () => {
  setWidth(390);
  const sent = serve({ items: [testRow(100, { status: 'pending', flag: 'red' })] });
  show();
  const card = await rowOf('Harbour Bakery');
  for (const text of ['-$12.50', 'Everyday']) expect(card.textContent).toContain(text);
  expect(screen.queryByRole('button', { name: 'Columns' })).toBeNull();
  fireEvent.click(screen.getByRole('combobox', { name: 'Sort by' }));
  const option = await screen.findByRole('option', { name: 'Payee, A to Z' });
  act(() => option.focus());
  fireEvent.click(option);
  await waitFor(() => expect(listed(sent).at(-1)).toMatchObject({ sort: 'payee', order: 'asc' }));
});

it('does not repeat the name of the account on the cards of its own page', async () => {
  setWidth(390);
  serve({ items: [testRow(100)] });
  renderWithReference(<AccountTransactions accountId={testId(1)} />, createQueryClient());
  const card = await rowOf('Harbour Bakery');
  expect(card.textContent).toContain('-$12.50');
  expect(card.textContent).not.toContain('Everyday');
});

it('links a row to a series, and shows what a linked one pays', async () => {
  const due = testOccurrence(210, '2026-03-12', { name: 'Bread box', amount: -1200 });
  let paid: Occurrence | null = null;
  const sent = stubServer(({ path, method }) => {
    if (path === 'transactions') return { items: [testRow(100)], nextCursor: null };
    if (path === `recurring/transactions/${testId(100)}`) return { paid, open: [due] };
    return method === 'GET' ? noTotals : due;
  });
  show();
  const openMenu = async () => {
    // From the keyboard: M, in the active row.
    const grid = await screen.findByRole('treegrid');
    act(() => grid.focus());
    fireEvent.keyDown(grid, { key: 'm' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Link to a recurring series…' }));
  };
  await rowOf('Harbour Bakery');
  await openMenu();
  fireEvent.click(
    await screen.findByRole('radio', { name: 'Bread box, due Mar 12, 2026 -$12.00' }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Link' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  paid = { ...due, status: 'paid' };
  await openMenu();
  await screen.findByRole('dialog', { name: 'Linked to Bread box' });
  fireEvent.click(screen.getByRole('button', { name: 'Remove the link' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(sent.filter(({ method }) => method === 'POST').map(({ path }) => path)).toEqual([
    `recurring/occurrences/${due.id}/link`,
    `recurring/occurrences/${due.id}/unlink`,
  ]);
});

it('opens the link dialog without the focus on "Cancel", and goes to the first series once it is there', async () => {
  const due = testOccurrence(210, '2026-03-12', { name: 'Bread box', amount: -1200 });
  const answers: ((links: object) => void)[] = [];
  stubServer(({ path }) => {
    if (path === 'transactions') return { items: [testRow(100)], nextCursor: null };
    if (path.startsWith('recurring/')) return new Promise((resolve) => answers.push(resolve));
    return noTotals;
  });
  show();
  const grid = await screen.findByRole('treegrid');
  await rowOf('Harbour Bakery');
  act(() => grid.focus());
  fireEvent.keyDown(grid, { key: 'm' });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Link to a recurring series…' }));
  const dialog = await screen.findByRole('dialog');
  const focused = () => document.activeElement as HTMLElement;
  await waitFor(() => expect(dialog.contains(focused())).toBe(true));
  expect(focused().textContent).toBe(within(dialog).getByRole('status').textContent);
  await waitFor(() => expect(answers).toHaveLength(1));
  answers[0]?.({ paid: null, open: [due] });
  const first = await screen.findByRole('radio', { name: 'Bread box, due Mar 12, 2026 -$12.00' });
  await waitFor(() => expect(focused()).toBe(first));
});

it('never leaves the account of its page, whatever the filter or the search says', async () => {
  const filters: Filter[] = [
    { exclude: ['accounts'] },
    { accountIds: [testId(3)] },
    { accountIds: [testId(1), testId(3)], exclude: ['accounts'] },
    { accountIds: [testId(3)], except: { accountIds: [testId(1)] } },
  ];
  for (const filter of filters) {
    const sent = serve({ items: [testRow(100)] });
    renderWithReference(
      <Register
        accountId={testId(1)}
        filter={{ ...filter, flagged: true }}
        onFilterChange={() => {}}
        sort={{ id: 'date', desc: true }}
        onSortChange={() => {}}
        onOpen={() => {}}
        onAdd={() => {}}
      />,
      createQueryClient(),
    );
    await rowOf('Harbour Bakery');
    const paths = ['transactions', 'transactions/totals'];
    await waitFor(() => expect([...new Set(sent.map(({ path }) => path))]).toEqual(paths));
    for (const { query } of sent)
      expect(query).toMatchObject({ account: testId(1), flagged: 'yes' });
    // Neither a chip nor the text of the search names an account.
    expect(screen.queryByRole('button', { name: /Remove.*Account/ })).toBeNull();
    const search = screen.getByRole<HTMLInputElement>('combobox', { name: 'Search transactions' });
    expect(search.value).toBe('is:flagged');
    cleanup();
  }
});

it('does not run a search for another account on the page of one', async () => {
  const sent = serve({ items: [testRow(100)] });
  renderWithReference(<AccountTransactions accountId={testId(1)} />, createQueryClient());
  await rowOf('Harbour Bakery');
  const search = screen.getByRole('combobox', { name: 'Search transactions' });
  for (const text of ['-account:Everyday', 'account:"Travel card"', '-account:none']) {
    fireEvent.change(search, { target: { value: text } });
    fireEvent.blur(search);
    expect(await screen.findByText(/This search has not run/)).toBeTruthy();
  }
  fireEvent.change(search, { target: { value: 'rope' } });
  await waitFor(() => expect(listed(sent)).toHaveLength(2));
  expect(listed(sent).map(({ account }) => account)).toEqual([testId(1), testId(1)]);
});

const saved: SavedFilter[] = [
  { id: testId(50), name: 'Flagged', pinned: true, filter: { flagged: true } },
  {
    id: testId(51),
    name: 'Tea to do',
    pinned: false,
    filter: { text: 'tea', view: 'review' },
  },
];
const searchBox = () => screen.getByRole<HTMLInputElement>('combobox', { name: /^Search/ });

it('applies a saved filter with its view of what is left to review', async () => {
  const sent = stubServer(
    ({ path }) => (path === 'transactions' ? { items: [], nextCursor: null } : noTotals),
    saved,
  );
  show({ flagged: true });
  const pin = await screen.findByRole('button', { name: 'Flagged' });
  expect(pin.getAttribute('aria-current')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Saved' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Tea to do' }));
  const query = { q: 'tea', view: 'review', sort: 'date', order: 'desc', limit: '200' };
  await waitFor(() => expect(listed(sent).at(-1)).toEqual(query));
  expect(sent.at(-1)?.query).toMatchObject({ q: 'tea', view: 'review' });
  expect(searchBox().value).toBe('tea');
  expect(pin.getAttribute('aria-current')).toBeNull();
  // One without a view takes it away again.
  fireEvent.click(pin);
  await waitFor(() => expect(listed(sent).at(-1)).not.toHaveProperty('view'));
});

it('drops what is being typed when a saved filter is applied', async () => {
  const sent = stubServer(
    ({ path }) => (path === 'transactions' ? { items: [], nextCursor: null } : noTotals),
    saved,
  );
  show({ text: 'milk' });
  const pin = await screen.findByRole('button', { name: 'Flagged' });
  await waitFor(() => expect(searchBox().value).toBe('milk'));
  typeInto(searchBox(), 'milk bread');
  fireEvent.click(pin);
  expect(searchBox().value).toBe('is:flagged');
  expect(pin.getAttribute('aria-current')).toBe('true');
  // Longer than the pause after which a search runs.
  await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
  expect(listed(sent).at(-1)).toMatchObject({ flagged: 'yes' });
  expect(listed(sent).at(-1)).not.toHaveProperty('q');
  expect(pin.getAttribute('aria-current')).toBe('true');
});

it('does not wait for the list and its totals to save a filter', async () => {
  let isSlow = false;
  const names: string[] = [];
  const list = [...saved];
  stubServer(({ path, body }) => {
    if (body) {
      const { name } = body as SavedFilter;
      names.push(name);
      list.push({ id: testId(60), name, pinned: false, filter: { flagged: true } });
      isSlow = true;
      return { id: testId(60) };
    }
    // Whatever the page asks for after this never comes.
    if (isSlow) return new Promise(() => {});
    return path === 'transactions' ? { items: [], nextCursor: null } : noTotals;
  }, list);
  show({ flagged: true });
  await screen.findByRole('button', { name: 'Flagged' });
  fireEvent.click(screen.getByRole('button', { name: 'Saved' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Save this filter…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Save this filter' });
  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Again' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(names).toEqual(['Again']);
});

const nothing = () => {};
/** A page that makes its sort anew each time, as the page of the register does. */
function Page({ onDrawn }: { onDrawn: (drawAgain: () => void) => void }) {
  const [, setCount] = useState(0);
  onDrawn(() => setCount((count) => count + 1));
  const props = { onFilterChange: nothing, onSortChange: nothing, onOpen: nothing, onAdd: nothing };
  return <Register filter={{}} sort={{ id: 'date', desc: true }} {...props} />;
}

it('does not go through 20,000 rows again to draw itself again', async () => {
  serve({ items: Array.from({ length: 20_000 }, (_, index) => testRow(1000 + index)) });
  let drawAgain = nothing;
  const onDrawn = (draw: () => void) => {
    drawAgain = draw;
  };
  renderWithReference(<Page onDrawn={onDrawn} />, createQueryClient());
  await screen.findAllByText('Harbour Bakery');
  const walked = () => itemsWalked(() => act(() => drawAgain()));
  expect(walked(), 'with nothing selected').toBeLessThan(100);
  fireEvent.click(screen.getAllByRole('checkbox', { name: /^Select Harbour/ })[0] as HTMLElement);
  expect(await screen.findByText('1 row selected')).toBeTruthy();
  expect(walked(), 'with a row selected').toBeLessThan(100);
});
