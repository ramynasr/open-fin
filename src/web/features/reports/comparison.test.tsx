import { createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compareReports } from '@/shared/compared-report';
import { compareQuery, compareRange } from '@/shared/comparison';
import { resolveRange } from '@/shared/dates';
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
import type { SavedReport } from '@/shared/saved-reports';
import { App } from '@/web/app';
import { PrivacyProvider } from '@/web/components/money';
import { testId, testReference } from '@/web/lib/testing';
import { createAppRouter } from '@/web/router';
import { ComparisonChart } from './comparison';

const food = testId(10);
const groceries = testId(11);
const car = testId(13);
const pay = testId(16);

const line = (id: number, date: string, amount: number, path: string[], rest = {}): LedgerLine => ({
  ...{ id: testId(id), transactionId: testId(id), parentId: null, accountId: testId(1) },
  ...{ currency: 'CAD', date, amount, payeeId: null, payeeName: null },
  ...{ categoryId: path.at(-1) ?? null, rootCategoryId: path[0] ?? null, categoryPath: path },
  kind: path[0] === pay ? 'income' : 'expense',
  countsAs: path[0] === pay ? 'income' : 'expense',
  ...{ tagIds: [], notes: null, originalDescription: `Line ${id}`, status: 'cleared' },
  ...{ reviewed: true, flag: null, recurringOccurrenceId: null, planSection: null },
  ...{ inPlan: true, inReports: true },
  ...rest,
});
const lines = [
  line(101, '2026-05-02', -6000, [food, groceries]),
  line(102, '2026-05-03', -1500, [food]),
  line(103, '2026-05-04', 90000, [pay]),
  line(104, '2026-04-05', -5000, [food, groceries]),
  line(105, '2026-04-06', -2500, [car]),
  line(106, '2026-04-07', 80000, [pay]),
  // Not in the first 17 days of April.
  line(107, '2026-04-18', -70000, [car]),
];

/**
 * Answers as the server does, from these lines, of which the first is from the day `since`. For the
 * server it is the day `on`, which may not be that of the browser.
 */
function serve(
  lines: LedgerLine[],
  since = '2020-01-01',
  saved: SavedReport[] = [],
  on = '2026-05-17',
) {
  const asked: URL[] = [];
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input, 'http://localhost');
    asked.push(url);
    if (url.pathname === '/api/reference') return Response.json(testReference);
    if (url.pathname === '/api/reports/saved') return Response.json(saved);
    const query = Object.fromEntries(url.searchParams);
    const config = reportQuery.parse(query);
    const dates = filterQuery.parse(query).dates ?? { kind: 'all' as const };
    const range = resolveRange(dates, on);
    if (url.pathname === '/api/reports') {
      const { compare } = compareQuery.parse(query);
      const build = (range: Parameters<typeof buildReport>[3]) => ({
        ...buildReport(lines, config, testReference, range),
        ...{ since, today: on },
      });
      if (!compare) return Response.json(build(range));
      const { range: now, ...found } = compareRange(dates, compare, on, since);
      const comparison = { compare, ...found };
      return Response.json(
        found.other
          ? compareReports(build(now), build(found.other), comparison)
          : { ...build(now), comparison },
      );
    }
    const drill = drillQuery.parse(query);
    const items = reportLines(lines, config, testReference, drill, range);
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
const byCategory = 'Spending by category, compared, CAD';
const texts = (grid: HTMLElement) =>
  [...grid.querySelectorAll('tbody tr[data-row], tfoot tr')].map((row) =>
    [...row.querySelectorAll('td')]
      .map((cell) => cell.textContent)
      .filter(Boolean)
      .join(' | '),
  );
const inRow = (grid: HTMLElement, name: string) =>
  within(within(grid).getByText(name).closest('tr') as HTMLElement);
