import { createMemoryHistory } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resolveRange } from '@/shared/dates';
import { buildDetail, detailQuery } from '@/shared/detail';
import { filterQuery } from '@/shared/filters';
import type { LedgerLine } from '@/shared/ledger';
import {
  drillQuery,
  type ReportLinesPage,
  reportLines,
  reportQuery,
  sumLines,
} from '@/shared/reports';
import { buildSpending, spendingQuery } from '@/shared/spending';
import { App } from '@/web/app';
import { PrivacyProvider } from '@/web/components/money';
import { testId, testReference } from '@/web/lib/testing';
import { createAppRouter } from '@/web/router';

const pageDay = '2026-05-17';
const food = testId(10);
const groceries = testId(11);
const car = testId(13);
const pay = testId(16);

let made = 100;
const spent = (date: string, amount: number, path: string[], rest: Partial<LedgerLine> = {}) => {
  made += 1;
  const line: LedgerLine = {
    id: testId(made),
    transactionId: testId(made),
    parentId: null,
    accountId: testId(1),
    currency: 'CAD',
    date,
    amount: -amount,
    payeeId: testId(40),
    payeeName: 'Harbour Bakery',
    categoryId: path.at(-1) ?? null,
    rootCategoryId: path[0] ?? null,
    categoryPath: path,
    kind: 'expense',
    countsAs: 'expense',
    tagIds: [],
    notes: null,
    originalDescription: null,
    status: 'cleared',
    reviewed: true,
    flag: null,
    recurringOccurrenceId: null,
    planSection: null,
    inPlan: true,
    inReports: true,
    ...rest,
  };
  return line;
};
const base = [
  spent('2025-05-03', 20000, [car]),
  spent('2026-04-10', 10000, [food, groceries], { tagIds: [testId(30)] }),
  spent('2026-04-17', 4000, [car]),
  spent('2026-04-30', 6000, [car]),
  spent('2026-05-02', 8000, [food, groceries], { tagIds: [testId(30), testId(31)] }),
  spent('2026-05-02', 1000, [food], { payeeId: null, payeeName: null }),
  spent('2026-05-16', 3000, [], { reviewed: false }),
];

/**
 * Answers as the server does, from these lines. Only the dates of the filter are applied. Its clock is
 * that of the page unless `on` differs.
 */
function serve(lines: LedgerLine[], since: string | null = '2025-01-01', on = pageDay) {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input, 'http://localhost');
    asked.push(url.pathname + url.search);
    if (url.pathname === '/api/reference') return Response.json(testReference);
    const params = Object.fromEntries(url.searchParams);
    if (url.pathname === '/api/spending') {
      const query = spendingQuery.parse(params);
      return Response.json(buildSpending(lines, query, testReference, { on, since }));
    }
    const { dates } = filterQuery.parse(params);
    if (url.pathname === '/api/reports/detail') {
      const range = resolveRange(dates ?? { kind: 'all' }, on);
      const query = detailQuery.parse(params);
      return Response.json(buildDetail(lines, query, testReference, { range, on, since }));
    }
    const config = reportQuery.parse(params);
    const drill = drillQuery.parse(params);
    if (dates?.kind !== 'fixed') throw new Error('Expected fixed dates');
    const items = reportLines(lines, config, testReference, drill, dates).reverse();
    const page: ReportLinesPage = {
      items,
      nextCursor: null,
      total: { amount: sumLines(items, config, drill.part), count: items.length },
      kinds: [...new Set(items.map(({ kind }) => kind))],
      range: { from: dates.from, to: dates.to },
    };
    return Response.json(page);
  });
  return asked;
}

function open(search = '', isHidden = false) {
  const history = createMemoryHistory({ initialEntries: [`/spending${search}`] });
  const router = createAppRouter(history);
  render(
    <PrivacyProvider hidden={isHidden}>
      <App router={router} />
    </PrivacyProvider>,
  );
  return {
    search: () => router.state.location.search as Record<string, string | undefined>,
    path: () => router.state.location.pathname,
    back: () => router.history.back(),
  };
}

/** The card with a headline figure. The names of comparisons are in the choice and the table too. */
const card = (label: RegExp, timeout?: number) =>
  waitFor(
    () => {
      const cards = screen.queryAllByText(label).map(({ parentElement }) => parentElement);
      const found = cards.find((parent) => parent?.classList.contains('bg-card'));
      if (!found) throw new Error(`No card is called ${label}`);
      return found;
    },
    { timeout },
  );
const table = (name: string) => screen.findByLabelText(name, { selector: 'table' });
const texts = (grid: HTMLElement) =>
  [...grid.querySelectorAll('tbody tr[data-row], tfoot tr')].map((row) =>
    [...row.querySelectorAll('td')]
      .map((cell) => cell.textContent)
      .filter(Boolean)
      .join(' | '),
  );
const choose = (name: string) => fireEvent.click(screen.getByRole('radio', { name }));
const pick = async (control: string, option: string) => {
  fireEvent.click(screen.getByRole('combobox', { name: control }));
  const item = await screen.findByRole('option', { name: option });
  // The list ignores a click that did not begin on it.
  fireEvent.pointerDown(item);
  fireEvent.click(item);
  await waitFor(() => expect(screen.queryByRole('option')).toBeNull());
};

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 4, 17, 12) });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('starts with this month so far, against the same days of the month before', async () => {
  const asked = serve(base);
  const { search } = open();
  const total = await card(/^Total spent/);
  expect(total.textContent).toMatch(/Total spent, May 1 – 17, 2026.*\$120\.00/);
  expect(total.textContent).toMatch(/Down \$20\.00 \(14\.3%\)/);
  expect((await card(/^Prior month/)).textContent).toMatch(/Apr 1 – 17, 2026.*\$140\.00/);
  expect(asked.filter((url) => url.startsWith('/api/spending'))).toEqual([
    '/api/spending?by=category&compare=prior',
  ]);
  expect(Object.values(search()).filter(Boolean)).toEqual([]);
  expect(texts(await table('Spending by category, CAD'))).toEqual([
    'Food | $90.00 | 75.0% | $100.00 | Down $10.00 (10.0%)',
    'Uncategorised | $30.00 | 25.0% | $0.00 | Up $30.00 (new)',
    'Car | $0.00 | 0.0% | $40.00 | Down $40.00 (100.0%)',
    'Total | $120.00 | $140.00 | Down $20.00 (14.3%)',
  ]);
});

