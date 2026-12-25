import { describe, expect, it } from 'vitest';
import type { LedgerLine } from './ledger.ts';
import {
  projectMonth,
  type TrackerSettings,
  trackerCreate,
  trackerFigures,
  trackerItems,
  trackerLines,
  trackerState,
  trackersRange,
  trackerUpdate,
} from './trackers.ts';

describe('the state', () => {
  const state = (spent: number, projected = spent, target: number | null = 10_000) =>
    trackerState({ spent, projected, target });
  it.each([
    [7_999, 'under'],
    [8_000, 'near'],
    [10_000, 'near'],
    [10_001, 'over'],
    [0, 'under'],
    [-500, 'under'],
  ])('of %i spent out of 10,000 is %s', (spent, expected) => {
    expect(state(spent)).toBe(expected);
  });

  it('is near as soon as the month is on its way over the target, not up to it', () => {
    expect(state(1_000, 10_000)).toBe('under');
    expect(state(1_000, 10_001)).toBe('near');
    expect(state(-500, 10_001)).toBe('near');
    expect(state(10_001, 5_000)).toBe('over');
  });

  it('is nothing without a target, and takes another share as near', () => {
    expect(state(500, 500, null)).toBeNull();
    expect(state(500, 500, 0)).toBeNull();
    expect(trackerState({ spent: 50, projected: 50, target: 100, nearPercent: 50 })).toBe('near');
  });
});

describe('the projection', () => {
  const june = { spent: 20_000, day: 10, days: 30 };
  const before = [
    { amount: 42_000, days: 21 },
    { amount: 18_000, days: 20 },
  ];

  it('adds the days left at the average of the same days before', () => {
    // 600.00 in 41 days is 14.634 a day, and 20 of those are 292.68.
    expect(projectMonth({ ...june, before })).toEqual({ amount: 49_268, basis: 'history' });
  });

  it('counts a large bill on the first day once', () => {
    const rent = projectMonth({
      spent: 150_000,
      day: 1,
      days: 30,
      before: [{ amount: 0, days: 29 }],
    });
    expect(rent).toEqual({ amount: 150_000, basis: 'history' });
  });

  it('is what was spent on the last day, with and without earlier months', () => {
    expect(projectMonth({ spent: 12_345, day: 31, days: 31, before: [] }).amount).toBe(12_345);
    const rest = [{ amount: 9_000, days: 1 }];
    expect(projectMonth({ spent: 12_345, day: 28, days: 28, before: rest }).amount).toBe(12_345);
  });

  it('goes on at the pace so far without earlier months, and says so', () => {
    expect(projectMonth({ ...june, before: [] })).toEqual({ amount: 60_000, basis: 'pace' });
    expect(projectMonth({ spent: 0, day: 1, days: 31, before: [] }).amount).toBe(0);
  });

  it('does not expect more money back', () => {
    const refunded = { spent: -3_000, day: 10, days: 30 };
    expect(projectMonth({ ...refunded, before: [] }).amount).toBe(-3_000);
    expect(projectMonth({ ...refunded, before }).amount).toBe(26_268);
    const back = [{ amount: -8_000, days: 20 }];
    expect(projectMonth({ ...june, before: back }).amount).toBe(20_000);
    // One refund still brings the average of several months down.
    expect(
      projectMonth({ ...june, before: [...before, { amount: -6_000, days: 20 }] }).amount,
    ).toBe(20_000 + Math.round((54_000 * 20) / 61));
  });
});

