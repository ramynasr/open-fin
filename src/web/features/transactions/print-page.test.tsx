import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { changesHeader, unsureState } from '@/shared/data';
import type { TransactionRow, TransactionTotals } from '@/shared/transactions';
import { openPage, refusal } from '@/web/features/records/testing';
import { createQueryClient } from '@/web/lib/api';
import { browserAhead, testId } from '@/web/lib/testing';
import { learnToday } from '@/web/lib/today';
import { wholeListQuery } from './print-query';
import { partlyFound, testRow } from './testing';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const totalsOf = (rows: TransactionRow[], partly = 0): TransactionTotals => {
  const sum = (isWanted: (amount: number) => boolean) =>
    rows.reduce((total, { matchedAmount: by }) => total + (isWanted(by) ? by : 0), 0);
  const [moneyIn, out] = [sum((amount) => amount > 0), sum((amount) => amount < 0)];
  return {
    count: rows.length,
    partly,
    currencies: [{ currency: 'CAD', count: rows.length, in: moneyIn, out, net: sum(() => true) }],
  };
};

/** Opens the sheet on a server that gives these rows in pages of 500, and keeps what it was asked. */
function open(
  search: string,
  rows: TransactionRow[],
  {
    totals = () => totalsOf(rows),
    refuses = () => false,
    reference,
    state = () => 'first',
  }: {
    totals?: () => TransactionTotals | Promise<TransactionTotals>;
    refuses?: (path: string, cursor: number) => boolean;
    reference?: () => unknown;
    /** What the server says that the records are up to. */
    state?: () => string;
  } = {},
) {
  const asked: { path: string; query: Record<string, string> }[] = [];
  openPage(
    `/transactions/print${search}`,
    async ({ path, query }) => {
      const headers = { [changesHeader]: state() };
      if (path === '/api/access/session') return new Response(null, { status: 204, headers });
      if (!path.startsWith('/api/transactions')) return null;
      asked.push({ path, query: Object.fromEntries(query) });
      const start = Number(query.get('cursor') ?? 0);
      if (refuses(path, start)) return refusal(400, 'down', 'The disk is full');
      if (path.endsWith('/totals')) return Response.json(await totals(), { headers });
      const end = start + Number(query.get('limit'));
      const nextCursor = end < rows.length ? `${end}` : null;
      return Response.json({ items: rows.slice(start, end), nextCursor }, { headers });
    },
    undefined,
    reference && { reference },
  );
  return asked;
}

const many = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    testRow(1000 + index, { payeeName: `Shop ${index}`, amount: -100 - index }),
  );
const sheet = () => screen.getByRole('article');
const totals = () => screen.findByRole('group', { name: 'Totals' });
/** What each row says, its cells with a bar between them. */
const lines = () =>
  [...sheet().querySelectorAll('tbody tr')].map((row) =>
    [...row.children].map((cell) => cell.textContent).join(' | '),
  );
const headings = () =>
  within(screen.getAllByRole('table')[0] as HTMLElement)
    .getAllByRole('columnheader')
    .map(({ textContent }) => textContent);

it('has every row of the filter, however many pages they come in', async () => {
  const rows = many(2300);
  const asked = open(`?q=shop&view=review&sort=amount&order=asc&account=${testId(1)}`, rows);
  await totals();
  const names = [...sheet().querySelectorAll('tbody td:nth-child(2)')].map(
    ({ textContent }) => textContent,
  );
  expect(names).toEqual(rows.map(({ payeeName }) => payeeName));
  // No table is too long for a browser to break over pages, and each says what its columns are.
  const tables = screen.getAllByRole('table');
  expect(tables.map((table) => table.querySelectorAll('tbody tr').length)).toEqual([
    1000, 1000, 300,
  ]);
  for (const table of tables) expect(table.querySelectorAll('thead th')).toHaveLength(4);
  // Asked for with the very filter, view and order of the register.
  const filter = { q: 'shop', view: 'review', account: testId(1) };
  const page = { ...filter, sort: 'amount', order: 'asc', limit: '500' };
  expect(asked).toEqual([
    { path: '/api/transactions', query: page },
    ...['500', '1000', '1500', '2000'].map((cursor) => ({
      path: '/api/transactions',
      query: { ...page, cursor },
    })),
    { path: '/api/transactions/totals', query: filter },
  ]);
});

