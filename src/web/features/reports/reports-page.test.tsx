import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { addPeriods, periodOf, periodRange, resolveRange, today } from '@/shared/dates';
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
import { openPage, refusal, scrollToEnd, serveLongList } from '@/web/features/records/testing';
import { createQueryClient } from '@/web/lib/api';
import { formatDate } from '@/web/lib/date-text';
import { testId, testReference } from '@/web/lib/testing';
import { createAppRouter } from '@/web/router';
import { LinesTable } from './lines-panel';
import { periodLabel } from './report-search';

const food = testId(10);
const groceries = testId(11);
const car = testId(13);
const pay = testId(16);
const lastMonth = addPeriods(periodOf(today(), 'month'), -1);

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
function serve(lines: LedgerLine[], since = '2000-01-01') {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input, 'http://localhost');
    asked.push(url.pathname + url.search);
    if (url.pathname === '/api/reference') return Response.json(testReference);
    if (url.pathname === '/api/reports/saved') return Response.json([]);
    const query = Object.fromEntries(url.searchParams);
    const config = reportQuery.parse(query);
    const { dates } = filterQuery.parse(query);
    const range = resolveRange(dates ?? { kind: 'all' }, today());
    if (url.pathname === '/api/reports') {
      return Response.json({ ...buildReport(lines, config, testReference, range), since });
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
  // The first test here loads the whole app, which takes long on a busy machine.
  const grid = await screen.findByLabelText(
    'Spending by category, CAD',
    { selector: 'table' },
    { timeout: 25_000 },
  );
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
}, 30_000);

it('rounds a share once, from the exact one', async () => {
  // 92.447%, which would be 92.5% by way of 92.45%.
  serve([line(101, -92447, [food]), line(102, -7553, [car])]);
  open();
  expect(texts(await table('Spending by category, CAD'))).toEqual([
    'Food | $924.47 | 92.4% | 1',
    'Car | $75.53 | 7.6% | 1',
    'Total | $1,000.00 | 2',
  ]);
});

it('sorts shares that look the same by what is behind them', async () => {
  // 47.15%, 26.44% and 26.41%.
  serve([line(101, -4715, []), line(102, -2644, [food]), line(103, -2641, [car])]);
  open();
  const grid = await table('Spending by category, CAD');
  const inOrder = (direction: string) => {
    fireEvent.click(within(grid).getByRole('button', { name: 'Share of total' }));
    const head = within(grid).getByRole('columnheader', { name: 'Share of total' });
    expect(head.getAttribute('aria-sort')).toBe(direction);
    return texts(grid)
      .slice(0, 3)
      .map((row) => row.split(' | ').slice(0, 3).join(' '));
  };
  const largestFirst = ['Uncategorised $47.15 47.2%', 'Food $26.44 26.4%', 'Car $26.41 26.4%'];
  expect(inOrder('descending')).toEqual(largestFirst);
  expect(inOrder('ascending')).toEqual(largestFirst.toReversed());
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
  expect(screen.queryByText(/^No donut here:/)).toBeNull();
  // A month without lines has nothing to open.
  expect(within(grid).queryByRole('button', { name: '$0.00' })).toBeNull();
  fireEvent.click(within(grid).getByRole('button', { name: '$90.00' }));
  expect(await screen.findByRole('dialog', { name: 'Spending' })).toBeTruthy();
});

it('opens the lines behind a figure from its link, and links to the same ones in the register', async () => {
  serve(base);
  const search = open(`?category=${groceries}&q=line&currency=CAD&group=${food}`);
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
    counts: 'expense',
  });
  fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(search().q).toBe('line');
  expect([search().currency, search().group]).toEqual([undefined, undefined]);
});

it('says that the lines could not load without the names of their categories', async () => {
  let isDown = true;
  vi.stubGlobal('fetch', async () =>
    isDown ? refusal(400, 'down', 'Down') : Response.json(testReference),
  );
  const items = [line(101, -100, [car]), line(102, -100, [])];
  const lines = { data: { pages: [{ items }], pageParams: [undefined] }, isPending: false };
  const { container } = render(
    <QueryClientProvider client={createQueryClient()}>
      <LinesTable label="Lines" currency="CAD" lines={lines as never} />
    </QueryClientProvider>,
  );
  expect(container.textContent).not.toContain('Uncategorised');
  await screen.findByText('The lines could not load');
  expect(container.textContent).not.toContain('Uncategorised');
  isDown = false;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(texts(await screen.findByRole('grid')).map((text) => text.split(' | ')[2])).toEqual([
    'Car',
    'Uncategorised',
  ]);
});