const id = (number: number) => `01890000-0000-7000-8000-${String(number).padStart(12, '0')}`;
const [food, groceries, fun] = [id(1), id(2), id(3)];
const [work, trip] = [id(11), id(12)];
let made = 100;
const line = (date: string, spent: number, rest: Partial<LedgerLine> = {}): LedgerLine => {
  made += 1;
  return {
    ...{ id: id(made), transactionId: id(made), parentId: null, accountId: id(21) },
    ...{ currency: 'CAD', date, amount: -spent, payeeId: null, payeeName: null, categoryId: food },
    ...{ rootCategoryId: food, categoryPath: [food], kind: 'expense', countsAs: 'expense' },
    ...{ tagIds: [], notes: null, originalDescription: null, status: 'cleared', reviewed: true },
    ...{
      flag: null,
      recurringOccurrenceId: null,
      planSection: null,
      inPlan: true,
      inReports: true,
    },
    ...rest,
  };
};
const settings: TrackerSettings = {
  name: 'Food',
  kind: 'category',
  itemIds: [food],
  accountIds: null,
  currency: 'CAD',
  monthlyTarget: 40_000,
  averageMonths: 3,
};
const inGroceries = { categoryId: groceries, categoryPath: [food, groceries] };
const categories = [food, groceries, fun].map((category) => ({
  id: category,
  name: category,
  parentId: category === groceries ? food : null,
  colour: null,
}));
const read = (lines: LedgerLine[], own: Partial<TrackerSettings>, on: string, since: string) => {
  const tracker = { ...settings, ...own };
  const matched = trackerLines(lines, tracker);
  const { figures, spending } = trackerFigures(matched, tracker, 80, { on, since });
  return { figures, spending, items: trackerItems(matched, tracker, { categories, on, since }) };
};

