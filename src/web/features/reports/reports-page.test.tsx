import { createMemoryHistory } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resolveRange, today } from '@/shared/dates';
import { filterQuery } from '@/shared/filters';
import type { LedgerLine } from '@/shared/ledger';
import {
  buildReport,
  drillQuery,
  type ReportLinesPage,
  reportLines,
  reportQuery,
  sumLines,
} from '@/shared/reports';
import { App } from '@/web/app';
import { testId, testReference } from '@/web/lib/testing';
import { createAppRouter } from '@/web/router';

const food = testId(10);
const groceries = testId(11);
const car = testId(13);
const pay = testId(16);

const line = (id: number, amount: number, path: string[], rest: Partial<LedgerLine> = {}) => ({
  id: testId(id),
  transactionId: testId(id),
  parentId: null,
  accountId: testId(1),
  currency: 'CAD' as const,
  date: resolveRange({ kind: 'last-full', count: 1, unit: 'month' }, today()).to,
  amount,
  payeeId: null,
  payeeName: null,
  categoryId: path.at(-1) ?? null,
  rootCategoryId: path[0] ?? null,
  categoryPath: path,
  kind: path[0] === pay ? ('income' as const) : ('expense' as const),
  countsAs: path[0] === pay ? ('income' as const) : ('expense' as const),
  tagIds: [],
  notes: null,
  originalDescription: `Line ${id}`,
  status: 'cleared' as const,
  reviewed: true,
  flag: null,
  recurringOccurrenceId: null,
  planSection: null,
  inPlan: true,
  inReports: true,
  ...rest,
});
const base: LedgerLine[] = [
  line(101, -6000, [food, groceries], { tagIds: [testId(30), testId(31)] }),
  line(102, -1000, [food]),
  line(103, 500, [food]),
  line(104, -2500, [car], { tagIds: [testId(30)] }),
  line(105, 90000, [pay]),
];
const dollars = line(106, -700, [car], { currency: 'USD', accountId: testId(3) });

/** Answers as the server does, from these lines. The filter is not applied. */
function serve(lines: LedgerLine[]) {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input, 'http://localhost');
    asked.push(url.pathname + url.search);
    if (url.pathname === '/api/reference') return Response.json(testReference);
    const query = Object.fromEntries(url.searchParams);
    const config = reportQuery.parse(query);
    const { dates } = filterQuery.parse(query);
    const range = resolveRange(dates ?? { kind: 'all' }, today());
    if (url.pathname === '/api/reports') {
      return Response.json(buildReport(lines, config, testReference, range));
    }
    const drill = drillQuery.parse(query);
    const items = reportLines(lines, config, testReference, drill);
    const page: ReportLinesPage = {
      items,
      nextCursor: null,
      total: { amount: sumLines(items, config, drill.part), count: items.length },
      kinds: ['expense'],
      range,
    };
    return Response.json(page);
  });
  return asked;
}

function open(search = '') {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [`/reports${search}`] }));
  render(<App router={router} />);
  return () => router.state.location.search as Record<string, string | undefined>;
}

const table = (name: string) => screen.findByLabelText(name, { selector: 'table' });
const texts = (grid: HTMLElement) =>
  [...grid.querySelectorAll('tbody tr[data-row], tfoot tr')].map((row) =>
    [...row.querySelectorAll('td')]
      .map((cell) => cell.textContent)
      .filter(Boolean)
      .join(' | '),
  );
const choose = (name: string) => fireEvent.click(screen.getByRole('radio', { name }));

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('starts with last month by category, and opens a category into its parts', async () => {
  const asked = serve(base);
  open();
  const grid = await table('Spending by category, CAD');
  expect(texts(grid)).toEqual([
    'Food | $65.00 | 72.2% | 3',
    'Car | $25.00 | 27.8% | 1',
    'Total | $90.00 | 4',
  ]);
  expect(asked.find((url) => url.startsWith('/api/reports?'))).toContain('date=last-1-month');
  fireEvent.click(within(grid).getByRole('button', { name: 'Show parts of Food' }));
  expect(texts(grid).slice(1, 3)).toEqual([
    'Groceries | $60.00 | 66.7% | 1',
    'Food, no sub-category | $5.00 | 5.6% | 2',
  ]);
  expect(screen.getByRole('figure', { name: 'Spending by category' })).toBeTruthy();
});

it('keeps every setting in the URL, and leaves out the ones that change nothing', async () => {
  serve(base);
  const search = open();
  await table('Spending by category, CAD');
  expect(screen.queryByRole('radio', { name: 'Over time' })).toBeNull();
  choose('Tag');
  const tags = await table('Spending by tag, CAD');
  expect(texts(tags)).toEqual([
    'Cottage | $85.00 | 94.4% | 2',
    'Work | $60.00 | 66.7% | 1',
    'Untagged | $5.00 | 5.6% | 2',
    'Total | $90.00 | 4',
  ]);
  expect(screen.getByText(/counts once in the total/)).toBeTruthy();
  // Tags overlap, so they have no shares of a whole, and no levels either.
  expect(screen.queryByRole('radio', { name: 'Donut' })).toBeNull();
  expect(screen.queryByRole('radio', { name: 'Sub-categories' })).toBeNull();
  choose('Income');
  await table('Income by tag, CAD');
  expect(search()).toMatchObject({ by: 'tag', type: 'income' });
  expect(screen.queryByRole('radio', { name: 'Shown apart' })).toBeNull();
});