it('asks for more lines only once the ones above are up to date', async () => {
  const list = serveLongList((id) => line(id, -100, [car]), {
    ...{ total: { amount: 20_100, count: 201 }, kinds: ['expense'], range: periodRange(lastMonth) },
  });
  openPage('/reports?currency=CAD', ({ path, query }) =>
    path === '/api/reports/lines' ? list.answer(query) : refusal(400, 'down', 'Down'),
  );
  const panel = await screen.findByRole('dialog', { name: 'Spending' });
  await within(panel).findByText('Line 1000');
  await list.startRefresh();
  scrollToEnd(within(panel).getByRole('grid'));
  await within(panel).findByText('Loading more rows…');
  expect(list.asked).toEqual([null, null]);
  list.finish();
  await within(panel).findByText('Line 2000');
  expect(list.asked).toEqual([null, null, 'next']);
});

it.each([
  {
    chart: 'time',
    figure: '$65.00',
    title: 'Spending: Food',
    count: '3 lines',
    drill: { group: food, period: lastMonth },
  },
  {
    chart: 'net',
    figure: '$900.00',
    title: 'Income',
    count: '1 line',
    drill: { part: 'income', period: lastMonth },
  },
  {
    chart: 'net',
    figure: '$90.00',
    title: 'Spending',
    count: '4 lines',
    drill: { part: 'spending', period: lastMonth },
  },
  {
    chart: 'net',
    figure: '$810.00',
    title: 'Net income',
    count: '5 lines',
    drill: { period: lastMonth },
  },
])('opens $title from its figure in the chart: $chart', async (wanted) => {
  serve(base);
  const isNet = wanted.chart === 'net';
  const search = open(`?date=last-3-month${isNet ? '&type=net' : `&chart=${wanted.chart}`}`);
  const chart = await screen.findByRole('figure', { name: /^(Spending by|Income, spending)/ });
  const row = within(chart).getAllByRole('row').at(-1) as HTMLElement;
  fireEvent.click(within(row).getByRole('button', { name: wanted.figure }));
  const panel = await screen.findByRole('dialog', { name: wanted.title });
  expect(await within(panel).findByText(wanted.count)).toBeTruthy();
  expect(within(panel).getAllByText(wanted.figure).length).toBeGreaterThan(0);
  const { currency, period, part, group } = search();
  expect({ currency, period, part, group }).toEqual({
    currency: 'CAD',
    part: undefined,
    group: undefined,
    ...wanted.drill,
  });
});

it('has nothing to press in the net income chart for a figure without lines', async () => {
  // Nothing was earned, and as much came back as was spent.
  const first = `${addPeriods(lastMonth, -2)}-10`;
  serve([line(119, -100, [car], { date: first }), line(120, -4000, [car]), line(121, 4000, [car])]);
  open('?type=net&date=last-3-month');
  const chart = await screen.findByRole('figure', { name: 'Income, spending and net income' });
  const [, , empty, last] = within(chart).getAllByRole('row') as HTMLElement[];
  expect(within(empty as HTMLElement).queryAllByRole('button')).toEqual([]);
  // Two lines make up this zero, and only the net figure stands for both.
  const [net, ...others] = within(last as HTMLElement).getAllByRole('button');
  expect(others).toEqual([]);
  fireEvent.click(net as HTMLElement);
  const panel = await screen.findByRole('dialog', { name: 'Net income' });
  expect(await within(panel).findByText('2 lines')).toBeTruthy();
});

it('says that there is nothing to chart when all there is comes to zero', async () => {
  serve([line(120, -4000, [car]), line(121, 4000, [car])]);
  open('?chart=bars');
  expect(texts(await table('Spending by category, CAD'))).toEqual([
    'Car | $0.00 | – | 2',
    'Total | $0.00 | 2',
  ]);
  expect(screen.getByText('Nothing to chart for this period.')).toBeTruthy();
});

