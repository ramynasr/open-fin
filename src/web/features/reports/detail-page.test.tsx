import { createMemoryHistory } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveRange } from '@/shared/dates';
import { buildDetail, detailQuery } from '@/shared/detail';
import { filterQuery } from '@/shared/filters';
import type { LedgerLine } from '@/shared/ledger';
import { categoryKinds } from '@/shared/lists';
import {
  buildReport,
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
const [food, groceries, car, pay] = [testId(10), testId(11), testId(13), testId(16)];
const [cottage, bakery] = [testId(30), testId(40)];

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
const noPayee = { payeeId: null, payeeName: null };
const base = [
  line('2025-05-10', -6000, [food, groceries]),
  line('2026-04-10', -10000, [food, groceries], { tagIds: [cottage] }),
  line('2026-04-11', 1000, [food, groceries]),
  line('2026-04-20', -3000, [food], noPayee),
  line('2026-04-22', -8000, [car]),
  line('2026-04-30', 200000, [pay]),
  line('2026-05-02', -5000, [food]),
];

/** Answers as the server does, from these lines. Only the dates of the filter are applied. */
function serve(lines: LedgerLine[], since: string | null = '2025-01-01', on = pageDay) {
  const asked: { path: string; query: Record<string, string> }[] = [];
  vi.stubGlobal('fetch', async (input: string) => {
    const { pathname: path, searchParams } = new URL(input, 'http://localhost');
    const query = Object.fromEntries(searchParams);
    asked.push({ path, query });
    if (path === '/api/reference') return Response.json(testReference);
    if (path === '/api/reports/saved') return Response.json([]);
    if (path === '/api/spending') {
      const own = spendingQuery.parse(query);
      return Response.json(buildSpending(lines, own, testReference, { on, since }));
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
    const page: ReportLinesPage = {
      items,
      nextCursor: null,
      total: { amount: sumLines(items, config, drill.part), count: items.length },
      kinds: categoryKinds.filter((kind) => items.some((line) => line.kind === kind)),
      range,
    };
    return Response.json(page);
  });
  return asked;
}

function open(path: string, isHidden = false) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(
    <PrivacyProvider hidden={isHidden}>
      <App router={router} />
    </PrivacyProvider>,
  );
  return {
    path: () => router.state.location.pathname,
    search: () => router.state.location.search as Record<string, string | undefined>,
    href: () => router.state.location.href,
    back: () => router.history.back(),
  };
}
const openFood = (search = '?date=last-1-month') => open(`/reports/category/${food}${search}`);

const heading = (name: string) => screen.findByRole('heading', { level: 1, name });
const chart = (name = 'Spending by month') => screen.findByRole('figure', { name });
const table = (name: string) => screen.findByLabelText(name, { selector: 'table' });
const card = (label: RegExp) => screen.getByText(label).closest('.bg-card')?.textContent;
const texts = (grid: HTMLElement) =>
  [...grid.querySelectorAll('tbody tr[data-row], tfoot tr')].map((row) =>
    [...row.querySelectorAll('td')]
      .map((cell) => cell.textContent)
      .filter(Boolean)
      .join(' | '),
  );
const rowsOf = (figure: HTMLElement) =>
  within(figure)
    .getAllByRole('row')
    .map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent).join(' | '));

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

