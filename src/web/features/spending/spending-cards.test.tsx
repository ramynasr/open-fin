import { cleanup, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LedgerLine } from '@/shared/ledger';
import { buildSpending, spendingQuery } from '@/shared/spending';
import { stubServer } from '@/web/features/accounts/testing';
import { anyAmount, loadCard } from '@/web/features/overview/testing';
import { testId, testLine, testReference } from '@/web/lib/testing';

const [food, groceries, car, pay] = [10, 11, 13, 16].map(testId) as [
  string,
  string,
  string,
  string,
];
const abroad = { currency: 'USD', accountId: testId(3) } as const;
const base = [
  testLine('2026-04-10', -10000, [food, groceries]),
  testLine('2026-04-30', -6000, [car]),
  testLine('2026-05-02', -8000, [food, groceries]),
  testLine('2026-05-03', -1500, [car]),
  testLine('2026-05-04', -4500, [car], abroad),
];

function serve(lines: LedgerLine[], { on = '2026-05-17', since = '2025-01-01' } = {}) {
  vi.setSystemTime(new Date(`${on}T12:00:00`));
  return stubServer(({ path }) => {
    const { pathname, searchParams } = new URL(path, 'http://localhost');
    if (pathname !== '/api/spending') throw new Error(`Nothing answers ${path}`);
    const query = spendingQuery.parse(Object.fromEntries(searchParams));
    return buildSpending(lines, query, testReference, { on, since });
  });
}
const textOf = async (id: string) => (await loadCard(id)).textContent;
/** Each row as its name, share and amount. */
const rowsOf = (card: HTMLElement) =>
  within(card)
    .queryAllByRole('listitem')
    .map((row) => row.textContent);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('spending this month', () => {
  it('has the total so far, against the same days of the month before', async () => {
    serve(base);
    const text = await textOf('spending-month');
    expect(text).toMatch(/May 1 – 17, 2026, CAD/);
    expect(text).toMatch(/\$95\.00.*Down \$5\.00 \(5\.0%\)/);
    expect(text).toMatch(/\$100\.00 by this day in Apr 2026/);
    expect(text).toMatch(/Also US\$45\.00 in USD/);
  });

  it('is the month it is to the server, whatever the clock of the page says', async () => {
    const sent = serve(base, { on: '2026-05-31' });
    vi.setSystemTime(new Date(2026, 5, 1, 0, 5));
    expect(await textOf('spending-month')).toMatch(/May 2026, CAD/);
    expect(sent.map(({ path }) => path)).toEqual(['/api/spending?by=category&compare=prior']);
  });

  it('says that the month before is shorter, when all of it is compared', async () => {
    const lines = [testLine('2026-02-28', -4000, [food]), testLine('2026-03-31', -5000, [food])];
    serve(lines, { on: '2026-03-31' });
    const text = await textOf('spending-month');
    expect(text).toMatch(/\$40\.00 in all of Feb 2026, which has 28 days/);
    expect(text).not.toMatch(/by this day/);
    cleanup();
    serve(lines, { on: '2026-03-28' });
    expect(await textOf('spending-month')).toMatch(/\$40\.00 by this day in Feb 2026/);
  });

  it('gives no percentage against a month the records cover in part, and says since when', async () => {
    serve(base, { since: '2026-04-05' });
    const text = await textOf('spending-month');
    expect(text).toMatch(/Down \$5\.00/);
    expect(text).not.toMatch(/%|new/);
    expect(text).toMatch(/Records begin on Apr 5, 2026/);
  });

  it('says "new" as the spending page does, when the days before had nothing', async () => {
    serve([testLine('2026-04-30', -6000, [car]), testLine('2026-05-02', -8000, [food])]);
    expect(await textOf('spending-month')).toMatch(/Up \$80\.00 \(new\)/);
  });

  it('says why there is nothing to compare with', async () => {
    serve(
      base.filter(({ date }) => date >= '2026-05-01'),
      { since: '2026-05-01' },
    );
    expect(await textOf('spending-month')).toMatch(/There are no records from those days/);
  });

  it('is empty until something is spent, whatever came in', async () => {
    serve([testLine('2026-05-15', 310000, [pay])]);
    expect(await textOf('spending-month')).toMatch(/Nothing spent yet/);
  });
});