it('compares with what is chosen, or with nothing', async () => {
  serve(base);
  const { search } = open();
  await card(/^Prior month/);
  await pick('Compare with', 'Same month last year');
  expect((await card(/^Same month last year/)).textContent).toMatch(/May 1 – 17, 2025.*\$200\.00/);
  expect((await card(/^Total spent/)).textContent).toMatch(/Down \$80\.00 \(40\.0%\)/);
  expect(search().compare).toBe('last-year');
  await pick('Compare with', 'Average of 3 months');
  // Two of the three had nothing by the 17th: 140 / 3.
  expect((await card(/^Average of 3 months/)).textContent).toMatch(/days 1 to 17.*\$46\.67/);
  await pick('Compare with', 'Nothing');
  await waitFor(() => expect(search().compare).toBe('none'));
  await expect(card(/^Average of 3 months/, 200)).rejects.toThrow('No card');
  expect((await card(/^Total spent/)).textContent).not.toMatch(/Down|Up|No comparison/);
  expect(texts(await table('Spending by category, CAD'))[0]).toBe('Food | $90.00 | 75.0%');
});

it.each(['bars', 'shares', 'flow', 'grid', 'list'])(
  'compares with a month whose only line comes later in it than today, as %s',
  async (view) => {
    serve([spent('2025-05-30', 60000, [car])]);
    open(`?compare=average-12&view=${view}`);
    // One bill in the twelve months, in the oldest of them.
    expect((await card(/^Average of 12 months/)).textContent).toMatch(/days 1 to 17.*\$0\.00/);
    const daily = await screen.findByRole('region', {
      name: 'Spending so far, day by day, as a table',
    });
    const days = [...daily.querySelectorAll('tbody tr')].map(({ textContent }) => textContent);
    expect(days.at(-1)).toContain('$50.00');
    expect(screen.queryByRole('heading', { name: 'Nothing spent' })).toBeNull();
  },
);

it('names the periods of an average, which are those that the records cover', async () => {
  serve(base, '2026-03-01');
  open('?compare=average-12');
  expect((await card(/^Average of 12 months/)).textContent).toMatch(
    /2 months, Mar 2026 to Apr 2026, days 1 to 17.*\$70\.00/,
  );
  cleanup();
  serve(base, '2026-03-02');
  open('?compare=average-12');
  expect((await card(/^Average of 12 months/)).textContent).toMatch(
    /1 month, Apr 2026, days 1 to 17.*\$140\.00/,
  );
  cleanup();
  serve(base, '2026-04-02');
  open('?compare=average-12');
  expect((await card(/^Average of 12 months/)).textContent).toMatch(
    /The records cover none of these months in full/,
  );
});

it('gives no percentage against a period that the records cover only partly', async () => {
  serve(base, '2026-04-02');
  open();
  expect((await card(/^Prior month/)).textContent).toMatch(/\$140\.00/);
  const total = (await card(/^Total spent/)).textContent;
  expect(total).toMatch(/Down \$20\.00/);
  expect(total).not.toContain('%');
  expect(
    screen.getByText('Records begin on Apr 2, 2026, so this covers only part of that period.'),
  ).toBeTruthy();
  const [first, second] = texts(await table('Spending by category, CAD'));
  expect(first).toBe('Food | $90.00 | 75.0% | $100.00 | Down $10.00');
  // Nor is it new: there may have been some before the records.
  expect(second).toBe('Uncategorised | $30.00 | 25.0% | $0.00 | Up $30.00');
  cleanup();
  serve(base, '2026-04-02');
  open('?view=grid');
  const grid = await screen.findByRole('grid', { name: 'Last 12 months by category, CAD' });
  expect(grid.textContent).toContain('Down $20.00');
  expect(grid.textContent).toContain('Up $30.00');
  expect(grid.textContent).not.toMatch(/%|new/);
});

it('says that the first month of a year has none before it to average', async () => {
  serve(base);
  open('?period=2026-01&compare=year-average');
  expect((await card(/^Year-to-date average/)).textContent).toMatch(
    /This is the first month of its year/,
  );
});

it('says when there are no records to compare with', async () => {
  serve(base.slice(4), '2026-05-02');
  open();
  expect((await card(/^Prior month/)).textContent).toMatch(/There are no records from those days/);
  expect((await card(/^Total spent/)).textContent).toMatch(/No comparison/);
});

it('is about the day it is to the server, whatever the clock of the page says', async () => {
  vi.setSystemTime(new Date(2026, 5, 1, 0, 5));
  const asked = serve(base, undefined, '2026-05-31');
  const { search } = open();
  await card(/^Total spent, May 2026/);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Next month' }).disabled).toBe(true);
  choose('Quarter');
  await card(/^Total spent, Apr 1 – May 31, 2026/);
  fireEvent.click(screen.getByRole('button', { name: 'Previous quarter' }));
  await waitFor(() => expect(search().period).toBe('2026-Q1'));
  await card(/^Total spent, Q1 2026/);
  expect(asked.filter((url) => url.startsWith('/api/spending'))).toEqual([
    '/api/spending?by=category&compare=prior',
    '/api/spending?per=quarter&by=category&compare=prior',
    '/api/spending?period=2026-Q1&by=category&compare=prior',
  ]);
});

it('opens the lines of a link for the days that the server counts', async () => {
  vi.setSystemTime(new Date(2026, 5, 1, 0, 5));
  const asked = serve(base, undefined, '2026-05-31');
  open('?currency=CAD');
  expect(await screen.findByRole('dialog')).toBeTruthy();
  await waitFor(() => expect(asked.some((url) => url.includes('/lines?'))).toBe(true));
  for (const url of asked.filter((each) => each.includes('/lines?'))) {
    expect(url).toContain('period=2026-05');
    expect(url).toContain('2026-05-31');
  }
});

it('moves on with today in every length, until a period is chosen', async () => {
  serve(base);
  const { search } = open();
  await card(/^Total spent/);
  choose('Quarter');
  await card(/^Total spent, Apr 1 – May 17, 2026/);
  expect(search()).toMatchObject({ per: 'quarter' });
  expect(search().period).toBeUndefined();
  choose('Month');
  await waitFor(() => expect(search().per).toBeUndefined());
  expect(search().period).toBeUndefined();
});