describe('a category', () => {
  it('has its total, share, average and twelve monthly bars', async () => {
    serve(base);
    openFood();
    await heading('Food');
    const bars = rowsOf(await chart());
    expect(bars).toHaveLength(14);
    expect(bars.slice(1, 3)).toEqual(['May 2025 | $60.00', 'Jun 2025 | $0.00']);
    expect(bars.slice(-2)).toEqual(['Apr 2026 | $120.00', 'Average | $15.00']);
    expect(card(/^Spent, Apr 1, 2026 to Apr 30, 2026/)).toContain('$120.00');
    expect(card(/^Share of all spending/)).toContain('60.0%');
    expect(card(/^Average per month/)).toContain('$15.00');
    expect(screen.getByText(/12 full months, May 2025 to Apr 2026/)).toBeTruthy();
    expect(screen.getByText('$10.00', { selector: 'p *' }).closest('p')?.textContent).toBe(
      'After $10.00 of refunds.',
    );
  });

  it('has its sub-categories, payees, largest lines and every line', async () => {
    serve(base);
    openFood();
    expect(texts(await table('Spending by category, CAD'))).toEqual([
      'Groceries | $90.00 | 75.0% | 2',
      'Food, no sub-category | $30.00 | 25.0% | 1',
      'Total | $120.00 | 3',
    ]);
    expect(texts(await table('Spending by payee, CAD'))).toEqual([
      'Harbour Bakery | $90.00 | 75.0% | 2',
      'No payee | $30.00 | 25.0% | 1',
      'Total | $120.00 | 3',
    ]);
    const largest = screen.getByRole('list', { name: 'Largest lines, CAD' });
    expect(within(largest).getAllByRole('listitem')).toHaveLength(2);
    expect(within(largest).getAllByRole('listitem')[0]?.textContent).toContain('$100.00');
    const lines = await table('Lines of Food, CAD');
    await waitFor(() => expect(texts(lines)).toHaveLength(3));
    const link = await screen.findByRole('link', { name: 'Open in Transactions' });
    const { pathname, searchParams } = new URL(link.getAttribute('href') ?? '', 'http://localhost');
    expect([pathname, searchParams.get('category'), searchParams.get('date')]).toEqual([
      '/transactions',
      food,
      'last-1-month',
    ]);
    expect(screen.getByText(/That list shows splits whole/)).toBeTruthy();
  });

  it('leaves no comma after the date of a line whose category has no known name', async () => {
    serve([
      line('2026-04-10', -10000, [food, groceries]),
      line('2026-04-11', -9000, [food, testId(19)]),
      line('2026-04-12', -8000, []),
    ]);
    open(`/reports/payee/${bakery}?date=last-1-month`);
    const largest = await screen.findByRole('list', { name: 'Largest lines, CAD' });
    const details = within(largest)
      .getAllByRole('listitem')
      .map((item) => item.querySelector('.text-xs')?.textContent);
    expect(details).toEqual([
      'Apr 10, 2026, Groceries',
      'Apr 11, 2026',
      'Apr 12, 2026, Uncategorised',
    ]);
  });

  it('covers twelve full months and the one in progress without dates', async () => {
    const asked = serve(base);
    openFood('');
    const bars = rowsOf(await chart());
    expect(bars).toHaveLength(15);
    expect(bars.at(-2)).toBe('May 2026 | $50.00');
    expect(asked.find(({ path }) => path === '/api/reports/detail')?.query.date).toBe(
      'recent-13-month',
    );
    expect(screen.getByRole('button', { name: 'Dates: Recent 13 months' })).toBeTruthy();
    expect(screen.getByText(/May 2026 is still in progress/)).toBeTruthy();
  });

  it('knows from the server that the month is still in progress', async () => {
    vi.setSystemTime(new Date(2026, 5, 1, 0, 5));
    serve(base, undefined, '2026-05-30');
    openFood('');
    await chart();
    expect(screen.getByText(/May 2026 is still in progress/)).toBeTruthy();
    expect(screen.queryByText(/^The bars are whole months/)).toBeNull();
  });

  it('says up to when it is without a first day', async () => {
    serve(base);
    openFood('?date=all');
    await chart();
    expect(card(/^Spent up to May 17, 2026$/)).toContain('$230.00');
    expect(screen.queryByText(/The bars are whole months/)).toBeNull();
  });

  it('opens the lines of a month, and nothing for a month without any', async () => {
    serve(base);
    const page = openFood();
    const bars = await chart();
    expect(within(bars).getAllByRole('button')).toHaveLength(2);
    fireEvent.click(within(bars).getByRole('button', { name: '$60.00' }));
    const panel = await screen.findByRole('dialog', { name: 'Food' });
    expect(await within(panel).findByText('1 line')).toBeTruthy();
    expect(within(panel).getByText('May 2025')).toBeTruthy();
    expect(page.search()).toMatchObject({ currency: 'CAD', month: '2025-05' });
    fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(page.search().month).toBeUndefined());
  });

  it('opens the lines of a month over all time, and of none that has no bar', async () => {
    const asked = serve(base);
    openFood('?date=all&currency=CAD&month=2025-05');
    const panel = await screen.findByRole('dialog', { name: 'Food' });
    expect(await within(panel).findByText('$60.00', { selector: 'p *' })).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // The bars begin with the records.
    expect(rowsOf(await chart())[1]).toBe('Jan 2025 | $0.00');
    const dates = asked
      .filter(({ path, query }) => path === '/api/reports/lines' && query.period)
      .map(({ query }) => query.date);
    expect(dates).toEqual(['2025-01-01..2026-05-17']);
    cleanup();
    const later = serve(base);
    openFood('?date=last-1-month&currency=CAD&month=2019-01');
    await chart();
    await table('Lines of Food, CAD');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(later.some(({ query }) => query.period === '2019-01')).toBe(false);
  });

  it('shows one sub-category alone, and leads back up', async () => {
    serve(base);
    const page = openFood();
    fireEvent.click(within(await table('Spending by category, CAD')).getByText('Groceries'));
    await heading('Groceries');
    expect(page.path()).toBe(`/reports/category/${groceries}`);
    expect(page.search().date).toBe('last-1-month');
    await waitFor(() => expect(card(/^Spent, /)).toContain('$90.00'));
    fireEvent.click(screen.getByRole('link', { name: 'Food' }));
    await heading('Food');
    fireEvent.click(
      within(await table('Spending by category, CAD')).getByText('Food, no sub-category'),
    );
    await heading('Food, no sub-category');
    await waitFor(() => expect(card(/^Spent, /)).toContain('$30.00'));
    expect(page.path()).toBe(`/reports/category/own_${food}`);
  });

  it('opens a payee with only its part in the category', async () => {
    serve(base);
    const page = openFood('?date=last-1-month&q=line');
    fireEvent.click(within(await table('Spending by payee, CAD')).getByText('Harbour Bakery'));
    await heading('Harbour Bakery');
    expect(page.path()).toBe(`/reports/payee/${bakery}`);
    expect(page.search()).toMatchObject({ date: 'last-1-month', q: 'line', category: food });
    expect(screen.getByText('Category: Food')).toBeTruthy();
    expect(await screen.findByText(/^Share of the filtered spending/)).toBeTruthy();
  });

  it('opens a category with only what has no payee in it, and nothing about what counts', async () => {
    serve(base);
    for (const counted of ['', '&excluded=show']) {
      const page = open(`/reports/payee/none?date=last-1-month${counted}`);
      await heading('No payee');
      fireEvent.click(within(await table('Spending by category, CAD')).getByText('Food'));
      await heading('Food');
      expect(page.search()).toMatchObject({ date: 'last-1-month', payee: 'none' });
      // The page itself says that it is about spending.
      for (const name of ['counts', 'reports', 'kind']) expect(page.search()[name]).toBeUndefined();
      cleanup();
    }
  });

  it("keeps the owner's own condition on the kind in what it opens", async () => {
    serve(base);
    const page = open('/reports/payee/none?date=last-1-month&kind=expense');
    await heading('No payee');
    fireEvent.click(within(await table('Spending by category, CAD')).getByText('Food'));
    await heading('Food');
    expect(page.search()).toMatchObject({ payee: 'none', kind: 'expense' });
    expect(page.search().counts).toBeUndefined();
  });

  it('says so when what is inside cannot be opened as only a part', async () => {
    serve(base);
    // One filter cannot ask for both of two tags.
    const page = open(`/reports/tag/${cottage}?date=last-1-month&tag=${testId(31)}`);
    await heading('Cottage');
    const grid = await table('Spending by category, CAD');
    expect(screen.getByText(/opens with all of its spending in these dates/)).toBeTruthy();
    fireEvent.click(within(grid).getByText('Food'));
    await heading('Food');
    expect(page.search().tag).toBe(testId(31));
  });

  it('counts income as money that came in, in its own words', async () => {
    serve(base);
    open(`/reports/category/${pay}?date=last-1-month`);
    await heading('Pay');
    expect(rowsOf(await chart('Income by month')).at(-2)).toBe('Apr 2026 | $2,000.00');
    expect(card(/^Received, /)).toContain('$2,000.00');
    expect(card(/^Share of all income/)).toContain('100.0%');
    expect(screen.getByRole('list', { name: 'Largest lines, CAD' }).textContent).toContain(
      '$2,000.00',
    );
    // Its kind already says which of the two it is.
    expect(screen.queryByRole('radio', { name: 'Spending' })).toBeNull();
  });
});