it('says which list it is, and has the sums of all of it', async () => {
  browserAhead();
  const rows = [
    testRow(100, { amount: 250000, payeeName: 'Tidewater Pay', date: '2026-04-20' }),
    testRow(101, { payeeName: null, originalDescription: 'POS 1234', status: 'pending' }),
  ];
  open('?date=recent-2-month&q=tide&view=review', rows);
  expect((await totals()).textContent).toBe('2 transactionsIn $2,500.00Out -$12.50Net $2,487.50');
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Transactions');
  expect([...sheet().querySelectorAll('header p')].map((line) => line.textContent)).toEqual([
    'Recent 2 months: Mar 1, 2026 to Apr 30, 2026',
    '2 transactions. Newest first.',
    'To review. Text: “tide”. Printed Apr 30, 2026.',
  ]);
  expect(headings()).toEqual(['Date', 'Payee', 'Category', 'Account', 'Amount']);
  expect(lines()).toEqual([
    'Apr 20, 2026 | Tidewater Pay | Groceries | Everyday | $2,500.00',
    'Mar 9, 2026, pending | POS 1234 | Groceries | Everyday | -$12.50',
  ]);
  expect(within(sheet()).queryAllByRole('link')).toEqual([]);
  expect(within(sheet()).queryAllByRole('button')).toEqual([]);
});

it('names the one account in its heading, and has the balance after each row', async () => {
  const rows = [
    testRow(100, { balance: 98_750, date: '2026-03-20' }),
    testRow(101, { balance: 100_000, date: '2024-01-05' }),
  ];
  open(`?account=${testId(1)}`, rows);
  await totals();
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Transactions in Everyday');
  expect(document.title).toBe('Transactions in Everyday – Open Fin');
  // Without dates in the filter, those of the rows.
  expect(sheet().textContent).toContain('All time: Jan 5, 2024 to Mar 20, 2026');
  expect(sheet().textContent).toContain('No filters. Printed');
  expect(headings()).toEqual(['Date', 'Payee', 'Category', 'Amount', 'Balance']);
  expect(lines()[0]).toBe('Mar 20, 2026 | Harbour Bakery | Groceries | -$12.50 | $987.50');
  cleanup();
  open(`?account=${testId(1)}&order=asc`, rows.toReversed());
  await totals();
  expect(headings()).toEqual(['Date', 'Payee', 'Category', 'Amount', 'Balance']);
  expect(lines()[1]).toContain('-$12.50 | $987.50');
  cleanup();
  // In another order no balance leads to the next.
  open(`?account=${testId(1)}&sort=payee&order=asc`, rows);
  await totals();
  expect(headings()).toEqual(['Date', 'Payee', 'Category', 'Amount']);
  expect(sheet().textContent).toContain('2 transactions. Payee, A to Z.');
});

it('says so when only parts of a split count', async () => {
  const rows = [testRow(100, partlyFound(100))];
  open('?q=milk', rows, { totals: () => totalsOf(rows, 1) });
  await totals();
  expect(lines()[0]).toContain('Split: Groceries, Fuel | Everyday | part -$6.00');
  expect(sheet().textContent).toContain('only the parts of that split that match count here');
});

it('prints once everything is there', async () => {
  const print = vi.fn();
  vi.stubGlobal('print', print);
  const rows = [testRow(100)];
  const { promise, resolve } = Promise.withResolvers<TransactionTotals>();
  open('?q=tea', rows, { totals: () => promise });
  await screen.findByText('Loading every transaction of this list: 1 so far.');
  const button = await screen.findByRole<HTMLButtonElement>('button', {
    name: 'Print or save as PDF',
  });
  expect(button.disabled).toBe(true);
  resolve(totalsOf(rows));
  await totals();
  fireEvent.click(button);
  expect(print).toHaveBeenCalledOnce();
  const back = screen.getByRole('link', { name: 'Back to the transactions' });
  expect(back.getAttribute('href')).toBe('/transactions?q=tea');
});