const register = (panel: HTMLElement) => {
  const link = within(panel).getByRole('link', { name: 'Open in Transactions' });
  return new URL(link.getAttribute('href') ?? '', 'http://localhost').searchParams;
};
async function choose(option: string) {
  fireEvent.click(await screen.findByRole('combobox', { name: 'Compare with' }));
  const item = await screen.findByRole('option', { name: option });
  // The list ignores a click that did not begin on it.
  fireEvent.pointerDown(item);
  fireEvent.click(item);
  await waitFor(() => expect(screen.queryByRole('option')).toBeNull());
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-05-17T12:00:00') });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('sets this month to date beside the same days of the last one', async () => {
  serve(lines);
  open('?date=recent-1-month&compare=prior');
  const grid = await table(byCategory);
  expect(texts(grid)).toEqual([
    'Food | $75.00 | 100.0% | $50.00 | Up $25.00 (50.0%)',
    'Car | $0.00 | 0.0% | $25.00 | Down $25.00 (100.0%)',
    'Total | $75.00 | $75.00 | No change, $0.00',
  ]);
  expect(screen.getByRole('note').textContent).toBe(
    'May 1, 2026 to May 17, 2026, compared with the prior period, Apr 1, 2026 to Apr 17, 2026.',
  );
  // The chart takes the place of the others, with the same figures.
  const chart = screen.getByRole('region', {
    name: 'Spending by category, compared, as a table',
  });
  expect(
    [...chart.querySelectorAll('tr')].map((row) => [...row.children].map((c) => c.textContent)),
  ).toEqual([
    ['Category', 'This period', 'Prior period'],
    ['Food', '$75.00', '$50.00'],
    ['Car', '$0.00', '$25.00'],
  ]);
  expect(screen.queryByRole('radio', { name: 'By period' })).toBeNull();
  expect(screen.queryByRole('radio', { name: 'Donut' })).toBeNull();
});

it('opens the lines of either period, and the same ones in the register', async () => {
  const asked = serve(lines);
  const search = open('?date=recent-1-month&compare=prior');
  const grid = await table(byCategory);
  fireEvent.click(inRow(grid, 'Food').getByRole('button', { name: '$50.00' }));
  const other = await screen.findByRole('dialog', { name: 'Spending: Food' });
  expect(await within(other).findByText('Line 104')).toBeTruthy();
  expect(within(other).queryByText('Line 101')).toBeNull();
  expect(other.textContent).toContain('Apr 1, 2026 to Apr 17, 2026');
  expect(register(other).get('date')).toBe('2026-04-01..2026-04-17');
  expect(other.textContent).toContain('That list shows splits whole');
  expect(search()).toMatchObject({ of: 'other', group: food, currency: 'CAD' });
  fireEvent.click(within(other).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(search().of).toBeUndefined();

  fireEvent.click(inRow(grid, 'Food').getByRole('button', { name: '$75.00' }));
  const now = await screen.findByRole('dialog', { name: 'Spending: Food' });
  expect(await within(now).findByText('Line 101')).toBeTruthy();
  expect(register(now).get('date')).toBe('2026-05-01..2026-05-17');
  expect(asked.at(-1)?.searchParams.get('group')).toBe(food);
});

it('opens the other period from a row that has nothing in this one', async () => {
  serve(lines);
  const search = open('?date=recent-1-month&compare=prior');
  const grid = await table(byCategory);
  expect(inRow(grid, 'Car').queryByRole('button', { name: '$0.00' })).toBeNull();
  fireEvent.click(within(grid).getByText('Car'));
  const panel = await screen.findByRole('dialog', { name: 'Spending: Car' });
  expect(await within(panel).findByText('Line 105')).toBeTruthy();
  expect(within(panel).queryByText('Line 107')).toBeNull();
  expect(search().of).toBe('other');
});

it('counts fixed dates in progress up to today, and opens those lines only', async () => {
  serve([...lines, line(108, '2026-05-25', -900, [food])]);
  open('?date=2026-05-01..2026-05-31&compare=prior');
  const grid = await table(byCategory);
  expect(texts(grid)[0]).toMatch(/^Food \| \$75\.00/);
  fireEvent.click(within(grid).getByText('Food'));
  const panel = await screen.findByRole('dialog', { name: 'Spending: Food' });
  await within(panel).findByText('Line 101');
  expect(within(panel).queryByText('Line 108')).toBeNull();
  expect(register(panel).get('date')).toBe('2026-05-01..2026-05-17');
  expect(screen.getByRole('note', { hidden: true }).textContent).toBe(
    'May 1, 2026 to May 17, 2026, compared with the prior period, Apr 1, 2026 to Apr 17, 2026. These dates go on to May 31, 2026, and are counted up to today.',
  );
});

it('has the sides of net income, where more income is good news', async () => {
  serve(lines);
  open('?type=net&date=recent-1-month&compare=prior');
  const grid = await table('Net income, compared, CAD');
  expect(texts(grid)).toEqual([
    'Income | $900.00 | $800.00 | Up $100.00 (12.5%)',
    'Spending | $75.00 | $75.00 | No change, $0.00',
    'Net | $825.00 | $725.00 | Up $100.00 (13.8%)',
  ]);
  const rise = inRow(grid, 'Income').getByText('$100.00');
  expect(rise.className).toContain('text-money-in');
  fireEvent.click(within(grid).getByRole('button', { name: '$800.00' }));
  const panel = await screen.findByRole('dialog', { name: 'Income' });
  expect(await within(panel).findByText('Line 106')).toBeTruthy();
});

it('gives no percentage, and calls nothing new, when records begin inside the other period', async () => {
  serve([...lines.slice(0, 5), line(109, '2026-05-06', -100, [car])], '2026-04-05');
  open('?date=recent-1-month&compare=prior');
  const grid = await table(byCategory);
  expect(texts(grid)).toEqual([
    'Food | $75.00 | 98.7% | $50.00 | Up $25.00',
    'Car | $1.00 | 1.3% | $25.00 | Down $24.00',
    'Total | $76.00 | $75.00 | Up $1.00',
  ]);
  expect(screen.getByRole('note').textContent).toContain(
    'Records begin on Apr 5, 2026, so they cover only part of the other period.',
  );
  cleanup();
  const rent = line(110, '2026-05-06', -100, [car]);
  serve([lines[0] as LedgerLine, rent], '2026-04-05');
  open('?date=recent-1-month&compare=prior');
  expect(texts(await table(byCategory)).join()).not.toMatch(/new|%\)/);
  cleanup();
  serve([lines[0] as LedgerLine, rent]);
  open('?date=recent-1-month&compare=prior');
  // Nor with all records there: "new" is for the spending page.
  expect(texts(await table(byCategory))[1]).toMatch(/Up \$1\.00$/);
});