it('shows a payee or tag as spending or as income', async () => {
  serve(base);
  const page = open(`/reports/payee/${bakery}?date=last-1-month`);
  await heading('Harbour Bakery');
  expect(texts(await table('Spending by category, CAD'))).toEqual([
    'Food | $90.00 | 52.9% | 2',
    'Car | $80.00 | 47.1% | 1',
    'Total | $170.00 | 3',
  ]);
  fireEvent.click(screen.getByRole('radio', { name: 'Income' }));
  expect(texts(await table('Income by category, CAD'))[0]).toBe('Pay | $2,000.00 | 100.0% | 1');
  expect(page.search().type).toBe('income');
  // The payee has spending as well, which the register is to leave out.
  await waitFor(() => {
    const link = screen.getByRole('link', { name: 'Open in Transactions' });
    const { pathname, searchParams } = new URL(link.getAttribute('href') ?? '', 'http://localhost');
    expect([pathname, searchParams.get('payee'), searchParams.get('counts')]).toEqual([
      '/transactions',
      bakery,
      'income',
    ]);
  });
  cleanup();
  open(`/reports/tag/${cottage}?date=last-1-month`);
  await heading('Cottage');
  await chart();
  expect(card(/^Spent, /)).toContain('$100.00');
});

describe('the averages', () => {
  it('say when the records begin, and leave out months before that', async () => {
    serve(base.slice(1), '2026-03-15');
    openFood();
    await chart();
    expect(card(/^Average per month/)).toContain('$120.00');
    expect(screen.getByText(/one full month, Apr 2026/)).toBeTruthy();
    expect(screen.getByText(/Records begin on Mar 15, 2026/)).toBeTruthy();
    expect(rowsOf(await chart()).slice(1, 2)).toEqual(['May 2025 | No data']);
  });

  it('are none without a full month', async () => {
    serve(base.slice(-1), '2026-05-02');
    openFood('');
    await chart();
    expect(screen.getByText(/no full month of records/i)).toBeTruthy();
    expect(rowsOf(await chart()).at(-1)).toBe('May 2026 | $50.00');
  });
});

