import { createMemoryHistory } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveRange } from '@/shared/dates';
import { buildDetail, detailQuery } from '@/shared/detail';
import { filterQuery } from '@/shared/filters';
import type { LedgerLine } from '@/shared/ledger';
import { buildReport, drillQuery, reportLines, reportQuery, sumLines } from '@/shared/reports';
import { buildSummary, summaryQuery } from '@/shared/summary';
import { App } from '@/web/app';
import { PrivacyProvider } from '@/web/components/money';
import { formatMonth } from '@/web/lib/date-text';
import { testId, testReference } from '@/web/lib/testing';
import { createAppRouter } from '@/web/router';

const pageDay = '2026-05-17';
const [food, groceries, car, pay] = [testId(10), testId(11), testId(13), testId(16)];
const bakery = testId(40);

let made = 100;
const line = (date: string, amount: number, path: string[], rest: Partial<LedgerLine> = {}) => {
  made += 1;
  const kind = path[0] === pay ? 'income' : 'expense';
  const line: LedgerLine = {
    id: testId(made),
    transactionId: testId(made),
    parentId: null,
    accountId: testId(1),
    currency: 'CAD',
    date,
    amount,
    payeeId: bakery,
    payeeName: 'Harbour Bakery',
    categoryId: path.at(-1) ?? null,
    rootCategoryId: path[0] ?? null,
    categoryPath: path,
    kind,
    countsAs: kind,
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
  line('2025-05-10', -6000, [food, groceries]),
  line('2026-03-10', -10000, [food, groceries]),
  line('2026-03-22', -8000, [car]),
  line('2026-03-31', 90000, [pay]),
  line('2026-04-10', -25000, [food, groceries]),
  line('2026-04-20', -5000, [food], { payeeId: null, payeeName: null }),
  line('2026-04-30', 100000, [pay]),
  line('2026-05-02', -2000, [food]),
];

/** Answers as the server does, from these lines. Its clock is that of the page unless `on` differs. */
function serve(lines: LedgerLine[], since: string | null = '2025-01-01', on = pageDay) {
  const asked: { path: string; query: Record<string, string> }[] = [];
  vi.stubGlobal('fetch', async (input: string) => {
    const { pathname: path, searchParams } = new URL(input, 'http://localhost');
    const query = Object.fromEntries(searchParams);
    asked.push({ path, query });
    if (path === '/api/reference') return Response.json(testReference);
    if (path === '/api/reports/saved') return Response.json([]);
    if (path === '/api/reports/summary') {
      const own = summaryQuery.parse(query);
      return Response.json(buildSummary(lines, own, testReference, { on, since }));
    }
    const { dates = { kind: 'all' } } = filterQuery.parse(query);
    const range = resolveRange(dates, on);
    if (path === '/api/reports/detail') {
      const own = detailQuery.parse(query);
      return Response.json(buildDetail(lines, own, testReference, { range, on, since }));
    }
    const config = reportQuery.parse(query);
    if (path === '/api/reports') {
      return Response.json(buildReport(lines, config, testReference, range));
    }
    const drill = drillQuery.parse(query);
    const items = reportLines(lines, config, testReference, drill, range).reverse();
    const total = { amount: sumLines(items, config, drill.part), count: items.length };
    return Response.json({ items, nextCursor: null, total, kinds: [], range });
  });
  return asked;
}

function open(search = '', isHidden = false) {
  const history = createMemoryHistory({ initialEntries: [`/reports/summary${search}`] });
  const router = createAppRouter(history);
  render(
    <PrivacyProvider hidden={isHidden}>
      <App router={router} />
    </PrivacyProvider>,
  );
  return {
    path: () => router.state.location.pathname,
    search: () => router.state.location.search as Record<string, string | undefined>,
  };
}

const settled = () => screen.findByRole('region', { name: 'Canadian dollars' });
const card = (label: string) =>
  screen.getByText(label, { selector: '.bg-card > div:first-child' }).closest('.bg-card')
    ?.textContent;
const monthShown = () =>
  within(screen.getByRole('region', { name: 'Summary settings' })).getByText(/20\d\d/).textContent;
const items = (name: string) =>
  within(screen.getByRole('list', { name }))
    .getAllByRole('listitem')
    .map((item) => item.textContent);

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

describe('a month', () => {
  it('is the last full one at first, beside the month before', async () => {
    const asked = serve(base);
    open();
    await settled();
    expect(asked.find(({ path }) => path === '/api/reports/summary')?.query).toEqual({});
    expect(screen.getByRole('heading', { level: 1, name: 'Monthly summary' })).toBeTruthy();
    expect(card('Income')).toBe('Income$1,000.00Up $100.00 (11.1%)');
    expect(card('Spending')).toBe('Spending$300.00Up $120.00 (66.7%)');
    expect(card('Net income')).toBe('Net income$700.00Down $20.00 (2.8%)');
    expect(card('Savings rate')).toBe('Savings rate70.0%Down 10.0 points');
    expect(screen.getByText(/^Apr 1, 2026 to Apr 30, 2026, compared with/)).toBeTruthy();
  });

  it.each([
    ['$1,000.00', 'income', 1],
    ['$300.00', 'spending', 2],
    ['$700.00', undefined, 3],
  ])('opens the lines of the total %s', async (total, part, count) => {
    serve(base);
    const page = open();
    await settled();
    const [button] = screen.getAllByRole('button', { name: total });
    fireEvent.click(button as HTMLElement);
    const panel = await screen.findByRole('dialog');
    expect(await within(panel).findByText(count === 1 ? '1 line' : `${count} lines`)).toBeTruthy();
    expect(page.search().part).toBe(part);
  });

  it('has its top categories and payees, and the largest lines', async () => {
    serve(base);
    open();
    await settled();
    expect(items('Top categories, CAD')).toEqual([
      'Food100.0% of spending$300.00Up $200.00 (200.0%)',
    ]);
    expect(items('Top payees, CAD')).toEqual([
      'Harbour Bakery83.3% of spending$250.00Up $70.00 (38.9%)',
      'No payee16.7% of spending$50.00Up $50.00',
    ]);
    expect(items('Largest lines, CAD')).toEqual([
      'Harbour BakeryApr 10, 2026, Groceries-$250.00',
      'No payeeApr 20, 2026, Food-$50.00',
    ]);
  });

  it('has the biggest changes against the month before and the average', async () => {
    serve(base);
    open();
    await settled();
    expect(items('Spent more than the month before, CAD')).toEqual([
      'Food$300.00, was $100.00Up $200.00 (200.0%)',
    ]);
    expect(items('Spent less than the month before, CAD')).toEqual([
      'Car$0.00, was $80.00Down $80.00 (100.0%)',
    ]);
    // 160 for food and 80 for the car, over twelve months.
    expect(items('Spent more than the average, CAD')).toEqual([
      'Food$300.00, on average $13.33Up $286.67 (2,150.6%)',
    ]);
    expect(items('Spent less than the average, CAD')).toEqual([
      'Car$0.00, on average $6.67Down $6.67 (100.0%)',
    ]);
    expect(screen.getByText('Apr 2025 to Mar 2026')).toBeTruthy();
  });

  it('shows the way from income to spending', async () => {
    serve(base);
    open();
    await settled();
    const flow = screen.getByRole('figure', { name: 'From income to spending' });
    expect(flow.textContent).toContain('Pay');
    expect(flow.textContent).toContain('Food');
    expect(flow.textContent).toContain('Left over');
    expect(screen.getByText(/of the/).textContent).toContain('30.0% of the $1,000.00');
  });

  it('opens a category and a payee over the month, and leads back', async () => {
    serve(base);
    const page = open('?period=2026-03');
    await settled();
    fireEvent.click(
      within(screen.getByRole('list', { name: 'Top categories, CAD' })).getByRole('button', {
        name: /Car/,
      }),
    );
    await screen.findByRole('heading', { level: 1, name: 'Car' });
    expect(page.path()).toBe(`/reports/category/${car}`);
    expect(page.search()).toMatchObject({ date: '2026-03-01..2026-03-31', type: 'spending' });
    fireEvent.click(screen.getByRole('link', { name: 'Back to the summary' }));
    await settled();
    expect(page.path()).toBe('/reports/summary');
    expect(page.search().period).toBe('2026-03');
    fireEvent.click(
      within(screen.getByRole('list', { name: 'Top payees, CAD' })).getByRole('button'),
    );
    await screen.findByRole('heading', { level: 1, name: 'Harbour Bakery' });
    expect(page.path()).toBe(`/reports/payee/${bakery}`);
  });

  it('opens a source of income from the flow as income', async () => {
    serve(base);
    const page = open();
    await settled();
    const flow = screen.getByRole('figure', { name: 'From income to spending' });
    fireEvent.click(within(flow).getByRole('button', { name: /Pay/ }));
    await waitFor(() => expect(page.path()).toBe(`/reports/category/${pay}`));
    expect(page.search().type).toBe('income');
  });

  it('opens the lines of everything else in the flow, on its own side', async () => {
    const many = Array.from({ length: 12 }, (_, index) =>
      line('2026-04-10', -1000 - index, [testId(500 + index)]),
    );
    const asked = serve([...many, line('2026-04-30', 100000, [pay])]);
    const page = open();
    await settled();
    const flow = screen.getByRole('figure', { name: 'From income to spending' });
    fireEvent.click(within(flow).getByRole('button', { name: /^Everything else/ }));
    const panel = await screen.findByRole('dialog', { name: 'Spending: everything else' });
    expect(await within(panel).findByText('3 lines')).toBeTruthy();
    expect(page.search().part).toBe('spending');
    expect(asked.at(-1)?.query).toMatchObject({ type: 'spending', part: 'spending' });
  });

  it('is the current one in place of one to come', async () => {
    serve(base);
    open('?period=2026-08');
    expect(await screen.findByText(/^May 1, 2026 to May 17, 2026, compared with/)).toBeTruthy();
    expect(monthShown()).toContain('May 2026');
  });

  it('is left to the server until one is chosen, whatever the clock of the page says', async () => {
    vi.setSystemTime(new Date(2026, 5, 1, 0, 5));
    const asked = serve(base, undefined, '2026-05-31');
    const page = open();
    expect(await screen.findByText(/^Apr 1, 2026 to Apr 30, 2026, compared with/)).toBeTruthy();
    expect(monthShown()).toContain('April 2026');
    fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
    await screen.findByText(/^May 1, 2026 to May 31, 2026, compared with/);
    expect(screen.getByRole('button', { name: 'Next month' })).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('radio', { name: 'Year' }));
    await screen.findByText(/^Jan 1, 2026 to May 31, 2026, compared with/);
    expect(page.search().period).toBe('2026');
    const summaries = asked.filter(({ path }) => path === '/api/reports/summary');
    expect(summaries.map(({ query }) => query)).toEqual([
      {},
      { period: '2026-05' },
      { period: '2026' },
    ]);
  });

  it('goes to another month, and keeps the one that was chosen, also the last full one', async () => {
    serve(base);
    const page = open();
    await settled();
    fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
    await waitFor(() => expect(page.search().period).toBe('2026-05'));
    await screen.findByText(/^May 1, 2026 to May 17, 2026, compared with/);
    expect(screen.getByRole('button', { name: 'Next month' })).toHaveProperty('disabled', true);
    expect(screen.getByText('May 2025 to Apr 2026, days 1 to 17')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }));
    await waitFor(() => expect(page.search().period).toBe('2026-04'));
  });

  it('gives both amounts and no percentage when records cover only a part', async () => {
    serve(base, '2026-03-05');
    open();
    await settled();
    expect(card('Spending')).toBe('Spending$300.00Up $120.00');
    expect(card('Savings rate')).toBe('Savings rate70.0%');
    expect(items('Spent more than the month before, CAD')).toEqual([
      'Food$300.00, was $100.00Up $200.00',
    ]);
    expect(screen.getByText(/Records begin on Mar 5, 2026/)).toBeTruthy();
    expect(screen.getByText('The records cover none of these months in full.')).toBeTruthy();
  });

  it('has figures without a comparison when there are no records before', async () => {
    serve(base, '2026-04-01');
    open();
    await settled();
    expect(card('Income')).toBe('Income$1,000.00');
    expect(card('Savings rate')).toBe('Savings rate70.0%');
    expect(screen.getByRole('note').textContent).toContain('There is nothing to compare with');
    expect(items('Top categories, CAD')).toEqual(['Food100.0% of spending$300.00']);
    expect(screen.queryByText(/No comparison/)).toBeNull();
  });

  it('has no savings rate without income, and says why there is no flow', async () => {
    serve([
      line('2026-04-10', -25000, [food]),
      line('2026-04-11', 3000, [car], { countsAs: 'expense' }),
    ]);
    open();
    await settled();
    expect(card('Savings rate')).toBe('Savings rate–');
    expect(screen.queryByRole('figure', { name: 'From income to spending' })).toBeNull();
    expect(screen.getByText(/Not drawn: a group below zero/)).toBeTruthy();
    // It has more money back than spent, so it is no top category.
    expect(items('Top categories, CAD')).toHaveLength(1);
  });

  it('says so when a month has nothing', async () => {
    serve(base);
    open('?period=2024-02');
    expect(await screen.findByText('Nothing in February 2024')).toBeTruthy();
    // The first month that there are records of.
    fireEvent.click(screen.getByRole('button', { name: 'Go to January 2025' }));
    expect(await screen.findByText('Nothing in January 2025')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Go to/ })).toBeNull();
  });

  it('hides the amounts', async () => {
    serve(base);
    open('', true);
    const section = await settled();
    expect(section.textContent).not.toMatch(/\$\d/);
  });

  it('keeps the currencies apart', async () => {
    serve([...base, line('2026-04-10', -700, [car], { currency: 'USD' })]);
    open();
    await settled();
    const usd = screen.getByRole('region', { name: 'US dollars' });
    expect(within(usd).getByRole('list', { name: 'Top categories, USD' }).textContent).toContain(
      'Car',
    );
    expect(within(usd).getByRole('heading', { level: 2, name: 'US dollars' })).toBeTruthy();
    expect(within(usd).getByRole('heading', { level: 3, name: 'Top payees' })).toBeTruthy();
  });
});