it('says the same for net income that is zero in every period', async () => {
  serve([line(120, -4000, [car]), line(121, 4000, [car])]);
  open('?type=net&date=last-3-month');
  expect(await screen.findByText('Nothing to chart for this period.')).toBeTruthy();
  expect(screen.queryByRole('figure', { name: 'Income, spending and net income' })).toBeNull();
});

it('has no donut when more came back than was spent in a group, and says why', async () => {
  serve([...base, line(107, 6000, [car])]);
  const search = open('?chart=donut');
  const chart = await screen.findByRole('figure', { name: 'Spending by category' });
  const heads = within(chart).getAllByRole('columnheader');
  expect(heads.map(({ textContent }) => textContent)).toEqual(['Category', 'Value']);
  expect(within(chart).getByRole('button', { name: '-$35.00' })).toBeTruthy();
  expect(screen.queryByRole('radio', { name: 'Donut' })).toBeNull();
  expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Bars' }).checked).toBe(true);
  expect(screen.getByText(/^No donut here:/)).toBeTruthy();
  expect(texts(await table('Spending by category, CAD'))).toEqual([
    'Food | $65.00 | – | 3',
    'Car | -$35.00 | – | 2',
    'Total | $30.00 | 5',
  ]);
  // The choice stays, for dates where a donut can be drawn.
  expect(search().chart).toBe('donut');
  choose('Shown apart');
  await waitFor(() => expect(screen.getByRole('radio', { name: 'Donut' })).toBeTruthy());
  expect(screen.queryByText(/^No donut here:/)).toBeNull();
});

it('says when the register cannot be narrowed to the same lines', async () => {
  serve(base);
  open(`?tag=${testId(30)}&by=tag&currency=CAD&group=${testId(31)}`);
  const panel = await screen.findByRole('dialog', { name: /^Spending: / });
  expect(await within(panel).findByRole('link', { name: 'Open in Transactions' })).toBeTruthy();
  expect(within(panel).getByText(/cannot be narrowed to exactly these lines/)).toBeTruthy();
  cleanup();
  open('?by=payee&currency=CAD&group=none');
  const other = await screen.findByRole('dialog', { name: 'Spending: No payee' });
  expect(await within(other).findByText('That list shows splits whole.')).toBeTruthy();
  const link = within(other).getByRole('link', { name: 'Open in Transactions' });
  expect(link.getAttribute('href')).toContain('payee=none');
  expect(within(other).queryByText(/cannot be narrowed/)).toBeNull();
});

it('does not link to the register for a figure without lines', async () => {
  serve(base);
  for (const search of ['period=2025-Q1', 'period=2025', 'part=refunds&type=income']) {
    open(`?date=2025-01-01..2026-12-31&currency=CAD&${search}`);
    const panel = await screen.findByRole('dialog');
    expect(await within(panel).findByText('0 lines'), search).toBeTruthy();
    expect(within(panel).queryByRole('link', { name: 'Open in Transactions' }), search).toBeNull();
    cleanup();
  }
});

it('does not link to the register for a figure that it could have, but has no lines', async () => {
  serve(base);
  // The register could list this month. There is nothing in it.
  open('?date=2020-01-01..2020-12-31&currency=CAD&period=2020-03');
  const panel = await screen.findByRole('dialog');
  expect(await within(panel).findByText('0 lines')).toBeTruthy();
  expect(within(panel).queryByRole('link', { name: 'Open in Transactions' })).toBeNull();
});