describe('the way back', () => {
  it('leads to the spending page as it was', async () => {
    serve(base);
    const page = open('/spending?period=2026-04&view=shares&compare=none');
    fireEvent.click(within(await table('Spending by category, CAD')).getByText('Food'));
    await heading('Food');
    expect(page.search().date).toBe('2026-04-01..2026-04-30');
    await waitFor(() => expect(card(/^Spent, /)).toContain('$120.00'));
    expect(document.activeElement).toBe(document.querySelector('main'));
    const link = screen.getByRole('link', { name: 'Back to Spending' });
    link.focus();
    fireEvent.click(link);
    await heading('Spending');
    expect(page.href()).toBe('/spending?period=2026-04&view=shares&compare=none');
    // The link is gone with its page.
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('main')));
  });

  it('moves with today when the period on the spending page does', async () => {
    serve(base);
    const page = open('/spending?per=quarter');
    fireEvent.click(within(await table('Spending by category, CAD')).getByText('Food'));
    await heading('Food');
    expect(page.search().date).toBe('recent-1-quarter');
  });

  it('leads to the report as it was, from its table, its chart and its table of periods', async () => {
    serve(base);
    const page = open('/reports?chart=bars&q=x');
    fireEvent.click(within(await table('Spending by category, CAD')).getByText('Food'));
    await heading('Food');
    expect(page.search()).toMatchObject({ date: 'last-1-month', q: 'x', type: 'spending' });
    fireEvent.click(screen.getByRole('link', { name: 'Back to the report' }));
    await heading('Reports');
    expect(page.href()).toBe('/reports?chart=bars&q=x');
    const bars = await chart('Spending by category');
    fireEvent.click(within(bars).getByRole('button', { name: '$80.00' }));
    await heading('Car');
    page.back();
    await heading('Reports');
    fireEvent.click(await screen.findByRole('radio', { name: 'Donut' }));
    await screen.findByRole('columnheader', { name: 'Share' });
    const ring = await chart('Spending by category');
    fireEvent.click(within(ring).getByRole('button', { name: '$120.00' }));
    await heading('Food');
    cleanup();
    open('/reports?view=matrix&date=recent-3-month');
    const grid = await table('Spending by category per month, CAD');
    fireEvent.click(within(grid).getByRole('button', { name: /^Food, total: / }));
    await heading('Food');
  });

  it('keeps what a report counts, and opens the lines of an account as before', async () => {
    serve([...base, line('2026-04-12', -700, [food], { inReports: false, countsAs: null })]);
    const page = open('/reports?excluded=show');
    fireEvent.click(within(await table('Spending by category, CAD')).getByText(/^Food/));
    await heading('Food');
    expect(page.search().excluded).toBe('show');
    expect(await screen.findByText('Counts what you leave out of reports.')).toBeTruthy();
    expect(card(/^Spent, /)).toContain('$127.00');
    cleanup();
    open('/reports?by=account');
    fireEvent.click(within(await table('Spending by account, CAD')).getByText('Everyday'));
    expect(await screen.findByRole('dialog', { name: 'Spending: Everyday' })).toBeTruthy();
  });

  it('is a report over the same dates when nothing else is known', async () => {
    serve(base);
    openFood('?date=last-1-month&back=https://example.com');
    await heading('Food');
    expect(screen.queryByRole('link', { name: /^Back to/ })).toBeNull();
    const link = screen.getByRole('link', { name: 'All spending by category' });
    expect(link.getAttribute('href')).toBe('/reports?date=last-1-month&type=spending&by=category');
  });
});