describe('a year', () => {
  const table = (name: string) => screen.findByLabelText(name, { selector: 'table' });

  it('is this one so far, beside the same days of the year before', async () => {
    const asked = serve(base);
    const page = open();
    await settled();
    fireEvent.click(screen.getByRole('radio', { name: 'Year' }));
    await screen.findByText(/^Jan 1, 2026 to May 17, 2026, compared with/);
    expect(page.search()).toMatchObject({ per: 'year' });
    expect(page.search().period).toBeUndefined();
    expect(asked.at(-1)?.query).toEqual({ per: 'year' });
    expect(screen.getByRole('heading', { level: 1, name: 'Year in review' })).toBeTruthy();
    expect(card('Spending')).toBe('Spending$500.00Up $440.00 (733.3%)');
    expect(screen.queryByText(/than the average/)).toBeNull();
  });

  it('goes to the last full month from this year, and to December from another', async () => {
    serve(base);
    const page = open('?per=year');
    await settled();
    fireEvent.click(screen.getByRole('radio', { name: 'Month' }));
    await screen.findByText(/^Apr 1, 2026 to Apr 30, 2026, compared with/);
    expect([page.search().per, page.search().period]).toEqual([undefined, undefined]);
    cleanup();
    const other = open('?period=2025');
    await settled();
    fireEvent.click(screen.getByRole('radio', { name: 'Month' }));
    await waitFor(() => expect(other.search().period).toBe('2025-12'));
  });

  it.each([
    ['2026-05-17', '2026-04'],
    ['2027-01-01', '2026-12'],
    ['2028-02-29', '2028-01'],
  ])('goes to the last full month from this year, also a chosen one, on %s', async (on, month) => {
    vi.setSystemTime(new Date(`${on}T12:00:00`));
    const asked = serve(base, undefined, on);
    const page = open(`?period=${on.slice(0, 4)}`);
    await screen.findByRole('heading', { level: 1, name: 'Year in review' });
    await waitFor(() => expect(asked.some(({ path }) => path.endsWith('/summary'))).toBe(true));
    fireEvent.click(screen.getByRole('radio', { name: 'Month' }));
    await waitFor(() => expect(monthShown()).toContain(formatMonth(month)));
    expect([page.search().per, page.search().period]).toEqual([undefined, undefined]);
    const last = asked.filter(({ path }) => path.endsWith('/summary')).at(-1);
    expect(last?.query).toEqual({});
  });

  it('has its months, and opens the lines of one', async () => {
    serve(base);
    const page = open('?per=year');
    await settled();
    const months = await table('Net income by month, CAD');
    expect(months.querySelectorAll('tbody tr[data-row]')).toHaveLength(5);
    fireEvent.click(within(months).getByRole('button', { name: '$300.00' }));
    const panel = await screen.findByRole('dialog');
    expect(await within(panel).findByText('2 lines')).toBeTruthy();
    expect(page.search()).toMatchObject({ currency: 'CAD', month: '2026-04', part: 'spending' });
    fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(page.search().month).toBeUndefined());
  });

  it('has every category beside the year before, and opens each side', async () => {
    const asked = serve(base);
    const page = open('?per=year');
    await settled();
    const categories = await table('Spending by category, compared, CAD');
    const row = categories.querySelector<HTMLElement>(`tr[data-row="${food}"]`);
    expect(row?.textContent).toContain('$60.00');
    fireEvent.click(within(row as HTMLElement).getByRole('button', { name: '$60.00' }));
    await screen.findByRole('heading', { level: 1, name: 'Food' });
    expect(page.search().date).toBe('2025-01-01..2025-05-17');
    fireEvent.click(screen.getByRole('link', { name: 'Back to the summary' }));
    const again = await table('Spending by category, compared, CAD');
    // The total of the year before opens its lines.
    const footer = again.querySelector('tfoot') as HTMLElement;
    fireEvent.click(within(footer).getByRole('button', { name: '$60.00' }));
    const panel = await screen.findByRole('dialog');
    expect(await within(panel).findByText('1 line')).toBeTruthy();
    const lines = asked.filter(({ path }) => path === '/api/reports/lines');
    expect(lines.at(-1)?.query).toMatchObject({ date: '2025-01-01..2025-05-17' });
  });

  it('has every category alone when there is no year before', async () => {
    serve(base);
    open('?period=2025');
    await settled();
    expect(await table('Spending by category, CAD')).toBeTruthy();
  });
});

it.each([
  ['2026-07', '2026-05', 'Months to come are not shown. This is May 2026 in place of Jul 2026.'],
  ['2027', '2026', 'Years to come are not shown. This is 2026 in place of 2027.'],
])('puts the current period in the URL for %s, and says so', async (asked, shown, note) => {
  serve(base);
  const page = open(`?period=${asked}`);
  expect(await screen.findByText(note)).toBeTruthy();
  await waitFor(() => expect(page.search().period).toBe(shown));
  await settled();
  expect(screen.getByText(note)).toBeTruthy();
});

it('is a press away from the reports', async () => {
  serve(base);
  const history = createMemoryHistory({ initialEntries: ['/reports'] });
  render(<App router={createAppRouter(history)} />);
  fireEvent.click(await screen.findByRole('link', { name: 'Monthly summary' }));
  await settled();
  expect(history.location.pathname).toBe('/reports/summary');
});