describe('top categories', () => {
  it('has the largest first, each leading to its lines', async () => {
    serve(base);
    const card = await loadCard('top-categories');
    expect(rowsOf(card)).toEqual(['Food84.2%$80.00', 'Car15.8%$15.00']);
    expect(card.textContent).toMatch(/Also US\$45\.00 in USD/);
    expect(within(card).getByRole('link', { name: 'Food' }).getAttribute('href')).toBe(
      `/reports/category/${food}?date=recent-1-month&type=spending`,
    );
  });

  it('has five at most, and not one that only the month before has', async () => {
    const paths = [[food], [car], [testId(15)], [testId(12)], [testId(18)], []];
    serve([
      ...paths.map((path, index) =>
        testLine('2026-05-02', -1000 * (index + 1), path, { kind: 'expense', countsAs: 'expense' }),
      ),
      testLine('2026-04-02', -90000, [testId(14)]),
    ]);
    const rows = rowsOf(await loadCard('top-categories'));
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatch(/\$60\.00$/);
    expect(rows.join()).not.toMatch(/Fuel|\$10\.00/);
  });

  it('shows a month that has only refunds', async () => {
    serve([
      testLine('2026-04-10', -10000, [food]),
      testLine('2026-05-02', 2500, [food], { kind: 'expense', countsAs: 'expense' }),
    ]);
    expect(rowsOf(await loadCard('top-categories'))).toEqual(['Food–-$25.00']);
  });

  it('shows a refund after what was spent', async () => {
    serve([
      testLine('2026-05-02', -8000, [food]),
      testLine('2026-05-03', 2000, [car], { kind: 'expense', countsAs: 'expense' }),
    ]);
    const card = await loadCard('top-categories');
    expect(rowsOf(card)).toEqual([
      expect.stringMatching(/^Food.*\$80\.00$/),
      expect.stringMatching(/^Car.*-\$20\.00$/),
    ]);
    const widths = [...card.querySelectorAll<HTMLElement>('li [style]')].map(
      ({ style }) => style.width,
    );
    expect(widths, 'no bar for money back, and none past the end').toEqual(['100%', '0%']);
  });

  it('is empty in a month without any, and names no other currency without spending', async () => {
    serve([testLine('2026-04-10', -10000, [food])]);
    expect(await textOf('top-categories')).toMatch(/Nothing spent this month yet/);
    cleanup();
    serve([testLine('2026-05-02', -8000, [food]), testLine('2026-04-02', -4500, [car], abroad)]);
    for (const id of ['top-categories', 'spending-month']) {
      expect(await textOf(id), id).not.toMatch(/Also/);
      cleanup();
    }
  });
});

it('begins with the currency spent this month, whatever the months before had', async () => {
  serve([testLine('2026-03-10', -10000, [food]), testLine('2026-05-04', -4500, [car], abroad)]);
  expect(await textOf('spending-month')).toMatch(/2026, USD.*US\$45\.00/);
  cleanup();
  const card = await loadCard('top-categories');
  expect(card.textContent).toMatch(/2026, USD/);
  expect(rowsOf(card)).toEqual(['Car100.0%US$45.00']);
});

it('hides every amount, on the axis of the chart too', async () => {
  serve(base);
  for (const id of ['spending-month', 'top-categories']) {
    expect((await loadCard(id)).textContent, 'shown').toMatch(anyAmount);
    cleanup();
    expect((await loadCard(id, { isHidden: true })).textContent, id).not.toMatch(anyAmount);
    cleanup();
  }
});
