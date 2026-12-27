import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { TransactionRow, TransactionTotals } from '@/shared/transactions';
import { openPage, refusal } from '@/web/features/records/testing';
import { createQueryClient } from '@/web/lib/api';
import { browserAhead, testId } from '@/web/lib/testing';
import { printUrl, wholeListQuery } from './print-query';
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
  }: {
    totals?: () => TransactionTotals | Promise<TransactionTotals>;
    refuses?: (path: string, cursor: number) => boolean;
    reference?: () => unknown;
  } = {},
) {
  const asked: { path: string; query: Record<string, string> }[] = [];
  openPage(
    `/transactions/print${search}`,
    ({ path, query }) => {
      if (!path.startsWith('/api/transactions')) return null;
      asked.push({ path, query: Object.fromEntries(query) });
      const start = Number(query.get('cursor') ?? 0);
      if (refuses(path, start)) return refusal(400, 'down', 'The disk is full');
      if (path.endsWith('/totals')) return totals();
      const end = start + Number(query.get('limit'));
      return { items: rows.slice(start, end), nextCursor: end < rows.length ? `${end}` : null };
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

it.each([
  ['a row', totalsOf(many(4))],
  ['an amount', totalsOf([...many(2), testRow(1002, { amount: -5 })])],
])('gives no list when %s is not in it as it is in the totals', async (_, sums) => {
  vi.stubGlobal('fetch', async (input: string) =>
    Response.json(input.includes('/totals') ? sums : { items: many(3), nextCursor: null }),
  );
  const query = wholeListQuery({}, { id: 'date', desc: true }, '2026-03-31', () => {});
  await expect(createQueryClient().fetchQuery({ ...query, retry: false })).rejects.toThrow(
    'kept changing',
  );
});

it('says when nothing matches, and which part of the link it could not read', async () => {
  open('?q=tea&status=maybe', [], { totals: () => ({ count: 0, partly: 0, currencies: [] }) });
  await screen.findByText('No transaction fits this search and these filters.');
  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain('(status)');
});

it('has an address with the filter, and with the order when it is not the usual one', () => {
  const newest = { id: 'date', desc: true } as const;
  expect(printUrl({ text: 'tea', view: 'review' }, newest)).toBe(
    '/transactions/print?q=tea&view=review',
  );
  expect(printUrl({ accountIds: [testId(1)] }, { id: 'payee', desc: false })).toBe(
    `/transactions/print?account=${testId(1)}&sort=payee&order=asc`,
  );
});