it('does not link to the register for a period outside the dates of the report', async () => {
  serve(base);
  open('?date=2026-03-01..2026-04-30&currency=CAD&period=2026-01');
  const panel = await screen.findByRole('dialog', { name: 'Spending' });
  expect(await within(panel).findByText('0 lines')).toBeTruthy();
  expect(within(panel).queryByRole('link')).toBeNull();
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
  expect(texts(within(usd).getByRole('grid', { name: 'Spending by category, USD' }))).toEqual([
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

/** Two months of lines, and one today, in the month that is still going on. */
const twoMonthsAgo = periodRange(addPeriods(lastMonth, -1)).from;
const overTime = [
  ...base,
  line(130, -3000, [food, groceries], { date: twoMonthsAgo }),
  line(131, -1100, [food], { date: today() }),
];
/** The rows of a table on the sheet for paper, names included. */
const paperRows = (table: HTMLElement) =>
  [...table.querySelectorAll('tbody tr')].map((row) =>
    [...row.children]
      .map((cell) => cell.textContent)
      .filter(Boolean)
      .join(' | '),
  );
const focused = () => document.activeElement?.getAttribute('aria-label') ?? '';

it('has a table with a column per period, where every figure opens its lines', async () => {
  serve(overTime);
  const search = open('?view=matrix&date=recent-3-month');
  const grid = await table('Spending by category per month, CAD');
  const [before, last, now] = [-2, -1, 0].map((by) =>
    periodLabel(addPeriods(periodOf(today(), 'month'), by)),
  );
  const heads = within(grid).getAllByRole('columnheader');
  expect(heads.map(({ textContent }) => textContent)).toEqual([
    'Category',
    'Total',
    'Average',
    'Trend',
    before,
    last,
    now,
  ]);
  // The average leaves out the month in progress: (30.00 + 65.00) / 2, not 106.00 / 3.
  expect(texts(grid)).toEqual([
    `$106.00 | $47.50 | Highest in ${last} | $30.00 | $65.00 | $11.00`,
    `$25.00 | $12.50 | Highest in ${last} | – | $25.00 | –`,
    `$131.00 | $60.00 | Highest in ${last} | $30.00 | $90.00 | $11.00`,
  ]);
  expect(screen.getByText(/^Averages are over 2 full months: .* still in progress/)).toBeTruthy();
  expect(within(grid).getByRole('rowheader', { name: 'Car' })).toBeTruthy();

  fireEvent.click(within(grid).getByRole('button', { name: 'Food, average: $47.50' }));
  const panel = await screen.findByRole('dialog', { name: 'Spending: Food' });
  expect(await within(panel).findByText('4 lines')).toBeTruthy();
  expect(within(panel).getByText(/on average over 2 months/).textContent).toContain('$47.50');
  expect(search().period).toBe(`${addPeriods(lastMonth, -1)}..${lastMonth}`);
  fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(within(grid).getByRole('button', { name: `Total, ${last}: $90.00` }));
  const total = await screen.findByRole('dialog', { name: 'Spending' });
  expect(await within(total).findByText('4 lines')).toBeTruthy();
});

it('moves through that table with the arrow keys, from one stop for Tab', async () => {
  serve(overTime);
  open('?view=matrix&date=recent-3-month');
  const grid = await table('Spending by category per month, CAD');
  expect(grid.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
  const key = (name: string, more = {}) =>
    fireEvent.keyDown(document.activeElement as Element, { key: name, ...more });
  const name = within(grid).getByRole('button', { name: 'Food' });
  name.focus();
  fireEvent.click(name);
  expect(name.getAttribute('aria-expanded')).toBe('true');
  key('ArrowDown');
  key('ArrowRight');
  expect(focused()).toBe('Groceries, total: $90.00');
  key('End', { ctrlKey: true });
  expect(focused()).toMatch(/^Total, .*: \$11\.00$/);
  key('ArrowDown');
  key('ArrowRight');
  expect(focused()).toMatch(/^Total, .*: \$11\.00$/);
  key('Home', { ctrlKey: true });
  expect(document.activeElement).toBe(name);
  expect(grid.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
});

it('has the refunds as a row of their own, and says how tags add up', async () => {
  serve(overTime);
  open('?view=matrix&date=recent-3-month&refunds=separate&by=tag');
  const grid = await table('Spending by tag per month, CAD');
  const rows = [...grid.querySelectorAll('tfoot tr')].map((row) => row.textContent);
  expect(rows[0]).toMatch(/^Refunds\$5\.00\$2\.50/);
  expect(rows[1]).toMatch(/^Total\$136\.00/);
  expect(screen.getByText(/counts once in the total/)).toBeTruthy();
  fireEvent.click(within(grid).getByRole('button', { name: 'Refunds, total: $5.00' }));
  expect(await screen.findByRole('dialog', { name: 'Refunds' })).toBeTruthy();
});

it('says so when it counts what is normally left out, and marks where', async () => {
  const hidden = { inReports: false, countsAs: null };
  serve([...base, line(140, -4000, [car], hidden), line(141, 533, [pay], hidden)]);
  const search = open();
  await table('Spending by category, CAD');
  expect(screen.queryByRole('note')).toBeNull();
  fireEvent.click(screen.getByRole('switch', { name: 'Count what is left out of reports' }));
  const note = await screen.findByRole('note');
  expect(note.textContent).toMatch(
    /^Counts what you leave out of reports\. 1 line here is normally .* transfer/,
  );
  expect(search().excluded).toBe('show');
  const grid = await table('Spending by category, CAD');
  const marked = within(grid).getByText('Has 1 line normally left out').closest('tr');
  expect(marked?.textContent).toMatch(/^Car/);
});

it('links to what is normally left out as well, once the report counts it', async () => {
  const hidden = { inReports: false, countsAs: null };
  serve([...base, line(140, -4000, [car], hidden)]);
  const linkIn = async (search: string) => {
    open(`?${search}&date=2026-01-01..2026-12-31&currency=CAD&group=${car}`);
    const panel = await screen.findByRole('dialog');
    const link = await within(panel).findByRole('link', { name: 'Open in Transactions' });
    return new URL((link as HTMLAnchorElement).href).searchParams;
  };
  const usual = await linkIn('type=spending');
  expect([usual.get('counts'), usual.get('kind')]).toEqual(['expense', null]);
  cleanup();
  const shown = await linkIn('excluded=show');
  expect([shown.get('counts'), shown.get('reports'), shown.get('kind')]).toEqual([
    null,
    null,
    'expense',
  ]);
});

it('says beside the payee that a line behind a figure is normally left out', async () => {
  serve([...base, line(140, -4000, [car], { inReports: false, countsAs: null })]);
  open(`?excluded=show&date=2026-01-01..2026-12-31&currency=CAD&group=${car}`);
  const panel = await screen.findByRole('dialog');
  const mark = await within(panel).findByText('Normally left out');
  expect(mark.closest('td')?.textContent).toBe('Line 140, Normally left out');
});

it('counts a refund that is normally left out where refunds are shown apart', async () => {
  serve([line(142, 533, [food], { inReports: false, countsAs: null })]);
  open('?excluded=show&refunds=separate&view=matrix&date=recent-3-month');
  const grid = await table('Spending by category per month, CAD');
  expect(screen.getByRole('note').textContent).toContain('1 line here is normally not');
  const marks = within(grid).getAllByText('Has 1 line normally left out');
  expect(marks.map((mark) => mark.closest('tr')?.textContent)).toEqual([
    expect.stringMatching(/^Refunds.*\$5\.33/),
  ]);
  choose('Totals');
  const totals = await table('Spending by category, CAD');
  expect(
    within(totals).getByText('Has 1 line normally left out').closest('tr')?.textContent,
  ).toMatch(/^Food/);
});

it('has a way past the chart, and is not a table with rows missing on paper', async () => {
  serve(overTime);
  open('?view=matrix&date=recent-3-month');
  const grid = await table('Spending by category per month, CAD');
  fireEvent.click(screen.getByRole('button', { name: 'Skip to the table' }));
  expect(document.activeElement).toBe(within(grid).getByRole('button', { name: 'Food' }));
  expect(grid.closest('.print\\:hidden')).toBeTruthy();
  expect(
    screen.getByText(/months: .* to .*\. No filters\. .* choose Export, then Print view/),
  ).toBeTruthy();
  choose('Totals');
  const totals = await table('Spending by category, CAD');
  fireEvent.click(screen.getByRole('button', { name: 'Skip to the table' }));
  expect(document.activeElement).toBe(totals);
});

it('says on paper what it is narrowed to, and prints no panel and no note on the chart', async () => {
  serve([...base, line(107, 6000, [car])]);
  open(`?category=${food}&q=line&chart=donut&currency=CAD`);
  const panel = await screen.findByRole('dialog', { name: 'Spending' });
  expect(panel.className).toContain('print:hidden');
  const overlay = document.querySelector('[data-slot=sheet-overlay]');
  expect(overlay?.className).toContain('print:hidden');
  const link = await within(panel).findByRole('link', { name: 'Open in Transactions' });
  // Two classes for one border: the later one in the style sheet would win, and hide it.
  expect(link.className).not.toContain('border-transparent');
  const scope = await screen.findByText(/^Spending by category\./);
  await waitFor(() => expect(scope.textContent).toMatch(/month: .+ to .+\. Text: “line”/));
  expect(scope.textContent).toContain('“line”. Category: Food. This page has totals only');
  expect(screen.getByText(/^No donut here:/).className).toContain('print:hidden');
});

it('prints the whole table, with every sub-category open', async () => {
  serve(overTime);
  open('/print?view=matrix&date=recent-3-month&q=line&refunds=separate');
  const totals = await table('Spending by category, per month, CAD');
  expect(texts(totals)).toEqual([]);
  expect(paperRows(totals)).toEqual([
    'Food | $111.00 | $50.00 | 4',
    'Groceries | $90.00 | $45.00 | 2',
    'Food, no sub-category | $21.00 | $5.00 | 2',
    'Car | $25.00 | $12.50 | 1',
    'Refunds | $5.00 | $2.50',
    'Total | $136.00 | $62.50 | 5',
  ]);
  const first = periodLabel(addPeriods(lastMonth, -1));
  const months = await table(`Spending by category, per month, CAD, from ${first}`);
  expect(within(months).getAllByRole('columnheader')).toHaveLength(4);
  expect(paperRows(months)).toEqual([
    'Food | $30.00 | $70.00 | $11.00',
    'Groceries | $30.00 | $60.00 | –',
    'Food, no sub-category | – | $10.00 | $11.00',
    'Car | – | $25.00 | –',
    'Refunds | $0.00 | $5.00 | $0.00',
    'Total | $30.00 | $95.00 | $11.00',
  ]);
  const sheet = screen.getByRole('article');
  expect(sheet.textContent).toMatch(/Recent 3 months: .* to .*Text: “line”/);
  expect(within(sheet).queryAllByRole('link')).toEqual([]);
  expect(screen.getByRole('link', { name: 'Back to the report' }).getAttribute('href')).toContain(
    'view=matrix',
  );
  const print = vi.fn();
  vi.stubGlobal('print', print);
  fireEvent.click(screen.getByRole('button', { name: 'Print or save as PDF' }));
  expect(print).toHaveBeenCalledOnce();
});

it('takes averages from where the records begin, on screen and on paper', async () => {
  const [before, last] = [-2, -1].map((by) => addPeriods(periodOf(today(), 'month'), by));
  const since = `${before}-02`;
  serve(overTime, since);
  open('?view=matrix&date=recent-3-month');
  const grid = await table('Spending by category per month, CAD');
  // Without the month they begin in: 65.00, and not (30.00 + 65.00) / 2.
  expect(texts(grid)[0]).toContain('$106.00 | $65.00 | ');
  const note = `Averages are over one full month: ${periodLabel(last ?? '')}.`;
  expect(screen.getByText(/^Averages are/).textContent).toContain(note);
  expect(screen.getByText(/^Averages are/).textContent).toContain(
    `The records begin on ${formatDate(since)}.`,
  );
  cleanup();
  serve(overTime, since);
  open('/print?view=matrix&date=recent-3-month');
  await screen.findByText(new RegExp(`^${note}`));
  expect(document.body.textContent).toContain('$65.00');
  expect(document.body.textContent).not.toContain('$47.50');
  cleanup();
  serve(overTime, `${last}-02`);
  open('?view=matrix&date=recent-3-month');
  expect(
    await screen.findByText(/^There are no averages, .* a full month of records/),
  ).toBeTruthy();
});

it('prints refunds as a column beside totals, and names the periods of its averages', async () => {
  serve(overTime);
  open('/print?date=recent-3-month&refunds=separate');
  const totals = await table('Spending by category, CAD');
  expect(paperRows(totals)[0]).toBe('Food | $111.00 | 81.6% | $5.00 | 4');
  expect(paperRows(totals).at(-1)).toBe('Total | $136.00 | – | $5.00 | 5');
  cleanup();
  open('/print?type=net&date=recent-3-month');
  const net = await table('Net income, per month, CAD');
  expect(paperRows(net).slice(-2)).toEqual([
    'Total | $900.00 | $131.00 | $769.00',
    'Average per full month | $450.00 | $60.00 | $390.00',
  ]);
  expect(screen.getByText(/^Averages are over 2 full months: /)).toBeTruthy();
});