it.each<[dates: string, compare: string, covered: string, more: string]>([
  [
    '2026-04-01..2026-04-30',
    '2026-05-01..2026-05-17',
    'only part of this period',
    ' These are not equally long: 30 days against 17 days.',
  ],
  ['2026-04-01..2026-04-30', '2026-04-04..2026-05-03', 'only part of both periods', ''],
  [
    '2026-03-02..2026-03-31',
    '2026-04-01..2026-04-30',
    'none of this period and only part of the other one',
    '',
  ],
])('keeps the rule when records begin late: %s with %s', async (dates, compare, covered, more) => {
  // In the first case food is in this period only, and the car in the other one only.
  serve(
    [line(120, '2026-04-08', -4000, [food]), line(121, '2026-05-02', -1000, [car])],
    '2026-04-05',
  );
  open(`?date=${dates}&compare=${compare}`);
  const grid = await table(byCategory);
  expect(texts(grid).join()).toContain('Food | ');
  expect(texts(grid).join()).toMatch(/(Up|Down) \$/);
  expect(texts(grid).join()).not.toMatch(/new|%\)/);
  expect(screen.getByRole('note').textContent).toMatch(
    new RegExp(`\\. Records begin on Apr 5, 2026, so they cover ${covered}\\.${more}$`),
  );
});

it.each([
  [
    '2026-12-01..2026-12-31',
    '2026-11-01..2026-11-30',
    'Dec 1, 2026 to Dec 31, 2026, compared with Nov 1, 2026 to Nov 30, 2026. These are not equally long: 31 days against 30 days. This period is still in progress, so its amounts are not final.',
  ],
  [
    '2025-12-01..2025-12-31',
    '2026-12-01..2026-12-31',
    'Dec 1, 2025 to Dec 31, 2025, compared with Dec 1, 2026 to Dec 31, 2026. The other period is still in progress, so its amounts are not final.',
  ],
  [
    '2026-12-01..2026-12-31',
    '2026-12-20..2027-01-19',
    'Dec 1, 2026 to Dec 31, 2026, compared with Dec 20, 2026 to Jan 19, 2027. Both periods are still in progress, so their amounts are not final.',
  ],
])(
  'says that chosen dates are not over on 25 December: %s with %s',
  async (dates, compare, note) => {
    // The day of the server counts. Here it is still May.
    const shop = [
      line(140, '2025-12-03', -5000, [food]),
      line(141, '2026-11-03', -6000, [food]),
      line(142, '2026-12-03', -3000, [food]),
    ];
    serve(shop, undefined, [], '2026-12-25');
    open(`?date=${dates}&compare=${compare}`);
    await table(byCategory);
    expect(screen.getByRole('note').textContent).toBe(note);
    cleanup();
    open(`/print?date=${dates}&compare=${compare}`);
    expect((await screen.findByRole('note')).textContent).toBe(note);
  },
);