it('goes from period to period, and keeps the place when the length changes', async () => {
  serve(base);
  const { search, back } = open();
  await card(/^Prior month/);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Next month' }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Previous month' }));
  await waitFor(() => expect(search().period).toBe('2026-04'));
  // A finished month is compared whole.
  expect((await card(/^Total spent, Apr 2026/)).textContent).toMatch(/\$200\.00/);
  fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
  // One that was chosen stays, also when it is the current one.
  await waitFor(() => expect(search().period).toBe('2026-05'));
  choose('Quarter');
  await waitFor(() => expect(search().period).toBe('2026-Q2'));
  expect((await card(/^Total spent, Apr 1 – May 17, 2026/)).textContent).toMatch(/\$320\.00/);
  fireEvent.click(screen.getByRole('button', { name: 'Previous quarter' }));
  await card(/^Total spent, Q1 2026/);
  choose('Year');
  await card(/^Total spent, Jan 1 – May 17, 2026/);
  // Last year is the prior year, so it is not offered under another name.
  fireEvent.click(screen.getByRole('combobox', { name: 'Compare with' }));
  expect((await screen.findAllByRole('option')).map(({ textContent }) => textContent)).toEqual([
    'Prior year',
    'Average of 3 years',
    'Average of 6 years',
    'Average of 12 years',
    'Nothing',
  ]);
  back();
  await card(/^Total spent, Q1 2026/);
});

it.each([
  ['category', 'Category', 'Food', '$90.00'],
  ['payee', 'Payee', 'Harbour Bakery', '$110.00'],
  ['tag', 'Tag', 'Cottage', '$80.00'],
])('shows each view by %s, with figures that open their lines', async (by, name, group, amount) => {
  serve(base);
  const { search, path, back } = open(`?by=${by}`);
  const over = await screen.findByRole('figure', { name: `Spending by ${by} over time` });
  expect(within(over).getAllByRole('row')).toHaveLength(13);
  const last = within(over).getAllByRole('row').at(-1) as HTMLElement;
  fireEvent.click(within(last).getAllByRole('button', { name: amount })[0] as HTMLElement);
  const panel = await screen.findByRole('dialog', { name: `Spending: ${group}` });
  expect(await within(panel).findByText(amount, { selector: 'p *' })).toBeTruthy();
  expect(search()).toMatchObject({ currency: 'CAD', bar: '2026-05' });
  fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  choose('Shares');
  const shares = await screen.findByRole('figure', { name: `Spending by ${by}` });
  const heads = within(shares)
    .getAllByRole('columnheader')
    .map(({ textContent }) => textContent);
  // Tags overlap, so theirs are bars.
  expect(heads).toEqual(by === 'tag' ? [name, 'Value'] : ['Name', 'Value', 'Share']);
  expect(screen.queryByText(/^Drawn as bars/) !== null).toBe(by === 'tag');
  const row = within(shares).getByRole('row', { name: new RegExp(`^${group}`) });
  fireEvent.click(within(row).getByRole('button', { name: amount }));
  await screen.findByRole('heading', { level: 1, name: group });
  expect(path()).toContain(`/reports/${by}/`);
  expect(search().date).toBe('recent-1-month');
  back();
  await screen.findByRole('figure', { name: `Spending by ${by}` });

  choose('List');
  const list = await table('Spending in May 2026, CAD');
  await waitFor(() => expect(texts(list)).toHaveLength(3));
  expect(texts(list)[0]).toBe('May 16, 2026 | Harbour Bakery | Uncategorised | -$30.00');
});

it('opens the lines of everything else, which has no page and no bar', async () => {
  const many = Array.from({ length: 9 }, (_, index) =>
    spent('2026-05-03', 100 * (index + 1), [], {
      payeeId: testId(500 + index),
      payeeName: `P${index}`,
    }),
  );
  serve(many);
  const { search } = open('?by=payee&view=shares');
  const shares = await screen.findByRole('figure', { name: 'Spending by payee' });
  const row = within(shares).getByRole('row', { name: /^Everything else/ });
  // The two smallest of the nine.
  fireEvent.click(within(row).getByRole('button', { name: '$3.00' }));
  const panel = await screen.findByRole('dialog', { name: 'Spending: everything else' });
  expect(await within(panel).findByText('2 lines')).toBeTruthy();
  expect(within(panel).getByText('$3.00', { selector: 'p *' })).toBeTruthy();
  expect(search().currency).toBe('CAD');
  expect([search().bar, search().until]).toEqual([undefined, undefined]);
});

it('draws bars for a group below zero, and says why', async () => {
  serve([...base, spent('2026-05-04', -9000, [car])]);
  open('?view=shares&compare=none');
  const shares = await screen.findByRole('figure', { name: 'Spending by category' });
  expect(within(shares).queryByRole('columnheader', { name: 'Share' })).toBeNull();
  expect(
    screen.getByText('Drawn as bars: a group below zero has no share of the whole.'),
  ).toBeTruthy();
  const grid = await table('Spending by category, CAD');
  expect(within(grid).getByRole('columnheader', { name: 'Share of total' })).toBeTruthy();
  expect(grid.textContent).not.toContain('%');
});

it('gives no share of the income either, once a group is below zero', async () => {
  serve([...base, earned('2026-05-01', 40000, [pay]), spent('2026-05-04', -9000, [car])]);
  open('?view=flow&compare=none');
  const grid = await table('Spending by category, CAD');
  expect(within(grid).getByRole('columnheader', { name: 'Share of income' })).toBeTruthy();
  expect(grid.textContent).not.toContain('%');
});

it('has a share of the income for a month that was paid back in full', async () => {
  const lines = [spent('2026-05-02', 8000, [food]), spent('2026-05-04', -8000, [food])];
  serve([...lines, earned('2026-05-01', 40000, [pay])]);
  open('?view=flow&compare=none');
  expect(texts(await table('Spending by category, CAD'))).toEqual([
    'Food | $0.00 | 0.0%',
    'Total | $0.00',
  ]);
  cleanup();
  // Nothing to divide by.
  serve(lines);
  open('?view=flow&compare=none');
  expect(texts(await table('Spending by category, CAD'))[0]).toBe('Food | $0.00 | –');
  cleanup();
  serve([...lines, spent('2026-05-05', -100, [car]), earned('2026-05-01', 40000, [pay])]);
  open('?view=flow&compare=none');
  expect(texts(await table('Spending by category, CAD'))).toEqual([
    'Food | $0.00 | –',
    'Car | -$1.00 | –',
    'Total | -$1.00',
  ]);
});