it('keeps currencies apart', async () => {
  const dollars = { currency: 'USD', accountId: testId(3) } as const;
  serve([...base, line('2026-04-02', -700, [food], dollars)]);
  openFood();
  const section = await screen.findByRole('region', { name: 'US dollars' });
  expect(
    within(section)
      .getByText(/^Spent, /)
      .closest('.bg-card')?.textContent,
  ).toContain('US$7.00');
  expect(within(section).queryByText(/(?<!US)\$\d/)).toBeNull();
});

it('hides amounts in the chart too', async () => {
  serve(base);
  open(`/reports/category/${food}?date=last-1-month`, true);
  await chart();
  expect(document.body.textContent).not.toMatch(/\$\d/);
});

it('says when there is nothing, when it does not exist, and when it could not be read', async () => {
  serve(base.slice(0, 1));
  openFood();
  await chart();
  expect(screen.getByText('There is no spending here in these dates.')).toBeTruthy();
  cleanup();
  serve([]);
  openFood();
  expect(await screen.findByRole('heading', { name: 'Nothing in these months' })).toBeTruthy();
  for (const path of [`category/${testId(99)}`, 'payee/bakery', `account/${testId(1)}`]) {
    cleanup();
    open(`/reports/${path}`);
    expect(await screen.findByRole('heading', { name: 'Not found' }), path).toBeTruthy();
  }
  cleanup();
  vi.stubGlobal('fetch', async (input: string) =>
    input.startsWith('/api/reference')
      ? Response.json(testReference)
      : Response.json({ error: { code: 'invalid', message: 'No' } }, { status: 400 }),
  );
  openFood();
  expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
});
