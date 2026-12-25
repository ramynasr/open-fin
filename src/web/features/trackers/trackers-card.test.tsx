import { cleanup, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { LedgerLine } from '@/shared/ledger';
import {
  type Tracker,
  type TrackerSettings,
  trackerFigures,
  trackerLines,
} from '@/shared/trackers';
import { stubServer } from '@/web/features/accounts/testing';
import { anyAmount, loadCard } from '@/web/features/overview/testing';
import { testId, testLine } from '@/web/lib/testing';

const [on, since] = ['2026-05-17', '2025-01-01'];
const food = testId(10);
const settings: TrackerSettings = {
  ...{ name: 'Food at home', kind: 'category', itemIds: [food], accountIds: null },
  ...{ currency: 'CAD', monthlyTarget: 20_000, averageMonths: 3 },
};
const line = (amount: number, more: Partial<LedgerLine> = {}) =>
  testLine('2026-05-02', amount, [food], more);

function trackerOf(
  id: number,
  lines: LedgerLine[],
  changes: Partial<TrackerSettings> = {},
): Tracker {
  const own = { ...settings, ...changes };
  const { figures } = trackerFigures(trackerLines(lines, own), own, 80, { on, since });
  const gone = { items: 0, accounts: 0 };
  return { id: testId(id), name: own.name, settings: own, figures, problem: null, gone };
}
function serve(...trackers: Tracker[]) {
  const range = { from: '2026-05-01', to: on };
  return stubServer(() => ({ month: '2026-05', range, since, trackers }));
}
const rowsOf = async () => within(await loadCard('trackers')).getAllByRole('listitem');
const textOf = async (...trackers: Tracker[]) => {
  serve(...trackers);
  return (await rowsOf())[0]?.textContent;
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('has the first four trackers with the month so far, each leading to its page', async () => {
  serve(...[50, 51, 52, 53, 54, 55].map((id) => trackerOf(id, [line(-8000)])));
  const card = await loadCard('trackers');
  const rows = within(card).getAllByRole('listitem');
  expect(rows.map(({ textContent }) => textContent)).toEqual(
    Array(4).fill('Food at home$80.00 of $200.00'),
  );
  expect(card.textContent).toContain('May 2026');
  const link = within(rows[1] as HTMLElement).getByRole('link');
  expect(link.getAttribute('href')).toBe(`/trackers/${testId(51)}`);
  expect(within(card).getByRole('link', { name: 'All 6 trackers' })).toBeTruthy();
});

it('says when a month is over its target, near it or heading over it', async () => {
  // The rest of April had more than is left of the target.
  const usual = testLine('2026-04-25', -30_000, [food]);
  serve(
    trackerOf(50, [line(-8000)], { monthlyTarget: 7000 }),
    trackerOf(51, [line(-8000)], { monthlyTarget: 9000 }),
    trackerOf(53, [line(-8000), usual], { monthlyTarget: 11_000 }),
    trackerOf(52, [line(-8000)], { monthlyTarget: null }),
  );
  expect((await rowsOf()).map(({ textContent }) => textContent)).toEqual([
    'Food at home$80.00 of $70.00 ($10.00 over) Over target',
    'Food at home$80.00 of $90.00Near target',
    'Food at home$80.00 of $110.00Heading over target',
    'Food at home$80.00',
  ]);
});

it('says what is spent in another currency, also when that is all there is', async () => {
  const text = await textOf(trackerOf(50, [line(-1250, { currency: 'USD' })]));
  expect(text).toMatch(/^Food at home\$0\.00 of \$200\.00Also US\$12\.50 in USD$/);
});

it('shows a month that has only a refund', async () => {
  const refund = line(1500, { kind: 'expense', countsAs: 'expense' });
  expect(await textOf(trackerOf(50, [refund], { monthlyTarget: null }))).toBe(
    'Food at home-$15.00',
  );
});

it('says that it counts less, or nothing, when what it tracked was deleted', async () => {
  const less = { ...trackerOf(50, [line(-8000)]), gone: { items: 1, accounts: 0 } };
  const nothing: Tracker = {
    ...{ ...trackerOf(51, []), gone: { items: 1, accounts: 0 } },
    ...{ problem: 'no_items', figures: null },
  };
  serve(less, nothing);
  const [first, second] = await rowsOf();
  expect(first?.textContent).toMatch(/\$80\.00 of \$200\.00.*1 category it had was deleted/);
  expect(second?.textContent).toMatch(/^Food at homeEverything it tracked was deleted/);
  expect(second?.textContent).not.toMatch(anyAmount);
});

it('offers to add one when there are none', async () => {
  serve();
  const card = await loadCard('trackers');
  expect(card.textContent).toMatch(/Follow what you spend on a few things/);
  expect(within(card).getByRole('link', { name: 'Add a tracker' })).toBeTruthy();
});

it('hides every amount, in every currency', async () => {
  serve(trackerOf(50, [line(-8000), line(-1250, { currency: 'USD' })], { monthlyTarget: 7000 }));
  const { textContent } = await loadCard('trackers', { isHidden: true });
  expect(textContent).toMatch(/Food at home.*Also .* in USD/);
  expect(textContent).not.toMatch(anyAmount);
});