it('says that a whole shorter month is not as long', async () => {
  serve([line(120, '2026-03-08', -4000, [food])]);
  open('?date=2026-03-01..2026-03-31&compare=prior');
  await table(byCategory);
  expect(screen.getByRole('note').textContent).toBe(
    'Mar 1, 2026 to Mar 31, 2026, compared with the prior period, Feb 1, 2026 to Feb 28, 2026. These are not equally long: 31 days against 28 days.',
  );
});

it.each([
  ['?date=all&compare=prior', /all time has no period before it/],
  ['?date=2026-06-01..2026-06-30&compare=last-year', /these dates have not begun/],
  [
    '?date=recent-1-month&compare=2026-06-01..2026-06-30',
    /: Jun 1, 2026 to Jun 30, 2026 has not begun\.$/,
  ],
  ['?date=all&compare=2026-06-01..2026-06-30', /Jun 30, 2026 has not begun/],
  ['?date=2026-06-10..2026-06-30&compare=2026-06-01..2026-06-09', /these dates have not begun/],
  ['?date=recent-1-month&compare=last-year', /there are no records from those days/],
])('says why there is nothing to compare with, and shows the report: %s', async (search, why) => {
  serve([...lines, line(108, '2026-06-25', -900, [food])], '2026-04-05');
  open(search);
  const note = await screen.findByRole('note');
  expect(note.textContent).toMatch(why);
  expect(await table('Spending by category, CAD')).toBeTruthy();
  // With the settings that go with it.
  expect(screen.getByRole('radio', { name: 'By period' })).toBeTruthy();
  expect(screen.getByRole('combobox', { name: 'Compare with' })).toBeTruthy();
});

it('takes its comparison from a choice, and other dates in order only', async () => {
  serve(lines);
  const search = open('?date=recent-1-month');
  await table('Spending by category, CAD');
  await choose('Same period last year');
  await waitFor(() => expect(search().compare).toBe('last-year'));
  // Other dates start as the ones that were compared.
  await choose('Other dates');
  await waitFor(() => expect(search().compare).toBe('2025-05-01..2025-05-17'));
  fireEvent.click(screen.getByRole('button', { name: /^Dates to compare with/ }));
  const picker = await screen.findByRole('dialog');
  const type = (name: string, value: string) => {
    const input = within(picker).getByLabelText(name, { selector: 'input' });
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
  };
  const use = () => fireEvent.click(within(picker).getByRole('button', { name: 'Use this range' }));
  type('From', '2026-04-30');
  type('To', '2026-04-01');
  use();
  expect(within(picker).getByRole('alert').textContent).toBe('The range ends before it starts.');
  expect(search().compare).toBe('2025-05-01..2025-05-17');
  type('From', '2026-04-01');
  type('To', '2026-04-30');
  use();
  await waitFor(() => expect(search().compare).toBe('2026-04-01..2026-04-30'));
  await waitFor(() =>
    expect(screen.getByRole('note').textContent).toBe(
      'May 1, 2026 to May 17, 2026, compared with Apr 1, 2026 to Apr 30, 2026. These are not equally long: 17 days against 30 days.',
    ),
  );
  await choose('Nothing');
  await waitFor(() => expect(search().compare).toBeUndefined());
});