it.each([
  ['a later page', (path: string, cursor: number) => path === '/api/transactions' && cursor > 0],
  ['the totals', (path: string) => path.endsWith('/totals')],
])('shows an error and no row when %s could not load', async (_, isBroken) => {
  let isDown = true;
  open('', many(700), { refuses: (path, cursor) => isDown && isBroken(path, cursor) });
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('The transactions could not load');
  expect(alert.textContent).toContain('The disk is full');
  expect(screen.queryByRole('table')).toBeNull();
  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Print or save as PDF' });
  expect(button.disabled).toBe(true);
  isDown = false;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await totals();
  expect(lines()).toHaveLength(700);
});

it('shows an error and no row when the names could not load', async () => {
  open('', many(3), { reference: () => refusal(400, 'down', 'No names today') });
  expect((await screen.findByRole('alert')).textContent).toContain('No names today');
  expect(screen.queryByRole('table')).toBeNull();
});

it('reads the list again when it changed on the way', async () => {
  const rows = many(3);
  // A row was added after the last page was read.
  const answers = [totalsOf(many(4)), totalsOf(rows)];
  const asked = open('', rows, { totals: () => answers.shift() as TransactionTotals });
  await waitFor(() => expect(lines()).toHaveLength(3), { timeout: 5000 });
  expect(asked).toHaveLength(4);
});

/**
 * A server on which a change can be made between two answers: from the answer with that number on it gives
 * `after`. Rows come two at a time.
 */
function changing(before: TransactionRow[], after: TransactionRow[], from: number) {
  let asked = 0;
  vi.stubGlobal('fetch', async (input: string) => {
    const isAfter = asked++ >= from;
    const rows = isAfter ? after : before;
    const { pathname, searchParams } = new URL(input, 'http://localhost');
    const start = Number(searchParams.get('cursor') ?? 0);
    const page = {
      items: rows.slice(start, start + 2),
      nextCursor: start + 2 < rows.length ? `${start + 2}` : null,
    };
    return Response.json(pathname.endsWith('/totals') ? totalsOf(rows) : page, {
      headers: { [changesHeader]: isAfter ? 'second' : 'first' },
    });
  });
}
const byDate = { id: 'date', desc: true } as const;
const wholeList = wholeListQuery({}, byDate, '2026-03-31', () => {});

const dated = (day: number, rest: Partial<TransactionRow> = {}) =>
  testRow(100 + day, { date: `2026-03-${10 + day}`, ...rest });
const inOrder = [dated(5), dated(4), dated(3), dated(2)];

it.each([
  // The one that moves was read on the first page already, so the count and the sums are the same.
  ['a row to another date', [dated(4), dated(3), dated(2), testRow(105, { date: '2026-03-01' })]],
  ['the balances from outside the list', inOrder.map((row) => ({ ...row, balance: 5 }))],
])('reads the list again when a change moved %s on the way', async (_, after) => {
  const before = inOrder.map((row) => ({ ...row, balance: 0 }));
  const later = after.map((row) => ({ ...row, balance: row.balance ?? 0 }));
  for (const from of [1, 2]) {
    changing(before, later, from);
    const reading = createQueryClient().fetchQuery({ ...wholeList, retry: false });
    await expect(reading, `after ${from}`).rejects.toThrow('kept changing');
  }
  changing(before, later, 1);
  const { rows } = await createQueryClient().fetchQuery({ ...wholeList, retryDelay: 0, retry: 1 });
  expect(rows).toEqual(later);
});

it('does not trust answers that are not sure of what they are up to', async () => {
  vi.stubGlobal('fetch', async (input: string) =>
    Response.json(
      input.includes('/totals') ? totalsOf(many(3)) : { items: many(3), nextCursor: null },
      { headers: { [changesHeader]: unsureState } },
    ),
  );
  const reading = createQueryClient().fetchQuery({ ...wholeList, retry: false });
  await expect(reading).rejects.toThrow('kept changing');
});