it('has no share of the income inside a category with a part below zero', async () => {
  serve([
    spent('2026-05-02', 8000, [food, groceries]),
    spent('2026-05-04', -8000, [food, testId(12)]),
    spent('2026-05-05', 1000, [car]),
    earned('2026-05-01', 40000, [pay]),
  ]);
  open('?view=flow&compare=none');
  const grid = await table('Spending by category, CAD');
  fireEvent.click(within(grid).getByRole('button', { name: 'Show parts of Food' }));
  await waitFor(() => expect(texts(grid)).toHaveLength(5));
  const shares = texts(grid).map((text) => text.split(' | ')[2]);
  expect(shares).toEqual(['2.5%', '0.0%', '–', '–', undefined]);
});

it('has shares of the income for tags that are more than the total', async () => {
  const [trip, gift] = [testId(30), testId(31)];
  serve([
    spent('2026-05-02', 10000, [food], { tagIds: [trip, gift] }),
    spent('2026-05-04', -3000, [food], { tagIds: [gift] }),
    earned('2026-05-01', 40000, [pay]),
  ]);
  open('?view=flow&by=tag&compare=none');
  const shares = async () =>
    texts(await table('Spending by tag, CAD')).map((text) => text.split(' | ').slice(1).join(' '));
  expect(await shares()).toEqual(['$100.00 25.0%', '$70.00 17.5%', '$70.00']);
  choose('Shares');
  await screen.findByRole('columnheader', { name: 'Share of total' });
  expect(await shares()).toEqual(['$100.00 –', '$70.00 –', '$70.00']);
});

it('has shares of the income for tags when more came back than was spent', async () => {
  const [trip, gift] = [testId(30), testId(31)];
  serve([
    spent('2026-05-02', 6000, [food], { tagIds: [trip, gift] }),
    spent('2026-05-03', -5000, [food], { tagIds: [trip] }),
    spent('2026-05-04', -5000, [food], { tagIds: [gift] }),
    earned('2026-05-01', 40000, [pay]),
  ]);
  open('?view=flow&by=tag&compare=none');
  const shares = async () =>
    texts(await table('Spending by tag, CAD')).map((text) => text.split(' | ').slice(1).join(' '));
  expect(await shares()).toEqual(['$10.00 2.5%', '$10.00 2.5%', '-$40.00']);
  choose('Shares');
  await screen.findByRole('columnheader', { name: 'Share of total' });
  expect(await shares()).toEqual(['$10.00 –', '$10.00 –', '-$40.00']);
});

it('opens the page of a group from the table, with something in the period or not', async () => {
  serve(base);
  const { path, back } = open('?view=shares');
  fireEvent.click(within(await table('Spending by category, CAD')).getByText('Car'));
  await screen.findByRole('heading', { level: 1, name: 'Car' });
  expect(await screen.findByText('There is no spending here in these dates.')).toBeTruthy();
  back();
  const grid = await table('Spending by category, CAD');
  fireEvent.click(within(grid).getByRole('button', { name: 'Show parts of Food' }));
  fireEvent.click(within(grid).getByText('Groceries'));
  await screen.findByRole('heading', { level: 1, name: 'Groceries' });
  expect(path()).toBe(`/reports/category/${groceries}`);
});