it('leaves out a comparison in the URL that is no range, or a backwards one', async () => {
  const asked = serve(lines);
  open('?date=recent-1-month&compare=2026-04-30..2026-04-01&of=other&currency=CAD');
  await table('Spending by category, CAD');
  expect(asked.some(({ searchParams }) => searchParams.has('compare'))).toBe(false);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('exports both periods, and prints them', async () => {
  serve(lines);
  open('?date=recent-1-month&compare=prior');
  await table(byCategory);
  fireEvent.click(screen.getByRole('button', { name: 'Export' }));
  const inOneRow = await screen.findByRole('menuitem', { name: 'CSV, both periods in a row' });
  expect(inOneRow.getAttribute('href')).toContain('compare=prior&layout=nested');
  expect(screen.getByRole('menuitem', { name: 'CSV, a row per group and period' })).toBeTruthy();
  cleanup();
  open('/print?date=recent-1-month&compare=prior');
  const paper = await table('Spending by category, compared with the prior period, CAD');
  expect(
    [...paper.querySelectorAll('tr')].map((row) =>
      [...row.children].map((cell) => cell.textContent).join(' | '),
    ),
  ).toEqual([
    'Category | This period | Share of total | Prior period | Difference | In percent | Lines | Lines, other period',
    'Food | $75.00 | 100.0% | $50.00 | +$25.00 | +50.0% | 2 | 1',
    'Groceries | $60.00 | 80.0% | $50.00 | +$10.00 | +20.0% | 1 | 1',
    'Food, no sub-category | $15.00 | 20.0% | $0.00 | +$15.00 | – | 1 | 0',
    'Car | $0.00 | 0.0% | $25.00 | -$25.00 | -100.0% | 0 | 1',
    'Total | $75.00 | – | $75.00 | $0.00 | 0.0% | 2 | 2',
  ]);
  expect(screen.getByRole('note').textContent).toContain('Apr 1, 2026 to Apr 17, 2026');
});

it('opens a saved comparison with the dates of today', async () => {
  const id = testId(90);
  const saved: SavedReport = {
    ...{ id, name: 'Month by month', pinned: true, updatedAt: '2026-01-01' },
    config: {
      ...{ type: 'spending', by: 'category', level: 1, bucket: 'month', refunds: 'net' },
      ...{ view: 'totals', compare: 'prior' },
      filter: { dates: { kind: 'recent', count: 1, unit: 'month' } },
    },
  };
  serve(lines, undefined, [saved]);
  const search = open('/saved');
  expect(
    await screen.findByText('Spending by category, compared with the prior period'),
  ).toBeTruthy();
  const [link] = screen.getAllByRole('link', { name: 'Month by month' });
  fireEvent.click(link as HTMLElement);
  await table(byCategory);
  expect(search()).toMatchObject({ compare: 'prior', date: 'recent-1-month', saved: id });
  expect(screen.getByRole('note').textContent).toContain('Apr 1, 2026 to Apr 17, 2026');
  expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
  await choose('Same period last year');
  expect(await screen.findByRole('button', { name: 'Save changes' })).toBeTruthy();
});

/** The names in the first column, in the order they are in. */
const order = (grid: HTMLElement) => texts(grid).map((row) => row.split(' | ')[0]);
const sortBy = (grid: HTMLElement, name: string) =>
  fireEvent.click(within(grid).getByRole('button', { name }));
const paperRows = (paper: HTMLElement) =>
  [...paper.querySelectorAll('tr')].map((row) =>
    [...row.children].map((cell) => cell.textContent).join(' | '),
  );

it('sorts by difference, the largest rise first, and by the exact share', async () => {
  // Food is 26.44% and the car 26.41%. The larger one fell.
  serve([
    line(101, '2026-05-02', -4715, []),
    line(102, '2026-05-02', -2644, [food]),
    line(103, '2026-05-02', -2641, [car]),
    line(104, '2026-04-02', -5000, [food]),
    line(105, '2026-04-02', -1000, [car]),
    line(106, '2026-04-02', -4715, []),
  ]);
  open('?date=recent-1-month&compare=prior');
  const grid = await table(byCategory);
  sortBy(grid, 'Difference');
  expect(order(grid)).toEqual(['Car', 'Uncategorised', 'Food', 'Total']);
  sortBy(grid, 'Difference');
  expect(order(grid)).toEqual(['Food', 'Uncategorised', 'Car', 'Total']);
  sortBy(grid, 'Share of total');
  expect(order(grid)).toEqual(['Uncategorised', 'Food', 'Car', 'Total']);
  sortBy(grid, 'Share of total');
  expect(order(grid)).toEqual(['Car', 'Food', 'Uncategorised', 'Total']);
  expect(texts(grid)[0]).toContain('26.4%');
  expect(texts(grid)[1]).toContain('26.4%');
});

it('does not keep the column it was sorted by for another type of report', async () => {
  serve(lines);
  open('?date=recent-1-month&compare=prior');
  sortBy(await table(byCategory), 'Difference');
  fireEvent.click(screen.getByRole('radio', { name: 'Net income' }));
  const grid = await table('Net income, compared, CAD');
  expect(grid.querySelector('[aria-sort=ascending], [aria-sort=descending]')).toBeNull();
  expect(order(grid)).toEqual(['Income', 'Spending', 'Net']);
});

it('opens the lines of the days the server counted, on another day than here', async () => {
  // For the server it is the 19th already.
  const late = [line(130, '2026-05-19', -700, [food]), line(131, '2026-04-19', -300, [food])];
  serve([...lines, ...late], undefined, [], '2026-05-19');
  open(`?date=recent-1-month&compare=prior&currency=CAD&group=${food}`);
  const now = await screen.findByRole('dialog', { name: 'Spending: Food' });
  expect(await within(now).findByText('Line 130')).toBeTruthy();
  expect(now.textContent).toContain('$82.00');
  expect(register(now).get('date')).toBe('2026-05-01..2026-05-19');
  cleanup();
  open(`?date=recent-1-month&compare=prior&currency=CAD&group=${food}&of=other`);
  const other = await screen.findByRole('dialog', { name: 'Spending: Food' });
  expect(await within(other).findByText('Line 131')).toBeTruthy();
  expect(other.textContent).toContain('$53.00');
});

it('asks for no lines by the dates of the report before, while the next one is loading', async () => {
  const asked = serve(lines);
  const answer = fetch;
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const isHeld = vi.fn();
  vi.stubGlobal('fetch', async (input: string) => {
    if (/reports\?.*last-1-month/.test(input)) {
      isHeld();
      await released;
    }
    return answer(input);
  });
  const history = createMemoryHistory({
    initialEntries: [
      `/reports?date=last-1-month&compare=prior&currency=CAD&group=${food}`,
      '/reports?date=recent-1-month&compare=prior',
    ],
  });
  render(<App router={createAppRouter(history)} />);
  await table(byCategory);
  await act(async () => history.back());
  await waitFor(() => expect(isHeld).toHaveBeenCalled());
  // Time enough to ask, for a page that did not wait.
  await new Promise((resolve) => setTimeout(resolve, 50));
  const datesAsked = () =>
    asked
      .filter(({ pathname }) => pathname === '/api/reports/lines')
      .map(({ searchParams }) => searchParams.get('date'));
  expect(datesAsked()).toEqual([]);
  release();
  const panel = await screen.findByRole('dialog', { name: 'Spending: Food' });
  expect(await within(panel).findByText('Line 104')).toBeTruthy();
  expect(new Set(datesAsked())).toEqual(new Set(['2026-04-01..2026-04-30']));
});

it('names a saved comparison with its months as they are written', async () => {
  const id = testId(90);
  const config: SavedReport['config'] = {
    ...{ type: 'spending', by: 'category', level: 1, bucket: 'month', refunds: 'net' },
    ...{ view: 'totals', compare: '2026-01-01..2026-03-31' },
    filter: { dates: { kind: 'recent', count: 1, unit: 'month' } },
  };
  serve(lines, undefined, [{ id, name: 'Winter', pinned: false, updatedAt: '2026-01-01', config }]);
  open(`?date=recent-1-month&compare=2026-01-01..2026-03-31&saved=${id}`);
  expect(
    await screen.findByText(
      'Saved report: spending by category, compared with Jan 1, 2026 to Mar 31, 2026.',
    ),
  ).toBeTruthy();
});

it('gives no percentage on cards and paper either when records begin late', async () => {
  serve(lines, '2026-04-05');
  open('?date=recent-1-month&compare=prior');
  await table(byCategory);
  const section = screen.getByRole('region', { name: 'Canadian dollars' });
  const card = within(section).getByText('Total spending').closest('.bg-card');
  expect(card?.textContent).toMatch(/\$75\.00.*No change/);
  expect(section.textContent).not.toMatch(/\d%\)/);
  cleanup();
  serve([...lines, line(132, '2026-05-09', -500, [car])], '2026-04-05');
  open('?date=recent-1-month&compare=prior');
  const more = await table(byCategory);
  expect(more.closest('section')?.textContent).toContain('Up $5.00');
  expect(more.closest('section')?.textContent).not.toMatch(/\d%\)/);
  cleanup();
  open('/print?date=recent-1-month&compare=prior');
  const paper = paperRows(await table('Spending by category, compared with the prior period, CAD'));
  expect(paper[1]).toBe('Food | $75.00 | 93.8% | $50.00 | +$25.00 | – | 2 | 1');
  expect(paper.at(-1)).toBe('Total | $80.00 | – | $75.00 | +$5.00 | – | 3 | 2');
});