it('shows refunds apart when asked to, with lines of their own', async () => {
  serve(base);
  const search = open('?refunds=separate');
  const grid = await table('Spending by category, CAD');
  expect(texts(grid)[0]).toBe('Food | $70.00 | 73.7% | $5.00 | 2');
  fireEvent.click(within(grid).getByRole('button', { name: '$5.00' }));
  const panel = await screen.findByRole('dialog', { name: 'Refunds: Food' });
  expect(await within(panel).findByText('1 line')).toBeTruthy();
  expect(search()).toMatchObject({ currency: 'CAD', part: 'refunds', group: food });
});

it('shows income, spending and net for each period, for the last 12 months at first', async () => {
  serve(base);
  open('?type=net');
  const grid = await table('Net income by month, CAD');
  const rows = texts(grid);
  expect(rows).toHaveLength(13);
  expect(rows[10]).toMatch(/^\w{3} \d{4} \| \$900\.00 \| \$90\.00 \| \$810\.00$/);
  expect(rows[12]).toBe('Total | $900.00 | $90.00 | $810.00');
  expect(screen.getByRole('figure', { name: 'Income, spending and net income' })).toBeTruthy();
  expect(screen.queryByRole('radio', { name: 'Payee' })).toBeNull();
  // A month without lines has nothing to open.
  expect(within(grid).queryByRole('button', { name: '$0.00' })).toBeNull();
  fireEvent.click(within(grid).getByRole('button', { name: '$90.00' }));
  expect(await screen.findByRole('dialog', { name: 'Spending' })).toBeTruthy();
});

it('opens the lines behind a row, and links to the same ones in the register', async () => {
  serve(base);
  const search = open(`?category=${groceries}&q=line`);
  const grid = await table('Spending by category, CAD');
  fireEvent.click(within(grid).getByText('Food'));
  const panel = await screen.findByRole('dialog', { name: 'Spending: Food' });
  expect(texts(await within(panel).findByRole('grid')).map((text) => text.split(' | ')[1])).toEqual(
    ['Line 101', 'Line 102', 'Line 103'],
  );
  const link = within(panel).getByRole('link', { name: 'Open in Transactions' });
  const { pathname, searchParams } = new URL(link.getAttribute('href') ?? '', 'http://localhost');
  expect(pathname).toBe('/transactions');
  expect(Object.fromEntries(searchParams)).toEqual({
    q: 'line',
    account: `${testId(1)}.${testId(2)}`,
    category: groceries,
    date: 'last-1-month',
    kind: 'expense',
  });
  fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(search().q).toBe('line');
  expect([search().currency, search().group]).toEqual([undefined, undefined]);
});

it('opens what a chart adds up as everything else', async () => {
  const lines = Array.from({ length: 9 }, (_, index) =>
    line(200 + index, -1000 + index, [food], {
      payeeId: testId(300 + index),
      payeeName: `Payee ${index}`,
    }),
  );
  serve(lines);
  open('?by=payee');
  const chart = await screen.findByRole('figure', { name: 'Spending by payee' });
  const row = within(chart).getByRole('row', { name: /^Everything else/ });
  fireEvent.click(within(row).getByRole('button', { name: '$19.85' }));
  const panel = await screen.findByRole('dialog', { name: 'Spending: everything else' });
  expect(await within(panel).findByText('2 lines')).toBeTruthy();
  expect(within(panel).getByText('$19.85')).toBeTruthy();
});

it('keeps currencies apart, each with its own chart and table', async () => {
  serve([...base, dollars]);
  open();
  const cad = await screen.findByRole('region', { name: 'Canadian dollars' });
  const usd = screen.getByRole('region', { name: 'US dollars' });
  expect(cad.textContent).toContain('$90.00');
  expect(within(usd).getByRole('figure', { name: 'Spending by category, USD' })).toBeTruthy();
  expect(texts(within(usd).getByRole('grid'))).toEqual([
    'Car | US$7.00 | 100.0% | 1',
    'Total | US$7.00 | 1',
  ]);
});

it('keeps the dates when the filters are cleared', async () => {
  serve(base);
  const search = open('?date=recent-3-month&q=tea');
  await table('Spending by category, CAD');
  expect(screen.queryByText(/^Date:/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
  await waitFor(() => expect(search().q).toBeUndefined());
  expect(search().date).toBe('recent-3-month');
});

it('says when there is nothing to report, and when it could not be read', async () => {
  serve([]);
  open();
  expect(await screen.findByRole('heading', { name: 'Nothing to report' })).toBeTruthy();
  cleanup();
  const refusal = { error: { code: 'invalid', message: 'No' } };
  vi.stubGlobal('fetch', async () => Response.json(refusal, { status: 400 }));
  open();
  expect(await screen.findByRole('heading', { name: 'The report could not load' })).toBeTruthy();
});
