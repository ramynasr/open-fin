import { cleanup, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resolveRange } from '@/shared/dates';
import { filterQuery } from '@/shared/filters';
import type { LedgerLine } from '@/shared/ledger';
import { buildReport, reportQuery } from '@/shared/reports';
import { stubServer } from '@/web/features/accounts/testing';
import { anyAmount, loadCard } from '@/web/features/overview/testing';
import { testId, testLine, testReference } from '@/web/lib/testing';

const on = '2026-05-17';
const [food, pay] = [testId(10), testId(16)];
const abroad = { currency: 'USD', accountId: testId(3) } as const;
const base = [
  testLine('2026-04-10', -16000, [food]),
  testLine('2026-04-15', 300000, [pay]),
  testLine('2026-05-02', -9500, [food]),
  testLine('2026-05-04', -4500, [food], abroad),
  testLine('2026-05-15', 310000, [pay]),
];

const serve = (lines: LedgerLine[]) =>
  stubServer(({ path }) => {
    const { pathname, searchParams } = new URL(path, 'http://localhost');
    if (pathname !== '/api/reports') throw new Error(`Nothing answers ${path}`);
    const params = Object.fromEntries(searchParams);
    const { dates } = filterQuery.parse(params);
    if (!dates) throw new Error('Expected dates');
    return buildReport(lines, reportQuery.parse(params), testReference, resolveRange(dates, on));
  });
const textOf = async (id: string) => {
  const text = (await loadCard(id)).textContent;
  cleanup();
  return text;
};
const cards = ['spending-by-month', 'income-by-month', 'cash-flow'];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 4, 17, 12) });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('has the totals of twelve months, and the others beside them', async () => {
  serve(base);
  const spending = await textOf('spending-by-month');
  expect(spending).toMatch(/Jun 2025 to today, CAD.*\$255\.00.*Also US\$45\.00 in USD/);
  const income = await textOf('income-by-month');
  expect(income).toMatch(/CAD.*\$6,100\.00/);
  expect(income, 'nothing came in there').not.toMatch(/Also/);
  expect(await textOf('cash-flow')).toMatch(
    /\$5,845\.00In \$6,100\.00, out \$255\.00Also -US\$45\.00 in USD/,
  );
});

it('has each month in the table of its chart', async () => {
  serve(base);
  const card = await loadCard('spending-by-month');
  const rows = within(card).getAllByRole('row', { hidden: true });
  expect(rows).toHaveLength(13);
  expect(rows.slice(-2).map((row) => row.textContent)).toEqual([
    'Apr 2026$160.00',
    'May 2026$95.00',
  ]);
});

it('begins each card with a currency that has figures on its side', async () => {
  serve([
    testLine('2026-05-02', -9500, [food]),
    testLine('2026-05-15', 310000, [pay], abroad),
    testLine('2026-05-16', -2000, [food], abroad),
  ]);
  expect(await textOf('income-by-month')).toMatch(/to today, USD.*US\$3,100\.00/);
  expect(await textOf('spending-by-month')).toMatch(/to today, CAD\$95\.00Also US\$20\.00 in USD/);
  expect(await textOf('cash-flow')).toMatch(/to today, CAD-\$95\.00.*Also US\$3,080\.00 in USD/);
});

it('says what will be there when its own side has nothing', async () => {
  serve([testLine('2026-05-02', -9500, [food])]);
  expect(await textOf('income-by-month')).toMatch(/No income in the last 12 months/);
  expect(await textOf('spending-by-month')).toMatch(/\$95\.00/);
  serve([testLine('2026-05-15', 310000, [pay])]);
  expect(await textOf('spending-by-month')).toMatch(/Nothing spent in the last 12 months/);
  serve([]);
  expect(await textOf('cash-flow')).toMatch(/Nothing came in or went out in the last 12 months/);
});

it('hides every amount, on the axis of the chart too', async () => {
  serve(base);
  for (const id of cards) {
    expect(await textOf(id), 'shown').toMatch(anyAmount);
    const card = await loadCard(id, { isHidden: true });
    expect(card.querySelector('.recharts-cartesian-axis-tick-value'), id).toBeTruthy();
    expect(card.textContent, id).not.toMatch(anyAmount);
    cleanup();
  }
});