it.each([
  ['a row', totalsOf(many(4))],
  ['an amount', totalsOf([...many(2), testRow(1002, { amount: -5 })])],
])('gives no list when %s is not in it as it is in the totals', async (_, sums) => {
  vi.stubGlobal('fetch', async (input: string) =>
    Response.json(input.includes('/totals') ? sums : { items: many(3), nextCursor: null }),
  );
  const reading = createQueryClient().fetchQuery({ ...wholeList, retry: false });
  await expect(reading).rejects.toThrow('kept changing');
});

it('stops asking when the sheet is closed', async () => {
  const signals: (AbortSignal | null | undefined)[] = [];
  vi.stubGlobal('fetch', (input: string, { signal }: RequestInit) => {
    signals.push(signal);
    if (input.includes('/totals')) return new Promise(() => {});
    return Promise.resolve(Response.json({ items: many(3), nextCursor: null }));
  });
  const client = createQueryClient();
  void client.prefetchQuery(wholeList);
  await waitFor(() => expect(signals).toHaveLength(2));
  expect(signals.map((signal) => signal?.aborted)).toEqual([false, false]);
  await client.cancelQueries();
  expect(signals.map((signal) => signal?.aborted)).toEqual([true, true]);
});

it('keeps a sheet that could not be refreshed, and says on it that it may be old', async () => {
  const rows = many(3);
  let state = 'first';
  let isDown = false;
  let answer = Promise.withResolvers<TransactionTotals>();
  answer.resolve(totalsOf(rows));
  open('', rows, { state: () => state, refuses: () => isDown, totals: () => answer.promise });
  await totals();
  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Print or save as PDF' });
  expect(button.disabled).toBe(false);
  const notice = () => screen.queryByText(/^This list may be out of date/);
  expect(notice()).toBeNull();

  // Something changed elsewhere, which the page finds out on a return to it.
  state = 'second';
  isDown = true;
  document.dispatchEvent(new Event('visibilitychange'));
  await screen.findByRole('alert');
  expect(notice()?.className).not.toContain('hidden');
  expect(lines()).toHaveLength(3);
  await waitFor(() => expect(button.disabled).toBe(false));

  isDown = false;
  answer = Promise.withResolvers();
  const again = screen.getByRole<HTMLButtonElement>('button', { name: 'Try again' });
  expect(again.className).toContain('print:hidden');
  fireEvent.click(again);
  // What is there is of before for as long as this takes.
  await waitFor(() => expect(button.disabled).toBe(true));
  expect(again.disabled).toBe(true);
  answer.resolve(totalsOf(rows));
  await waitFor(() => expect(notice()).toBeNull());
  expect(button.disabled).toBe(false);

  state = 'third';
  answer = Promise.withResolvers();
  document.dispatchEvent(new Event('visibilitychange'));
  await waitFor(() => expect(button.disabled).toBe(true));
  // On screen nothing says so, as it is over in a moment.
  expect(notice()?.className).toContain('hidden print:block');
  expect(screen.queryByRole('alert')).toBeNull();
  answer.resolve(totalsOf(rows));
  await waitFor(() => expect(button.disabled).toBe(false));
  expect(notice()).toBeNull();
});

it('is read anew when a day begins, and has that day on it', async () => {
  browserAhead();
  const asked = open('?date=recent-1-month', [testRow(100)]);
  await totals();
  expect(sheet().textContent).toContain('Month to date: Apr 1, 2026 to Apr 30, 2026');
  expect(sheet().textContent).toContain('Printed Apr 30, 2026.');
  const before = asked.length;
  act(() => learnToday('2026-05-01'));
  expect(screen.queryByRole('table')).toBeNull();
  await totals();
  expect(asked.length).toBe(2 * before);
  expect(sheet().textContent).toContain('May 1, 2026 to May 1, 2026');
  expect(sheet().textContent).toContain('Printed May 1, 2026.');
});

it('says when nothing matches, and which part of the link it could not read', async () => {
  open('?q=tea&status=maybe', [], { totals: () => ({ count: 0, partly: 0, currencies: [] }) });
  await screen.findByText('No transaction fits this search and these filters.');
  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain('(status)');
});