it('opens the other period from the total and from the chart', async () => {
  serve(lines);
  const search = open('?date=recent-1-month&compare=prior');
  const grid = await table(byCategory);
  const total = grid.querySelector('tfoot tr') as HTMLElement;
  fireEvent.click(within(total).getAllByRole('button', { name: '$75.00' })[1] as HTMLElement);
  const all = await screen.findByRole('dialog', { name: 'Spending' });
  expect(await within(all).findByText('Line 105')).toBeTruthy();
  expect(within(all).getByText('Line 104')).toBeTruthy();
  expect(within(all).queryByText('Line 101')).toBeNull();
  expect(search()).toMatchObject({ of: 'other', currency: 'CAD' });
  expect(search().group).toBeUndefined();
  fireEvent.click(within(all).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  const chart = screen.getByRole('region', { name: 'Spending by category, compared, as a table' });
  fireEvent.click(within(chart).getByRole('button', { name: /\$25\.00/ }));
  const panel = await screen.findByRole('dialog', { name: 'Spending: Car' });
  expect(await within(panel).findByText('Line 105')).toBeTruthy();
  expect(within(panel).queryByText('Line 107')).toBeNull();
});

it('opens everything else of either period from the chart', async () => {
  // Nine payees, of which the chart has seven of its own.
  const paid = [1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((number) => {
    const payee = { payeeId: testId(60 + number), payeeName: `Payee ${number}` };
    return [
      line(200 + number, '2026-05-02', -1000 * (10 - number), [food], payee),
      line(300 + number, '2026-04-02', -100 * number, [food], payee),
    ];
  });
  serve(paid);
  open('?by=payee&date=recent-1-month&compare=prior');
  await table('Spending by payee, compared, CAD');
  const chart = screen.getByRole('region', { name: 'Spending by payee, compared, as a table' });
  const rest = within(chart).getByText('Everything else').closest('tr') as HTMLElement;
  expect([...rest.children].map((cell) => cell.textContent)).toEqual([
    ...['Everything else', '$30.00', '$17.00'],
  ]);
  fireEvent.click(within(rest).getByRole('button', { name: /\$17\.00/ }));
  const panel = await screen.findByRole('dialog', { name: 'Spending: everything else' });
  expect(await within(panel).findByText('Payee 8')).toBeTruthy();
  expect(panel.textContent).toContain('$17.002 lines');
});

it('has the refunds of both periods beside each group, on screen and on paper', async () => {
  const refunds = [
    line(133, '2026-05-10', 700, [food], { countsAs: 'expense' }),
    line(134, '2026-04-10', 300, [car], { countsAs: 'expense' }),
  ];
  serve([...lines, ...refunds]);
  open('?date=recent-1-month&compare=prior&refunds=separate');
  const grid = await table(byCategory);
  const heads = [...grid.querySelectorAll('thead th')].map((head) => head.textContent);
  expect(heads.filter(Boolean)).toEqual([
    ...['Category', 'Spending', 'Prior period', 'Difference', 'Refunds', 'Refunds, other period'],
  ]);
  expect(texts(grid)).toEqual([
    'Food | $75.00 | $50.00 | Up $25.00 (50.0%) | $7.00 | $0.00',
    'Car | $0.00 | $25.00 | Down $25.00 (100.0%) | $0.00 | $3.00',
    'Total | $75.00 | $75.00 | No change, $0.00 | $7.00 | $3.00',
  ]);
  fireEvent.click(inRow(grid, 'Car').getByRole('button', { name: '$3.00' }));
  const panel = await screen.findByRole('dialog', { name: 'Refunds: Car' });
  expect(await within(panel).findByText('Line 134')).toBeTruthy();
  cleanup();
  open('/print?date=recent-1-month&compare=prior&refunds=separate');
  const paper = await table('Spending by category, compared with the prior period, CAD');
  expect(paperRows(paper).filter((row) => /^(Category|Car|Refunds|Total)/.test(row))).toEqual([
    'Category | This period | Prior period | Difference | In percent | Refunds | Refunds, other period | Lines | Lines, other period',
    'Car | $0.00 | $25.00 | -$25.00 | -100.0% | $0.00 | $3.00 | 0 | 1',
    'Total | $75.00 | $75.00 | $0.00 | 0.0% | $7.00 | $3.00 | 2 | 2',
  ]);
});

it('has the sides of net income on paper', async () => {
  serve(lines);
  open('/print?type=net&date=recent-1-month&compare=prior');
  expect(paperRows(await table('Net income, compared with the prior period, CAD'))).toEqual([
    'Net income | This period | Prior period | Difference | In percent',
    'Income | $900.00 | $800.00 | +$100.00 | +12.5%',
    'Spending | $75.00 | $75.00 | $0.00 | 0.0%',
    'Net income | $825.00 | $725.00 | +$100.00 | +13.8%',
  ]);
});

it('shows no amounts in its chart while they are hidden', () => {
  const config = reportQuery.parse({});
  const build = (from: string, to: string) =>
    buildReport(lines, config, testReference, { from, to });
  const other = { from: '2026-04-01', to: '2026-04-17' };
  const report = compareReports(build('2026-05-01', '2026-05-17'), build(other.from, other.to), {
    compare: 'prior',
    cutFrom: null,
    other,
    missing: null,
    partlySince: null,
  });
  const [section] = report.currencies;
  if (!section) throw new Error('No Canadian dollars');
  const { container } = render(
    <PrivacyProvider hidden>
      <ComparisonChart report={report} section={section} onDrill={() => {}} />
    </PrivacyProvider>,
  );
  expect(container.textContent).toContain('Food');
  expect(container.textContent).toContain('••••');
  expect(container.textContent).not.toMatch(/\$|\d/);
});

it('marks a group with something left out of either period', async () => {
  const hidden = { inReports: false, countsAs: null };
  serve([
    ...lines,
    line(135, '2026-05-06', -100, [food], hidden),
    line(136, '2026-04-06', -100, [food], hidden),
    line(137, '2026-04-07', -100, [car], hidden),
  ]);
  open('?date=recent-1-month&compare=prior&excluded=show');
  const grid = await table(byCategory);
  expect(inRow(grid, 'Food').getByText('Has 2 lines normally left out')).toBeTruthy();
  expect(inRow(grid, 'Car').getByText('Has 1 line normally left out')).toBeTruthy();
  expect(screen.getAllByRole('note')[0]?.textContent).toContain('3 lines here are normally not');
});

describe('with a browser that is a month ahead of the server', () => {
  beforeEach(() => {
    vi.setSystemTime(new Date('2026-06-01T00:05:00'));
    serve(lines, undefined, undefined, '2026-05-31');
  });

  it('keeps the month in progress out of the averages, on screen and on paper', async () => {
    open('?view=matrix&date=recent-3-month');
    expect(
      await screen.findByText(/^Averages are over 2 full months: Mar 2026 to Apr/),
    ).toBeTruthy();
    cleanup();
    open('/print?view=matrix&date=recent-3-month');
    const paper = await table('Spending by category, per month, CAD');
    // 50.00 in April and nothing in March. With May it would be 41.67.
    expect(inRow(paper, 'Food').getByText('$25.00')).toBeTruthy();
    expect(screen.getByText(/Printed May 31, 2026\.$/)).toBeTruthy();
  });

  it('offers a chart over time when the dates have several months to the server', async () => {
    vi.setSystemTime(new Date('2026-07-01T00:05:00'));
    serve(lines, undefined, undefined, '2026-06-30');
    open('?date=recent-1-quarter');
    expect(await screen.findByRole('radio', { name: 'Over time' })).toBeTruthy();
  });

  it('starts other dates before those that the server counted', async () => {
    const search = open('?date=last-1-month');
    await table('Spending by category, CAD');
    await choose('Other dates');
    await waitFor(() => expect(search().compare).toBe('2026-03-01..2026-03-31'));
  });
});

it('starts other dates from last year when the report is of all time', async () => {
  serve(lines);
  const search = open('?date=all');
  await table('Spending by category, CAD');
  await choose('Other dates');
  await waitFor(() => expect(search().compare).toBe('2025-01-01..2025-12-31'));
  expect((await screen.findByRole('note')).textContent).toContain(
    'These are not equally long: all time against 365 days.',
  );
});

it('says that a period was cut also when there is nothing to compare it with', async () => {
  serve(lines, '2026-04-05');
  open('?date=2026-05-01..2026-05-31&compare=last-year');
  expect((await screen.findByRole('note')).textContent).toBe(
    'There is nothing to compare with: there are no records from those days. These dates go on to May 31, 2026, and are counted up to today.',
  );
});