describe('the figures', () => {
  // Three whole months before, and one that the records only have a part of.
  const lines = [
    line('2026-02-20', 99_900),
    line('2026-03-05', 10_000),
    line('2026-03-20', 6_000, inGroceries),
    line('2026-04-10', 5_000),
    line('2026-04-11', 3_000),
    line('2026-05-31', 9_300),
    line('2026-06-02', 12_000, inGroceries),
    line('2026-06-04', -2_000),
    line('2026-06-05', 7_000, { categoryId: fun, categoryPath: [fun] }),
  ];

  it('compare the days so far, and leave out a month that the records begin in', () => {
    const { figures } = read(lines, { averageMonths: 6 }, '2026-06-10', '2026-02-20');
    expect(figures).toMatchObject({ spent: 10_000, count: 2, state: 'under' });
    expect(figures.comparison.spans).toEqual([
      { period: '2026-05', from: '2026-05-01', to: '2026-05-10' },
      { period: '2026-04', from: '2026-04-01', to: '2026-04-10' },
      { period: '2026-03', from: '2026-03-01', to: '2026-03-10' },
    ]);
    expect(figures.averageSoFar).toBe(5_000);
    expect(figures.average).toBe(11_100);
    // 183.00 in the 21 + 20 + 21 days after the 10th, for the 20 that are left.
    const rest = Math.round((18_300 * 20) / 62);
    expect(figures.projection).toEqual({ amount: 10_000 + rest, basis: 'history' });
    expect(figures.months.slice(-5)).toEqual([
      { month: '2026-02', amount: 99_900 },
      { month: '2026-03', amount: 16_000 },
      { month: '2026-04', amount: 8_000 },
      { month: '2026-05', amount: 9_300 },
      { month: '2026-06', amount: 10_000 },
    ]);
    expect(figures.months).toHaveLength(12);
    expect(figures.months[0]).toEqual({ month: '2025-07', amount: null });
  });

  it('go by the pace of the month while no earlier one is covered', () => {
    const { figures } = read(lines, {}, '2026-06-10', '2026-05-02');
    expect(figures).toMatchObject({ average: null, averageSoFar: null });
    expect(figures.comparison.missing).toBe('no-records');
    expect(figures.projection).toEqual({ amount: 30_000, basis: 'pace' });
  });

  it.each([
    ['2026-06-01', 0],
    ['2026-06-30', 10_000],
    ['2028-02-29', 0],
    ['2027-01-01', 0],
  ])('hold on %s', (on, spent) => {
    const { figures } = read(lines, { averageMonths: 12 }, on, '2020-01-01');
    expect(figures.spent).toBe(spent);
    expect(figures.months.at(-1)).toEqual({ month: on.slice(0, 7), amount: spent });
    if (on.endsWith('30') || on.endsWith('29')) expect(figures.projection.amount).toBe(spent);
    expect(
      trackersRange(on, '2020-01-01').from <= (figures.comparison.spans.at(-1)?.from ?? ''),
    ).toBe(true);
  });

  it('count a sub-category once when the one above it is tracked too', () => {
    const { figures, items } = read(
      lines,
      { itemIds: [groceries, food, fun] },
      '2026-06-10',
      '2026-01-01',
    );
    expect(figures.spent).toBe(17_000);
    expect(items.map((item) => [item.id, item.spent, item.within])).toEqual([
      [groceries, 12_000, food],
      [food, 10_000, null],
      [fun, 7_000, null],
    ]);
  });

  it('count a line with two of the tags once, and in the figure of each', () => {
    const tagged = [
      line('2026-06-01', 5_000, { tagIds: [work, trip] }),
      line('2026-06-02', 1_000, { tagIds: [trip] }),
      line('2026-06-02', 800),
    ];
    const own = { kind: 'tag' as const, itemIds: [work, trip] };
    const { figures, items } = read(tagged, own, '2026-06-10', '2026-01-01');
    expect(figures).toMatchObject({ spent: 6_000, count: 2 });
    expect(items.map(({ id, spent, count }) => [id, spent, count])).toEqual([
      [trip, 6_000, 2],
      [work, 5_000, 1],
    ]);
  });

  it('are in one currency, and say what is in the other', () => {
    const mixed = [...lines, line('2026-06-03', 4_000, { currency: 'USD' })];
    const { figures } = read(mixed, {}, '2026-06-10', '2026-01-01');
    expect(figures.spent).toBe(10_000);
    const other = [{ currency: 'USD', amount: 4_000, count: 1 }];
    expect(figures.others).toEqual({ month: other, year: other });
    const dollars = read(
      mixed,
      { currency: 'USD', monthlyTarget: 5_000 },
      '2026-06-10',
      '2026-01-01',
    );
    expect(dollars.figures).toMatchObject({ spent: 4_000, average: 0, state: 'near' });
    expect(dollars.figures.others.month).toEqual([{ currency: 'CAD', amount: 10_000, count: 2 }]);
  });

  it('follow the choice of accounts, and leave out income and excluded lines', () => {
    const other = id(22);
    const more = [
      ...lines,
      line('2026-06-03', 700, { accountId: other }),
      line('2026-06-03', 90, { accountId: other, countsAs: null, inReports: false }),
      line('2026-06-03', -5_000, { accountId: other, kind: 'income', countsAs: 'income' }),
    ];
    const { figures } = read(more, { accountIds: [other] }, '2026-06-10', '2026-01-01');
    expect(figures).toMatchObject({ spent: 700, count: 1, average: 0 });
  });
});

describe('what is sent', () => {
  const least = { name: 'Food', kind: 'category', itemIds: [food] };
  const accepts = (rest: object) => trackerCreate.safeParse({ ...least, ...rest }).success;
  it('needs a target above zero, items, and one of the averages', () => {
    expect(accepts({})).toBe(true);
    expect(accepts({ monthlyTarget: 1, averageMonths: 12, accountIds: [food] })).toBe(true);
    for (const wrong of [
      ...[{ monthlyTarget: 0 }, { monthlyTarget: -5 }, { monthlyTarget: 1.5 }, { itemIds: [] }],
      ...[{ averageMonths: 4 }, { accountIds: [] }, { itemIds: ['food'] }, { kind: 'account' }],
      ...[{ name: ' ' }, { colour: 'red' }],
    ]) {
      expect(accepts(wrong), JSON.stringify(wrong)).toBe(false);
    }
  });

  it('changes the kind only together with the items', () => {
    expect(trackerUpdate.safeParse({ kind: 'tag' }).success).toBe(false);
    expect(trackerUpdate.safeParse({ kind: 'tag', itemIds: [work] }).success).toBe(true);
    expect(trackerUpdate.safeParse({ monthlyTarget: null }).success).toBe(true);
  });
});