it('sorts shares that look the same by what is behind them', async () => {
  // 47.15%, 26.44% and 26.41%.
  serve([
    spent('2026-05-02', 4715, []),
    spent('2026-05-02', 2644, [food]),
    spent('2026-05-02', 2641, [car]),
  ]);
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

it('opens what is directly in a category that has parts only in the other period', async () => {
  // A year ago is before the twelve months of the chart.
  serve([spent('2025-05-03', 700, [food, groceries]), spent('2026-05-02', 1000, [food])]);
  open('?compare=last-year');
  const grid = await table('Spending by category, CAD');
  fireEvent.click(within(grid).getByRole('button', { name: 'Show parts of Food' }));
  expect(texts(grid).slice(1, 3)).toEqual([
    'Food, no sub-category | $10.00 | 100.0% | $0.00 | Up $10.00 (new)',
    'Groceries | $0.00 | 0.0% | $7.00 | Down $7.00 (100.0%)',
  ]);
  fireEvent.click(within(grid).getByText('Food, no sub-category'));
  await screen.findByRole('heading', { level: 1, name: 'Food, no sub-category' });
  expect(await screen.findByRole('button', { name: 'See the line' })).toBeTruthy();
});

it('draws how the total grew, and opens what was spent up to a day', async () => {
  serve(base);
  const { search } = open();
  const chart = await screen.findByRole('figure', { name: 'Spending so far, day by day' });
  const rows = within(chart).getAllByRole('row');
  expect(rows[0]?.textContent).toBe('PeriodMay 2026Prior month');
  expect(rows).toHaveLength(32);
  expect(rows[1]?.textContent).toBe('May 1$0.00$0.00');
  expect(rows[17]?.textContent).toBe('May 17$120.00$140.00');
  expect(rows[18]?.textContent).toBe('May 18No data$140.00');
  expect(rows[31]?.textContent).toBe('May 31No data$200.00');
  // Nothing was spent by the 1st, and the other line is of another period.
  expect(within(rows[1] as HTMLElement).queryByRole('button')).toBeNull();
  fireEvent.click(within(rows[2] as HTMLElement).getByRole('button', { name: '$90.00' }));
  const panel = await screen.findByRole('dialog', { name: 'Spending' });
  expect(await within(panel).findByText('2 lines')).toBeTruthy();
  expect(within(panel).getByText('May 1, 2026 to May 2, 2026')).toBeTruthy();
  expect(search().until).toBe('2026-05-02');
});

it('draws no line along zero for a period without spending', async () => {
  serve([spent('2026-05-02', 1000, [food]), spent('2026-05-02', -1000, [food])]);
  open('?compare=none');
  await card(/^Total spent/);
  // Neither here nor in the chart of the categories.
  expect(screen.getAllByText('Nothing to chart for this period.')).toHaveLength(2);
  expect(screen.queryByRole('figure', { name: 'Spending so far, day by day' })).toBeNull();
});

it('counts the days that only the other period has', async () => {
  serve([...base, spent('2026-01-31', 700, [car])]);
  open('?period=2026-02');
  const chart = await screen.findByRole('figure', { name: 'Spending so far, day by day' });
  const rows = within(chart).getAllByRole('row');
  expect(rows).toHaveLength(32);
  expect(rows.slice(28).map(({ textContent }) => textContent)).toEqual([
    'Feb 28$0.00$0.00',
    'Day 29No data$0.00',
    'Day 30No data$0.00',
    'Day 31No data$7.00',
  ]);
});

it('draws a year week by week, up to its last day and to that of the other', async () => {
  serve([...base, spent('2024-12-31', 900, [car]), spent('2024-01-01', 100, [car])], '2020-01-01');
  const { search } = open('?period=2025');
  const chart = await screen.findByRole('figure', { name: 'Spending so far, week by week' });
  let rows = within(chart).getAllByRole('row');
  // 53 weeks that end on December 31, and day 366 of the leap year before.
  expect(rows).toHaveLength(1 + 53 + 1);
  expect(rows[1]?.textContent).toBe('Jan 1$0.00$1.00');
  expect(rows.at(-2)?.textContent).toBe('Dec 31$200.00$1.00');
  expect(rows.at(-1)?.textContent).toBe('Day 366No data$10.00');
  expect((await card(/^Prior year/)).textContent).toMatch(/\$10\.00/);
  cleanup();

  serve(base, '2020-01-01');
  const now = open('?per=year');
  const current = await screen.findByRole('figure', { name: 'Spending so far, week by week' });
  rows = within(current).getAllByRole('row');
  // The weeks end on the day reached, so that one of them has the total so far.
  const today = rows.find(({ textContent }) => textContent?.startsWith('May 17')) as HTMLElement;
  expect(today.textContent).toBe('May 17$320.00$200.00');
  fireEvent.click(within(today).getByRole('button', { name: '$320.00' }));
  const panel = await screen.findByRole('dialog', { name: 'Spending' });
  expect(within(panel).getByText('Jan 1, 2026 to May 17, 2026')).toBeTruthy();
  expect(await within(panel).findByText('$320.00', { selector: 'p *' })).toBeTruthy();
  expect(now.search().until).toBe('2026-05-17');
  expect(search().until).toBeUndefined();
});

it('asks for the lines of a figure, and for the list, with the filter of the page', async () => {
  const asked = serve(base);
  const linesAsked = () =>
    asked
      .filter((url) => url.startsWith('/api/reports/lines'))
      .map((url) => Object.fromEntries(new URL(url, 'http://localhost').searchParams));
  open(`?q=bakery&category=${food}`);
  const chart = await screen.findByRole('figure', { name: 'Spending by category over time' });
  const last = within(chart).getAllByRole('row').at(-1) as HTMLElement;
  fireEvent.click(within(last).getByRole('button', { name: '$90.00' }));
  const panel = await screen.findByRole('dialog', { name: 'Spending: Food' });
  await within(panel).findByText('$90.00', { selector: 'p *' });
  const kept = { q: 'bakery', category: food };
  expect(linesAsked()).toEqual([expect.objectContaining({ ...kept, period: '2026-05' })]);
  fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  choose('List');
  await waitFor(() => expect(linesAsked()).toHaveLength(2));
  expect(linesAsked()[1]).toMatchObject({ ...kept, date: '2026-05-01..2026-05-17' });
});

it('offers the current year only while there are no records', async () => {
  serve([], null);
  open('?per=year');
  await screen.findByRole('heading', { name: 'Nothing spent' });
  fireEvent.click(screen.getByRole('combobox', { name: 'Year to show' }));
  expect((await screen.findAllByRole('option')).map(({ textContent }) => textContent)).toEqual([
    '2026',
  ]);
  cleanup();
  serve(base, '2024-12-03');
  open('?per=year');
  await card(/^Prior year/);
  fireEvent.click(screen.getByRole('combobox', { name: 'Year to show' }));
  expect((await screen.findAllByRole('option')).map(({ textContent }) => textContent)).toEqual([
    '2026',
    '2025',
    '2024',
  ]);
});

it('links what needs sorting or a look to the register', async () => {
  serve(base);
  open('?q=tea');
  const paramsOf = async (name: string) => {
    const link = await screen.findByRole('link', { name });
    const { pathname, searchParams } = new URL(link.getAttribute('href') ?? '', 'http://localhost');
    expect(pathname).toBe('/transactions');
    return Object.fromEntries(searchParams);
  };
  const shared = {
    q: 'tea',
    account: `${testId(1)}.${testId(2)}`,
    date: '2026-05-01..2026-05-17',
    counts: 'expense',
  };
  expect(await paramsOf('1 uncategorised line')).toEqual({ ...shared, category: 'none' });
  expect(await paramsOf('1 line to review')).toEqual({ ...shared, reviewed: 'no' });
});

const earned = (date: string, amount: number, path: string[]) =>
  spent(date, -amount, path, {
    kind: 'income',
    countsAs: 'income',
    payeeId: testId(41),
    payeeName: 'Kite Studio',
  });
const items = async (name: string) =>
  within(await screen.findByRole('list', { name })).getAllByRole('listitem');
const listed = async (name: string) => (await items(name)).map(({ textContent }) => textContent);

it.each([
  ['bars', 'Spending by category, CAD'],
  ['shares', 'Spending by category, CAD'],
  ['flow', 'Spending by category, CAD'],
  ['grid', 'Last 12 months by category, CAD'],
  ['list', 'Spending in May 2026, CAD'],
])('shows no amount in %s while amounts are hidden', async (view, name) => {
  serve([...base, earned('2026-05-01', 40000, [pay])]);
  open(`?view=${view}`, true);
  await card(/^Total spent/);
  const figures = await table(name);
  if (view === 'flow') expect(await listed('Went to')).toContain('Food •••• 22.5%');
  // What is added up over the twelve months says so to a screen reader too.
  if (view === 'grid') expect(within(figures).getAllByText('Amount hidden')).toHaveLength(4);
  const main = screen.getByRole('main');
  expect(main.textContent).toContain('••••');
  for (const text of [main.textContent, main.innerHTML]) expect(text).not.toMatch(/\$\s?\d/);
});

it('shows where the money came from and went, as shares of the income', async () => {
  serve([...base, earned('2026-05-01', 40000, [pay]), earned('2026-04-30', 500, [])]);
  const { search, path, back } = open('?view=flow');
  const main = await screen.findByRole('main');
  await waitFor(() => expect(main.textContent).toContain('30.0% of the $400.00 that came in'));
  expect(main.textContent).toContain('$280.00 is left over');
  expect(await listed('Came from')).toEqual(['Pay $400.00 100.0%']);
  expect(await listed('Went to')).toEqual([
    'Food $90.00 22.5%',
    'Uncategorised $30.00 7.5%',
    'Left over $280.00 70.0%',
  ]);
  const grid = await table('Spending by category, CAD');
  expect(within(grid).getByRole('columnheader', { name: 'Share of income' })).toBeTruthy();
  expect(texts(grid)[0]).toMatch(/^Food \| \$90\.00 \| 22\.5%/);

  fireEvent.click(screen.getByRole('button', { name: /^Food \$90/ }));
  await screen.findByRole('heading', { level: 1, name: 'Food' });
  expect(path()).toBe(`/reports/category/${food}`);
  expect(search()).toMatchObject({ type: 'spending', date: 'recent-1-month' });
  back();
  const [source] = await items('Came from');
  fireEvent.click(within(source as HTMLElement).getByRole('button'));
  await screen.findByRole('heading', { level: 1, name: 'Pay' });
  expect(path()).toBe(`/reports/category/${pay}`);
  expect(search()).toMatchObject({ type: 'income', date: 'recent-1-month' });
});

it('opens a payee that money came from as income, which only the address can say', async () => {
  serve([...base, earned('2026-04-01', 40000, [pay])]);
  const { search, path } = open('?view=flow&by=payee&period=2026-04');
  const [source] = await items('Came from');
  fireEvent.click(within(source as HTMLElement).getByRole('button'));
  await waitFor(() => expect(path()).toBe(`/reports/payee/${testId(41)}`));
  expect(search()).toMatchObject({ type: 'income', date: '2026-04-01..2026-04-30' });
});

it('opens the sources that are not shown one by one', async () => {
  const payees = Array.from({ length: 7 }, (_, index) =>
    spent('2026-05-03', -1000 * (index + 1), [pay], {
      kind: 'income',
      countsAs: 'income',
      payeeId: testId(600 + index),
      payeeName: `Client ${index}`,
    }),
  );
  serve([...base, ...payees]);
  open('?view=flow&by=payee');
  expect((await listed('Came from')).at(-1)).toMatch(/^Everything else \$30\.00/);
  fireEvent.click(screen.getByRole('button', { name: /^Everything else \$30/ }));
  const panel = await screen.findByRole('dialog', { name: 'Income: everything else' });
  expect(await within(panel).findByText('$30.00', { selector: 'p *' })).toBeTruthy();
});

it('opens the kinds of income that are not shown one by one', async () => {
  const wages = Array.from({ length: 7 }, (_, index) =>
    earned('2026-05-03', 1000 * (index + 1), [pay, testId(700 + index)]),
  );
  serve([...base, ...wages]);
  open('?view=flow');
  expect((await listed('Came from')).at(-1)).toMatch(/^Everything else \$30\.00/);
  fireEvent.click(screen.getByRole('button', { name: /^Everything else \$30/ }));
  const panel = await screen.findByRole('dialog', { name: 'Income: everything else' });
  expect(await within(panel).findByText('$30.00', { selector: 'p *' })).toBeTruthy();
  expect(within(panel).getByText('2 lines')).toBeTruthy();
});

it('says that income is below zero, or that one source of it is', async () => {
  serve([...base, earned('2026-05-01', -2500, [pay])]);
  open('?view=flow');
  expect((await screen.findByText(/^The income of this period is below zero/)).textContent).toBe(
    'The income of this period is below zero (-$25.00), so there is nothing to take shares of.',
  );
  expect(screen.queryByText(/^No income matches/)).toBeNull();
  cleanup();
  const other = { payeeId: testId(42), payeeName: 'Paper Lantern' };
  const back = { ...earned('2026-05-02', -2500, [pay]), ...other };
  serve([...base, earned('2026-05-01', 40000, [pay]), back]);
  open('?view=flow&by=payee');
  expect(await screen.findByText(/^Drawn as bars: a source of income below zero/)).toBeTruthy();
  expect(screen.getByRole('main').textContent).toContain('of the $375.00 that came in');
  choose('Shares');
  await waitFor(() => expect(screen.queryByText(/^Drawn as bars/)).toBeNull());
});

it('shows a currency with income alone beside that income, and nowhere else', async () => {
  serve([...base, { ...earned('2026-05-01', 700, [pay]), currency: 'USD', accountId: testId(3) }]);
  open('?view=flow');
  const usd = within(await screen.findByRole('region', { name: 'US dollars' }));
  expect(usd.getByText(/of the/).textContent).toContain('0.0% of the US$7.00 that came in');
  expect(
    usd.getByRole('figure', { name: 'From income to spending by category, USD' }),
  ).toBeTruthy();
  choose('Shares');
  await screen.findByRole('figure', { name: 'Spending by category' });
  expect(screen.queryByRole('region', { name: 'US dollars' })).toBeNull();
});

it('says what was spent beyond the income, or without any', async () => {
  serve([...base, earned('2026-05-01', 10000, [pay])]);
  open('?view=flow&by=payee');
  expect((await listed('Came from')).at(-1)).toBe('Shortfall $20.00');
  expect(screen.getByRole('main').textContent).toContain('$20.00 more than that');
  cleanup();
  serve(base);
  open('?view=flow');
  expect(await listed('Came from')).toEqual(['Shortfall $120.00']);
  expect(await listed('Went to')).toEqual(['Food $90.00', 'Uncategorised $30.00']);
  expect(screen.getByText(/^No income matches/)).toBeTruthy();
});

it('draws bars in place of a flow that would not add up', async () => {
  serve([...base, earned('2026-05-01', 40000, [pay])]);
  open('?view=flow&by=tag');
  expect(await screen.findByRole('figure', { name: 'Spending by tag' })).toBeTruthy();
  expect(screen.getByText(/^Drawn as bars: a line with several tags/)).toBeTruthy();
  expect(texts(await table('Spending by tag, CAD'))[0]).toMatch(/^Cottage \| \$80\.00 \| 20\.0%/);
  cleanup();
  serve([...base, spent('2026-05-04', -9000, [car])]);
  open('?view=flow');
  expect(await screen.findByText(/^Drawn as bars: a group below zero/)).toBeTruthy();
});

it.each([
  ['category', 'Food'],
  ['payee', 'Harbour Bakery'],
  ['tag', 'Cottage'],
])('sets the last twelve months by %s side by side', async (by, group) => {
  serve(base);
  const { search, path, back } = open(`?view=grid&by=${by}`);
  const grid = await screen.findByRole('grid', { name: `Last 12 months by ${by}, CAD` });
  const heads = within(grid).getAllByRole('columnheader');
  expect(heads.map(({ textContent }) => textContent).slice(-4)).toEqual([
    'May 2026',
    'Total',
    'On prior month',
    'Trend',
  ]);
  const rows = within(grid).getAllByRole('row');
  const totals = within(rows.at(-1) as HTMLElement).getAllByRole('cell');
  // The spending of each month, that of all twelve, and how the last one compares.
  expect(totals.slice(-5).map(({ textContent }) => textContent)).toEqual([
    '$200.00',
    '$120.00',
    '$320.00',
    expect.stringMatching(/Down \$20\.00/),
    '',
  ]);
  fireEvent.click(within(grid).getByRole('button', { name: new RegExp(`^${group}, Apr 2026`) }));
  const panel = await screen.findByRole('dialog', { name: `Spending: ${group}` });
  expect(within(panel).getByText('Apr 2026')).toBeTruthy();
  fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(within(grid).getByRole('button', { name: group }));
  await screen.findByRole('heading', { level: 1, name: group });
  expect(path()).toContain(`/reports/${by}/`);
  expect(search()).toMatchObject({ type: 'spending', date: 'recent-12-month' });
  back();
  await screen.findByRole('grid', { name: `Last 12 months by ${by}, CAD` });
  cleanup();
  serve(base);
  // The twelve that end with a period that is over have fixed dates.
  const past = open(`?view=grid&by=${by}&period=2026-04`);
  const other = await screen.findByRole('grid', { name: `Last 12 months by ${by}, CAD` });
  fireEvent.click(within(other).getByRole('button', { name: group }));
  await waitFor(() => expect(past.search().date).toBe('2025-05-01..2026-04-30'));
});

it('has nothing to open in the total of a month without lines', async () => {
  serve(base);
  open('?view=grid');
  const grid = await screen.findByRole('grid', { name: 'Last 12 months by category, CAD' });
  const total = within(within(grid).getAllByRole('row').at(-1) as HTMLElement);
  expect(total.getAllByRole('cell')[9]?.textContent).toBe('–');
  expect(total.getAllByRole('button').map((cell) => cell.getAttribute('aria-label'))).toEqual([
    'Total, Apr 2026: $200.00',
    'Total, May 2026: $120.00',
  ]);
});

const thisMonth = '2026-05-01..2026-05-17';
it.each([
  [
    'the income that is not shown one by one',
    'flow',
    /^Everything else \$/,
    // Without the five that are shown.
    {
      date: thisMonth,
      counts: 'income',
      category: `not.${[pay, ...[0, 1, 2, 3].map((n) => testId(700 + n))].join('.')}`,
    },
  ],
  [
    'a cell of the grid',
    'grid',
    /^Food, Apr 2026/,
    { date: '2026-04-01..2026-04-30', counts: 'expense', category: food },
  ],
  [
    'a month in total',
    'grid',
    /^Total, Apr 2026/,
    { date: '2026-04-01..2026-04-30', counts: 'expense' },
  ],
  [
    'the days up to one',
    'shares',
    /^\$90\.00$/,
    { date: '2026-05-01..2026-05-02', counts: 'expense' },
  ],
])('leads from %s to the same lines in the register', async (_, view, button, expected) => {
  const others = [0, 1, 2, 3].map((n) => earned('2026-05-02', 1000 * (n + 1), [testId(700 + n)]));
  const small = [4, 5].map((n) => earned('2026-05-02', 100 * n, [testId(700 + n)]));
  serve([...base, earned('2026-05-01', 40000, [pay]), ...others, ...small]);
  open(`?view=${view}`);
  const [figure] = await screen.findAllByRole('button', { name: button });
  fireEvent.click(figure as HTMLElement);
  const panel = within(await screen.findByRole('dialog'));
  const link = await panel.findByRole('link', { name: 'Open in Transactions' });
  const { pathname, searchParams } = new URL(link.getAttribute('href') ?? '', 'http://localhost');
  expect(pathname).toBe('/transactions');
  const account = `${testId(1)}.${testId(2)}`;
  expect(Object.fromEntries(searchParams)).toEqual({ account, ...expected });
});

it('rounds a share of the income once', async () => {
  // 92.447%, which is 92.45% to two decimals.
  serve([spent('2026-05-02', 92447, [food]), earned('2026-05-01', 100000, [pay])]);
  open('?view=flow');
  expect((await listed('Went to'))[0]).toBe('Food $924.47 92.4%');
  expect(screen.getByRole('main').textContent).toContain('92.4% of the $1,000.00');
});

it('leaves the difference out of the grid without a comparison, and shows many groups on request', async () => {
  const many = Array.from({ length: 30 }, (_, index) =>
    spent('2026-05-03', 100 + index, [], { payeeId: testId(500 + index), payeeName: `P${index}` }),
  );
  serve(many);
  open('?view=grid&by=payee&compare=none');
  const grid = await screen.findByRole('grid', { name: 'Last 12 months by payee, CAD' });
  expect(within(grid).queryByRole('columnheader', { name: /^On / })).toBeNull();
  // With the heading and the total.
  expect(within(grid).getAllByRole('row')).toHaveLength(27);
  fireEvent.click(screen.getByRole('button', { name: 'Show all 30' }));
  expect(within(grid).getAllByRole('row')).toHaveLength(32);
});

it('has the groups that only the comparison has in the grid, so that the changes add up', async () => {
  serve([
    spent('2025-05-03', 20000, [car]),
    spent('2025-05-04', 1000, [food]),
    spent('2026-05-02', 8000, [food]),
  ]);
  open('?view=grid&compare=last-year');
  const grid = await screen.findByRole('grid', { name: 'Last 12 months by category, CAD' });
  const changes = within(grid)
    .getAllByRole('row')
    .slice(1)
    .map((row) => {
      const [, way, amount] = /(Up|Down) \$([\d.]+)/.exec(row.textContent ?? '') ?? [];
      const name = within(row).getByRole('rowheader').textContent;
      return [name, Number(amount) * (way === 'Up' ? 1 : -1)];
    });
  expect(changes).toEqual([
    ['Food', 70],
    ['Car', -200],
    ['Total', -130],
  ]);
  // There are no lines of it in these months to open.
  expect(within(grid).getByRole('button', { name: 'Food' })).toBeTruthy();
  expect(within(grid).queryByRole('button', { name: /^Car/ })).toBeNull();
  cleanup();
  serve([spent('2025-05-03', 20000, [car])]);
  open('?view=grid&compare=last-year');
  const only = await screen.findByRole('grid', { name: 'Last 12 months by category, CAD' });
  expect(within(only).getByRole('row', { name: /^Car/ }).textContent).toContain('Down $200.00');
});

it('counts the groups that only the comparison has among those not shown', async () => {
  const many = Array.from({ length: 30 }, (_, index) =>
    spent(index < 26 ? '2026-05-03' : '2025-05-03', 100 + index, [], {
      payeeId: testId(500 + index),
      payeeName: `P${index}`,
    }),
  );
  serve(many);
  open('?view=grid&by=payee&compare=last-year');
  const grid = await screen.findByRole('grid', { name: 'Last 12 months by payee, CAD' });
  expect(within(grid).getAllByRole('row')).toHaveLength(27);
  expect(screen.getByText(/^These are the largest 25\./).textContent).toBe(
    'These are the largest 25. The total has all of them, and the 4 that only the comparison has.',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Show all 30' }));
  expect(within(grid).getAllByRole('row')).toHaveLength(32);
});

it('keeps currencies apart', async () => {
  serve([...base, spent('2026-05-05', 700, [car], { currency: 'USD', accountId: testId(3) })]);
  open('?view=shares');
  const cad = await screen.findByRole('region', { name: 'Canadian dollars' });
  const usd = screen.getByRole('region', { name: 'US dollars' });
  expect(cad.textContent).toContain('$120.00');
  expect(cad.textContent).not.toContain('US$');
  expect(usd.textContent).toContain('US$7.00');
  expect(usd.textContent).not.toMatch(/(?<!US)\$\d/);
  expect(within(cad).getByRole('figure', { name: 'Spending by category, CAD' })).toBeTruthy();
  expect(within(usd).getByRole('figure', { name: 'Spending by category, USD' })).toBeTruthy();
});

it('draws the donut of one currency when another has a group below zero', async () => {
  serve([...base, spent('2026-05-05', -700, [car], { currency: 'USD', accountId: testId(3) })]);
  open('?view=shares');
  const usd = await screen.findByRole('region', { name: 'US dollars' });
  const cad = screen.getByRole('region', { name: 'Canadian dollars' });
  expect(within(usd).getByText(/^Drawn as bars/)).toBeTruthy();
  expect(within(cad).queryByText(/^Drawn as bars/)).toBeNull();
  expect(within(cad).getByRole('columnheader', { name: 'Share' })).toBeTruthy();
});

it('ignores search params it cannot read, and shows the current period for one to come', async () => {
  const asked = serve(base);
  open('?period=2026-13&by=account&view=pie&compare=best');
  await card(/^Total spent, May 1 – 17, 2026/);
  cleanup();
  open('?period=2027-01&date=2001-01-01..2001-01-02');
  await card(/^Total spent, May 1 – 17, 2026/);
  expect(new Set(asked.filter((url) => url.startsWith('/api/spending')))).toEqual(
    new Set([
      '/api/spending?by=category&compare=prior',
      '/api/spending?period=2027-01&by=category&compare=prior',
      '/api/spending?period=2026-05&by=category&compare=prior',
    ]),
  );
  expect(screen.queryByText(/^Date:/)).toBeNull();
});

it.each([
  ['2026-06', '2026-05', 'Months to come are not shown. This is May 2026 in place of Jun 2026.'],
  ['2026-Q3', '2026-Q2', 'Quarters to come are not shown. This is Q2 2026 in place of Q3 2026.'],
  ['2027', '2026', 'Years to come are not shown. This is 2026 in place of 2027.'],
])('puts the current period in the URL for %s, and says so', async (asked, shown, note) => {
  serve(base);
  const { search } = open(`?period=${asked}&by=payee`);
  expect(await screen.findByText(note)).toBeTruthy();
  await waitFor(() => expect(search()).toMatchObject({ period: shown, by: 'payee' }));
  await card(/^Total spent, /);
  expect(screen.getByText(note)).toBeTruthy();
  // Another period is a choice of its own, and so is this one after it.
  fireEvent.click(screen.getByRole('button', { name: /^Previous / }));
  await waitFor(() => expect(screen.queryByText(note)).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: /^Next / }));
  await waitFor(() => expect(search().period).toBe(shown));
  expect(screen.queryByText(/to come are not shown/)).toBeNull();
});

it('says nothing about a period to come when the server is already in it', async () => {
  serve(base, undefined, '2026-06-01');
  const { search } = open('?period=2026-06');
  await card(/^Total spent, Jun 1, 2026/);
  expect(search().period).toBe('2026-06');
  expect(screen.queryByText(/to come are not shown/)).toBeNull();
});

it('says when there is nothing to show, and when it could not be read', async () => {
  serve([], null);
  open();
  expect(await screen.findByRole('heading', { name: 'Nothing spent' })).toBeTruthy();
  cleanup();
  const refusal = { error: { code: 'invalid', message: 'No' } };
  vi.stubGlobal('fetch', async () => Response.json(refusal, { status: 400 }));
  open();
  expect(await screen.findByRole('heading', { name: 'Spending could not load' })).toBeTruthy();
});
