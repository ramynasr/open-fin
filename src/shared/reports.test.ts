import { describe, expect, it } from 'vitest';
import { compareReports } from './compared-report.ts';
import { mostRecords } from './filters.ts';
import type { LedgerLine } from './ledger.ts';
import {
  buildReport,
  type Drill,
  drillQuery,
  periodsShown,
  type Report,
  type ReportConfig,
  type ReportGroup,
  type ReportRecords,
  registerFilter,
  reportLines,
  reportQuery,
  sumLines,
} from './reports.ts';

const records: ReportRecords = {
  accounts: [
    { id: 'chequing', name: 'Chequing' },
    { id: 'card', name: 'Card' },
  ],
  categories: [
    { id: 'food', name: 'Food', parentId: null, colour: 'green' },
    { id: 'groceries', name: 'Groceries', parentId: 'food', colour: 'green' },
    { id: 'bakery', name: 'Bakery', parentId: 'groceries', colour: 'green' },
    { id: 'dining', name: 'Dining', parentId: 'food', colour: 'rose' },
    { id: 'home', name: 'Home', parentId: null, colour: 'blue' },
    { id: 'pay', name: 'Pay', parentId: null, colour: 'olive' },
    { id: 'transfers', name: 'Transfers', parentId: null, colour: 'teal' },
  ],
  tags: [
    { id: 'trip', name: 'Trip', colour: 'teal' },
    { id: 'gift', name: 'Gift', colour: null },
  ],
};
const paths: Record<string, string[]> = {
  food: ['food'],
  groceries: ['food', 'groceries'],
  bakery: ['food', 'groceries', 'bakery'],
  dining: ['food', 'dining'],
  home: ['home'],
  pay: ['pay'],
  transfers: ['transfers'],
};

let made = 0;
/** A line as the ledger gives it. The kind follows from the category, as it does there. */
function line(category: string | null, amount: number, rest: Partial<LedgerLine> = {}): LedgerLine {
  made += 1;
  const id = `line-${String(made).padStart(4, '0')}`;
  const kind =
    category === 'pay'
      ? 'income'
      : category === 'transfers'
        ? 'transfer'
        : category || amount <= 0
          ? 'expense'
          : 'income';
  const categoryPath = category ? (paths[category] ?? []) : [];
  return {
    id,
    transactionId: id,
    parentId: null,
    accountId: 'chequing',
    currency: 'CAD',
    date: '2026-03-10',
    amount,
    payeeId: null,
    payeeName: null,
    categoryId: category,
    rootCategoryId: categoryPath[0] ?? null,
    categoryPath,
    kind,
    countsAs: kind === 'transfer' ? (amount <= 0 ? 'expense' : 'income') : kind,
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
}

const defaults: ReportConfig = {
  type: 'spending',
  by: 'category',
  level: 1,
  bucket: 'month',
  refunds: 'net',
};
const march = { from: '2026-03-01', to: '2026-03-31' };
const build = (
  lines: LedgerLine[],
  config: Partial<ReportConfig> = {},
  range: { from?: string | null; to?: string | null } = march,
) => buildReport(lines, { ...defaults, ...config }, records, range);

const only = (report: Report) => {
  expect(report.currencies).toHaveLength(1);
  return report.currencies[0] as Report['currencies'][number];
};
/** "Food 1200" for each group, with what is under it in brackets. */
const outline = (groups: ReportGroup[]): string =>
  groups
    .map(({ name, amount, children }) =>
      children.length > 0 ? `${name} ${amount} (${outline(children)})` : `${name} ${amount}`,
    )
    .join(', ');

describe('grouping by category', () => {
  const lines = [
    line('groceries', -500),
    line('bakery', -200),
    line('dining', -400),
    line('food', -100),
    line('home', -3000),
    line(null, -50),
  ];

  it('rolls up to the top, and opens down to the lines directly in a category', () => {
    expect(outline(only(build(lines)).groups)).toBe(
      'Home 3000, Food 1200 (Groceries 700 (Groceries, no sub-category 500, Bakery 200), Dining 400, Food, no sub-category 100), Uncategorised 50',
    );
  });

  it('starts at a deeper level when asked to', () => {
    expect(outline(only(build(lines, { level: 2 })).groups)).toBe(
      'Home 3000, Groceries 700 (Groceries, no sub-category 500, Bakery 200), Dining 400, Food, no sub-category 100, Uncategorised 50',
    );
    expect(outline(only(build(lines, { level: 9 })).groups)).toBe(
      'Home 3000, Groceries, no sub-category 500, Dining 400, Bakery 200, Food, no sub-category 100, Uncategorised 50',
    );
  });

  it('leaves out a part that would only repeat its category', () => {
    expect(outline(only(build([line('food', -100)])).groups)).toBe('Food 100');
  });

  it('follows a category that was moved under another one', () => {
    const moved = [line('dining', -400, { categoryPath: ['home', 'dining'] }), line('home', -10)];
    const categories = records.categories.map((category) =>
      category.id === 'dining' ? { ...category, parentId: 'home' } : category,
    );
    const report = buildReport(moved, defaults, { ...records, categories }, march);
    expect(outline(only(report).groups)).toBe('Home 410 (Dining 400, Home, no sub-category 10)');
  });

  it('gives a colour only where the category has one of its own', () => {
    const colours = (level: number) =>
      only(build(lines, { level })).groups.map(({ name, colour }) => `${name}: ${colour}`);
    expect(colours(1)).toEqual(['Home: blue', 'Food: green', 'Uncategorised: null']);
    expect(colours(2)).toContain('Groceries: null');
    expect(colours(2)).toContain('Dining: rose');
  });

  it('puts the parts of a split each under their own category', () => {
    const split = { parentId: 'receipt', transactionId: 'receipt' };
    const report = build([line('groceries', -800, split), line('home', -200, split)]);
    expect(outline(only(report).groups)).toBe('Food 800 (Groceries 800), Home 200');
  });
});

describe('grouping by payee, tag and account', () => {
  it('names lines without a payee', () => {
    const report = build(
      [line('food', -30, { payeeId: 'p1', payeeName: 'Tin Mitten' }), line('food', -20)],
      { by: 'payee' },
    );
    expect(outline(only(report).groups)).toBe('Tin Mitten 30, No payee 20');
  });

  it('counts a line once under each of its tags, and once in the total', () => {
    const { groups, total } = only(
      build(
        [
          line('food', -100, { tagIds: ['trip', 'gift'] }),
          line('food', -40, { tagIds: ['trip'] }),
          line('food', -7),
        ],
        { by: 'tag' },
      ),
    );
    expect(outline(groups)).toBe('Trip 140, Gift 100, Untagged 7');
    expect(total).toMatchObject({ amount: 147, count: 3 });
  });

  it('groups by account', () => {
    const report = build([line('food', -5), line('food', -9, { accountId: 'card' })], {
      by: 'account',
    });
    expect(outline(only(report).groups)).toBe('Card 9, Chequing 5');
  });
});

describe('what counts', () => {
  const lines = [line('food', -1000), line('food', 300), line('home', 50), line('pay', 5000)];

  it('takes refunds off the group they belong to', () => {
    const { groups, total } = only(build(lines));
    expect(outline(groups)).toBe('Food 700, Home -50');
    expect(groups[0]).toMatchObject({ refunds: 300, count: 2 });
    expect(total).toMatchObject({ amount: 650, refunds: 350, count: 3 });
  });

  it('shows refunds apart, and leaves them out of the amounts', () => {
    const { groups, total } = only(build(lines, { refunds: 'separate' }));
    expect(outline(groups)).toBe('Food 1000, Home 0');
    expect(groups[1]).toMatchObject({ refunds: 50, count: 0 });
    expect(total).toMatchObject({ amount: 1000, refunds: 350, count: 1 });
  });

  it('nets what was paid back of an income against that income', () => {
    const report = build([...lines, line('pay', -200)], { type: 'income' });
    expect(outline(only(report).groups)).toBe('Pay 4800');
  });

  it('has income, spending and what is left for net income, whichever way refunds are shown', () => {
    expect(only(build(lines, { type: 'net' })).total).toEqual({
      amount: 4350,
      income: 5000,
      spending: 650,
      refunds: 350,
      count: 4,
    });
    expect(only(build(lines, { type: 'net', refunds: 'separate' })).total).toEqual({
      amount: 4350,
      income: 5000,
      spending: 1000,
      refunds: 350,
      count: 4,
    });
  });

  it('counts an included transfer by its direction, and no excluded line', () => {
    const others = [
      line('transfers', -70),
      line('transfers', 90),
      line('food', -999, { countsAs: null, inReports: false }),
    ];
    expect(outline(only(build(others)).groups)).toBe('Transfers 70');
    expect(outline(only(build(others, { type: 'income' })).groups)).toBe('Transfers 90');
    expect(only(build(others, { type: 'net' })).total).toMatchObject({ amount: 20, count: 2 });
  });
});

it('rounds the share of a group once, to the tenth of a percent that is shown', () => {
  const sharesOf = (...amounts: number[]) =>
    only(build(amounts.map((amount, index) => line(index ? 'home' : 'food', -amount)))).groups.map(
      ({ share }) => share,
    );
  expect(sharesOf(92_447, 7553)).toEqual([9240, 760]);
  expect(sharesOf(7355, 2645)).toEqual([7360, 2650]);
});

describe('currencies', () => {
  const abroad = { currency: 'USD' } as const;
  const range = { from: '2026-02-01', to: '2026-03-31' };
  const order = (report: Report) => report.currencies.map(({ currency }) => currency);

  it('begin with one that has something to show, for each side of its own', () => {
    const lines = [
      line('food', -500),
      // Taken back in the same month, so nothing of it shows.
      line('pay', 900),
      line('pay', -900),
      line('pay', 700, abroad),
    ];
    const net = build(lines, { type: 'net' }, range);
    expect(net.leads).toEqual({ income: 'USD', spending: 'CAD', amount: 'CAD' });
    expect(order(net)).toEqual(['CAD', 'USD']);
    // The page that a figure of the net report leads to begins with the same one.
    const income = build(lines, { type: 'income' }, range);
    expect(order(income)).toEqual(['USD', 'CAD']);
    expect(income.leads.amount).toBe('USD');
    expect(order(build(lines, { type: 'spending' }, range))).toEqual(['CAD']);
  });

  it('count one whose months cancel out, and have no lead when nothing shows', () => {
    const lines = [
      line('food', -500, { date: '2026-02-10' }),
      line('food', 500),
      line('home', -100, abroad),
    ];
    expect(order(build(lines, { type: 'spending' }, range))).toEqual(['CAD', 'USD']);
    const nothing = build([line('food', -500), line('food', 500)], { type: 'net' }, range);
    expect(nothing.leads).toEqual({ income: null, spending: null, amount: null });
    expect(order(nothing)).toEqual(['CAD']);
  });

  it('count refunds that are shown apart', () => {
    const lines = [line('food', 500), line('home', -100, abroad)];
    const config = { type: 'spending', refunds: 'separate' } as const;
    expect(order(build(lines, config, range))).toEqual(['CAD', 'USD']);
  });

  it('begin with one that has something in either period, when two are compared', () => {
    const compared = (now: LedgerLine[], before: LedgerLine[], type: ReportConfig['type']) => {
      const reports = [now, before].map((lines) => build(lines, { type }, range));
      const [report, other] = reports as [Report, Report];
      return compareReports(report, other, {
        ...{ compare: { with: 'prior' }, cutFrom: null, missing: null, partlySince: null },
        ...{ inProgress: null, other: { from: '2025-12-01', to: '2026-01-31' } },
      } as never);
    };
    // Bought and taken back: the default currency has lines in both, and nothing to show.
    const undone = [line('food', -500), line('food', 500)];
    const usd = [line('home', -100, abroad)];
    for (const report of [
      compared([...undone, ...usd], undone, 'spending'),
      compared(undone, [...undone, ...usd], 'spending'),
    ]) {
      expect(order(report)).toEqual(['USD', 'CAD']);
      expect(report.leads).toEqual({ income: null, spending: 'USD', amount: 'USD' });
    }
    const gone = compared(usd, [line('food', -500)], 'spending');
    expect(order(gone), 'the default one, though only the other dates have it').toEqual([
      'CAD',
      'USD',
    ]);
    const net = compared([line('food', -500)], [line('pay', 700, abroad)], 'net');
    expect(net.leads).toEqual({ income: 'USD', spending: 'CAD', amount: 'CAD' });
    expect(compared(undone, undone, 'spending').leads.amount).toBeNull();
  });

  it('are kept apart, the default one first', () => {
    const { currencies } = build([
      line('food', -9000, { currency: 'USD' }),
      line('food', -10),
      line('home', -30),
    ]);
    expect(currencies.map(({ currency, total }) => [currency, total.amount])).toEqual([
      ['CAD', 40],
      ['USD', 9000],
    ]);
    expect(currencies[1]?.groups[0]).toMatchObject({ amount: 9000, share: 10_000 });
  });

  it('are left out when they have nothing of this type', () => {
    const report = build([line('food', -10), line('pay', 500, { currency: 'USD' })]);
    expect(only(report).currency).toBe('CAD');
    expect(build([]).currencies).toEqual([]);
    expect(build([]).leads).toEqual({ income: null, spending: null, amount: null });
  });
});

describe('order and shares', () => {
  it('sorts by amount, then by name whatever the accents and capitals', () => {
    const payee = (payeeName: string, amount: number) =>
      line('food', amount, { payeeId: payeeName, payeeName });
    const lines = [payee('zebra', -5), payee('Étoile', -5), payee('Fern', -5), payee('Oak', -6)];
    const names = (given: LedgerLine[]) =>
      only(build(given, { by: 'payee' })).groups.map(({ name }) => name);
    expect(names(lines)).toEqual(['Oak', 'Étoile', 'Fern', 'zebra']);
    expect(names(lines.toReversed())).toEqual(['Oak', 'Étoile', 'Fern', 'zebra']);
  });

  it('gives shares of the total, to the tenth of a percent', () => {
    const lines = [line('food', -1), line('home', -2)];
    expect(only(build(lines)).groups.map(({ share }) => share)).toEqual([6670, 3330]);
  });

  it('gives no share of a total that is zero or less', () => {
    expect(only(build([line('food', 10)])).groups[0]?.share).toBeNull();
  });

  it('gives no group a share when more came back than was spent in one of them', () => {
    const lines = [line('food', -140), line('home', -20), line('home', 50)];
    expect(only(build(lines)).groups.map(({ amount, share }) => [amount, share])).toEqual([
      [140, null],
      [-30, null],
    ]);
  });

  it('gives the parts of a category no share when one of them is below zero', () => {
    const lines = [line('groceries', -90), line('dining', 10), line('home', -20)];
    const [food, home] = only(build(lines)).groups;
    expect([food?.share, home?.share]).toEqual([8000, 2000]);
    expect(food?.children.map(({ amount, share }) => [amount, share])).toEqual([
      [90, null],
      [-10, null],
    ]);
  });

  it('gives no tag a share when one of them is more than the total', () => {
    // The refund has only one of the two tags, so the other one is left above the total.
    const lines = [
      line('food', -10_000, { tagIds: ['trip', 'gift'] }),
      line('food', 3000, { tagIds: ['gift'] }),
    ];
    const { groups, total } = only(build(lines, { by: 'tag' }));
    expect(total.amount).toBe(7000);
    expect(groups.map(({ name, amount, share }) => [name, amount, share])).toEqual([
      ['Trip', 10_000, null],
      ['Gift', 7000, null],
    ]);
  });

  it('keeps the share of a group that is the whole total, also beside one that overlaps it', () => {
    const [food] = only(build([line('groceries', -333)])).groups;
    expect([food?.share, food?.children[0]?.share]).toEqual([10_000, 10_000]);
    const lines = [
      line('food', -100, { tagIds: ['trip', 'gift'] }),
      line('food', -50, { tagIds: ['trip'] }),
    ];
    expect(only(build(lines, { by: 'tag' })).groups.map(({ share }) => share)).toEqual([
      10_000, 6670,
    ]);
  });

  it('gives no share to anything inside a main category below zero, or beside one', () => {
    const shares = (groups: ReportGroup[]): unknown[] =>
      groups.flatMap(({ amount, share, children }) => [[amount, share], ...shares(children)]);
    const inside = [line('groceries', -10), line('dining', 40), line('home', -90)];
    expect(shares(only(build(inside)).groups)).toEqual([
      [90, null],
      [-30, null],
      [10, null],
      [-40, null],
    ]);
    // None of the parts is more than the total of 35.
    const beside = [line('groceries', -30), line('dining', -10), line('home', 5)];
    expect(shares(only(build(beside)).groups)).toEqual([
      [40, null],
      [30, null],
      [10, null],
      [-5, null],
    ]);
  });
});

describe('periods', () => {
  const lines = [
    line('food', -1, { date: '2026-01-31' }),
    line('food', -2, { date: '2026-02-01' }),
    line('home', -4, { date: '2026-04-30' }),
  ];
  const range = { from: '2026-01-01', to: '2026-04-30' };

  it('puts each line in its own month, first and last days included', () => {
    const report = build(lines, {}, range);
    expect(report.periods).toEqual(['2026-01', '2026-02', '2026-03', '2026-04']);
    const { groups, periods } = only(report);
    expect(periods.map(({ amount }) => amount)).toEqual([1, 2, 0, 4]);
    // A month without lines has no figure in a group, but the total of the month is zero.
    expect(groups.map(({ name, periods }) => [name, ...periods.map((p) => p?.amount)])).toEqual([
      ['Home', undefined, undefined, undefined, 4],
      ['Food', 1, 2, undefined, undefined],
    ]);
  });

  it('groups them by quarter and year', () => {
    const quarters = build(lines, { bucket: 'quarter' }, range);
    expect(quarters.periods).toEqual(['2026-Q1', '2026-Q2']);
    expect(only(quarters).periods.map(({ amount }) => amount)).toEqual([3, 4]);
    expect(build(lines, { bucket: 'year' }, range).periods).toEqual(['2026']);
  });

  it('covers the lines there are when the range has no beginning or end', () => {
    expect(build(lines, {}, { from: null, to: '2026-05-10' }).periods.at(0)).toBe('2026-01');
    expect(build(lines, {}, { from: null, to: '2026-05-10' }).periods.at(-1)).toBe('2026-05');
    expect(build(lines, {}, {}).periods).toHaveLength(4);
    expect(build([], {}, {}).periods).toEqual([]);
  });

  it('does not list thousands of empty months before the first line or after the last', () => {
    const count = (from: string | null, to: string, given = lines) =>
      build(given, {}, { from, to }).periods.length;
    expect(count('0001-01-01', '2026-04-30')).toBe(4);
    expect(count('2026-01-01', '9999-12-31')).toBe(4);
    expect(count('0001-01-01', '9999-12-31')).toBe(4);
    expect(count(null, '9999-11-30')).toBe(4);
    expect(count('0001-01-01', '9999-12-31', [])).toBe(0);
    // Twenty years are still shown whole.
    expect(count('2010-01-01', '2029-12-31')).toBe(240);
    expect(count('2010-01-01', '2030-01-31')).toBe(4);
  });

  it('can have periods that are given, or none', () => {
    const range = { from: '2026-01-01', to: '2026-04-30' };
    const report = buildReport(lines, defaults, records, range, ['2025-12', '2026-01']);
    expect(report.periods).toEqual(['2025-12', '2026-01']);
    expect(only(report).periods).toHaveLength(2);
    const bare = buildReport(lines, defaults, records, range, []);
    expect(bare.currencies[0]?.total).toEqual(only(build(lines, {}, range)).total);
    expect(bare.currencies[0]?.groups[0]?.periods).toEqual([]);
  });

  it('lists every period between the first line and the last, however many there are', () => {
    const old = [line('food', -1, { date: '1990-01-05' }), ...lines];
    const range = { from: null, to: '2026-04-30' };
    expect(build(old, {}, range).periods).toHaveLength(36 * 12 + 4);
    const daily = buildReport(old, { ...defaults, bucket: 'day' }, records, range);
    expect(daily.periods).toHaveLength(13_265);
  });

  it('counts only the lines in the range, so that one read can serve several reports', () => {
    const all = [
      line('food', -1000, { date: '2026-10-31' }),
      line('food', -2000, { date: '2026-11-01' }),
      line('home', -30, { date: '2026-11-30' }),
      line('food', -400, { date: '2026-12-01' }),
    ];
    const november = { from: '2026-11-01', to: '2026-11-30' };
    const { total, periods, groups } = only(build(all, {}, november));
    expect([total.amount, total.count]).toEqual([2030, 2]);
    expect(periods.map(({ amount }) => amount)).toEqual([2030]);
    expect(outline(groups)).toBe('Food 2000, Home 30');
    const found = (range?: { from?: string; to?: string }) =>
      reportLines(all, defaults, records, { currency: 'CAD' }, range).map(({ amount }) => amount);
    expect(found(november)).toEqual([-2000, -30]);
    expect(found({ from: '2026-11-30' })).toEqual([-30, -400]);
    expect(found({ to: '2026-10-31' })).toEqual([-1000]);
    expect(found()).toHaveLength(4);
    expect(only(build(all, {}, { from: '2026-12-01' })).total.amount).toBe(400);
  });
});

describe('days', () => {
  const lines = [
    line('food', -1, { date: '2026-02-27' }),
    line('food', -2, { date: '2026-03-01' }),
    line('home', -4, { date: '2026-03-01' }),
  ];
  const daily = { ...defaults, bucket: 'day' as const };

  it('can be the periods of a report', () => {
    const range = { from: '2026-02-27', to: '2026-03-02' };
    const report = buildReport(lines, daily, records, range);
    expect(report.periods).toEqual(['2026-02-27', '2026-02-28', '2026-03-01', '2026-03-02']);
    expect(report.currencies[0]?.periods.map(({ amount }) => amount)).toEqual([1, 0, 6, 0]);
    const drill: Drill = { currency: 'CAD', period: '2026-03-01', group: { keys: ['home'] } };
    expect(reportLines(lines, daily, records, drill).map(({ amount }) => amount)).toEqual([-4]);
  });

  it('are listed for a leap year, and for a longer range from its first line to its last', () => {
    const count = (from: string, to: string) =>
      buildReport(lines, daily, records, { from, to }).periods.length;
    expect(count('2028-01-01', '2028-12-31')).toBe(366);
    expect(count('0001-01-01', '9999-12-31')).toBe(3);
  });

  it('are not offered by the API, which gives every group a figure for each period', () => {
    expect(reportQuery.safeParse({ bucket: 'day' }).success).toBe(false);
  });
});

describe('what is normally left out', () => {
  const hidden = { countsAs: null, inReports: false } as const;
  const lines = [
    line('food', -1000),
    line('food', -200, hidden),
    line('food', 50, hidden),
    line('transfers', -4000, hidden),
    line('transfers', 4000, hidden),
    line('pay', 9000, hidden),
  ];
  const show = { excluded: 'show' } as const;

  it('stays out, and is not mentioned, unless it is asked for', () => {
    const { total, groups } = only(build(lines));
    expect(total).toEqual({ amount: 1000, income: 0, spending: 1000, refunds: 0, count: 1 });
    expect(outline(groups)).toBe('Food 1000');
  });

  it('counts like any other line when asked for, and says how many there are', () => {
    const { total, groups, periods } = only(build(lines, show));
    expect(outline(groups)).toBe('Transfers 4000, Food 1150');
    expect(groups.map(({ count, leftOut }) => [count, leftOut])).toEqual([
      [1, 1],
      [3, 2],
    ]);
    expect(total).toMatchObject({ amount: 5150, count: 4, leftOut: 3 });
    expect(periods[0]).toMatchObject({ amount: 5150, leftOut: 3 });
    // A transfer counts by its direction.
    expect(outline(only(build(lines, { ...show, type: 'income' })).groups)).toBe(
      'Pay 9000, Transfers 4000',
    );
    const apart = only(build(lines, { ...show, refunds: 'separate' }));
    expect(apart.total).toMatchObject({ amount: 5200, refunds: 50, leftOut: 2, leftOutRefunds: 1 });
    expect(apart.groups.map(({ leftOut, leftOutRefunds }) => [leftOut, leftOutRefunds])).toEqual([
      [1, undefined],
      [1, 1],
    ]);
    // A day with nothing but a refund that is normally left out.
    const refund = only(build([line('food', 533, hidden)], { ...show, refunds: 'separate' }));
    expect(refund.total).toMatchObject({ amount: 0, refunds: 533, leftOut: 0, leftOutRefunds: 1 });
    // Taken off its group it is one of the lines of the amount, as it always is of net income.
    expect(only(build(lines, { ...show, type: 'net', refunds: 'separate' })).total).toMatchObject({
      leftOut: 5,
    });
    expect(only(build(lines.slice(0, 1), show)).total.leftOut).toBe(0);
  });

  it('is among the lines behind a figure as well', () => {
    const drill: Drill = { currency: 'CAD', group: { keys: ['food'] } };
    const found = (config: Partial<ReportConfig>) =>
      reportLines(lines, { ...defaults, ...config }, records, drill).map(({ amount }) => amount);
    expect(found({})).toEqual([-1000]);
    expect(found(show)).toEqual([-1000, -200, 50]);
  });
});

describe('a drill-down over several periods', () => {
  const lines = ['2026-01-31', '2026-02-10', '2026-03-31', '2026-04-01'].map((date, index) =>
    line('food', -(10 ** index), { date }),
  );
  const found = (period: string, bucket: ReportConfig['bucket'] = 'month') =>
    reportLines(lines, { ...defaults, bucket }, records, { currency: 'CAD', period }).length;

  it('has the lines from the first to the last', () => {
    expect(found('2026-01..2026-03')).toBe(3);
    expect(found('2026-02..2026-02')).toBe(1);
    expect(found('2026-Q1..2026-Q2', 'quarter')).toBe(4);
  });

  it('is written like one period, and refused backwards or with two kinds', () => {
    const read = (period: string) => drillQuery.safeParse({ currency: 'CAD', period }).success;
    expect(['2026-01..2026-03', '2025-Q4..2026-Q1', '2025..2026'].map(read)).toEqual([
      true,
      true,
      true,
    ]);
    expect(['2026-03..2026-01', '2026..2026-03', '2026-01..', '..2026-01'].map(read)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });

  it('takes only ids as groups, which the register can read as well', () => {
    const id = '01a2acdf-46f2-72b9-9ec2-9f3670000001';
    const read = (group: string) => drillQuery.safeParse({ currency: 'CAD', group }).success;
    for (const group of [id, 'none', `own_${id}`, `not.${id}.none`]) expect(read(group)).toBe(true);
    for (const group of ['food', 'own_food', 'own_none', `${id}.food`, 'not']) {
      expect(read(group), group).toBe(false);
    }
  });

  it('opens the same dates in the register, within those of the report', () => {
    const link = registerFilter({
      filter: {},
      config: defaults,
      drill: { currency: 'CAD', period: '2026-01..2026-03' },
      categories: [],
      accounts: [],
      range: { from: '2026-01-15', to: '2026-04-30' },
    });
    expect(link?.filter.dates).toEqual({ kind: 'fixed', from: '2026-01-15', to: '2026-03-31' });
  });
});

describe('the lines behind a figure', () => {
  const lines = [
    line('groceries', -500, { tagIds: ['trip', 'gift'], payeeId: 'p1', payeeName: 'Tin Mitten' }),
    line('bakery', -200, { date: '2026-02-28', tagIds: ['gift'] }),
    line('food', -100, { accountId: 'card' }),
    line('dining', 40, { payeeId: 'p2', payeeName: 'Fern' }),
    line('home', -900, { currency: 'USD' }),
    line('pay', 5000, { date: '2026-02-01' }),
    line('transfers', -70),
    line(null, -9, { tagIds: ['trip'] }),
    line('home', -1, { countsAs: null, inReports: false }),
  ];
  const range = { from: '2025-11-01', to: '2026-03-31' };
  /** In five months, three quarters of which one is empty in some groups, and two years. */
  const spread = [
    ...lines,
    line('dining', -30, { date: '2025-12-15', tagIds: ['gift'] }),
    line('pay', 700, { date: '2025-11-30' }),
    line('home', -60, { date: '2026-01-05', payeeId: 'p1', payeeName: 'Tin Mitten' }),
  ];

  const configs = (['spending', 'income', 'net'] as const).flatMap((type) =>
    (['category', 'payee', 'tag', 'account'] as const).flatMap((by) =>
      (['net', 'separate'] as const).flatMap((refunds) =>
        [1, 2].flatMap((level) =>
          (['month', 'quarter', 'year'] as const).map(
            (bucket): ReportConfig => ({ type, by, refunds, level, bucket }),
          ),
        ),
      ),
    ),
  );

  it.each(configs)(
    'add up to it: $type by $by at level $level per $bucket, refunds $refunds',
    (config) => {
      const lines = spread;
      const report = buildReport(lines, config, records, range);
      const check = (figure: ReportGroup['periods'][number], drill: Drill) => {
        const found = reportLines(lines, config, records, drill);
        const { amount, count } = figure ?? { amount: 0, count: 0 };
        expect([sumLines(found, config), found.length], JSON.stringify(drill)).toEqual([
          amount,
          count,
        ]);
        if (config.type === 'income') return;
        const refunds = reportLines(lines, config, records, { ...drill, part: 'refunds' });
        expect(sumLines(refunds, config, 'refunds')).toBe(figure?.refunds ?? 0);
      };
      const checkGroup = (group: ReportGroup, currency: Drill['currency']) => {
        const drill = { currency, group: { keys: [group.key] } };
        check(group, drill);
        group.periods.forEach((cell, index) => {
          check(cell, { ...drill, period: report.periods[index] });
        });
        for (const child of group.children) checkGroup(child, currency);
      };
      for (const { currency, total, periods, groups } of report.currencies) {
        check(total, { currency });
        periods.forEach((figure, index) => {
          check(figure, { currency, period: report.periods[index] });
        });
        for (const group of groups) checkGroup(group, currency);

        // Everything but one group is the rest of the total, except by tag, where a line can be in both.
        const all = reportLines(lines, config, records, { currency });
        for (const { key, amount, count } of groups) {
          const rest = reportLines(lines, config, records, {
            currency,
            group: { keys: [key], except: true },
          });
          if (config.by === 'tag') {
            const others = all.filter(({ tagIds }) =>
              (tagIds.length > 0 ? tagIds : ['none']).some((id) => id !== key),
            );
            expect(rest, key).toEqual(others);
          } else {
            expect([sumLines(rest, config), rest.length], key).toEqual([
              total.amount - amount,
              total.count - count,
            ]);
          }
        }
      }
    },
  );

  it('can be the income or the spending inside net income', () => {
    const config: ReportConfig = { ...defaults, type: 'net' };
    const sum = (part: Drill['part']) =>
      sumLines(reportLines(lines, config, records, { currency: 'CAD', part }), config, part);
    expect([sum('income'), sum('spending'), sum('refunds')]).toEqual([5000, 839, 40]);
  });

  it('can be everything but some groups', () => {
    const amounts = (by: ReportConfig['by'], ...keys: string[]) =>
      reportLines(lines, { ...defaults, by }, records, {
        currency: 'CAD',
        group: { keys, except: true },
      }).map(({ amount }) => amount);
    expect(amounts('category', 'food')).toEqual([-70, -9]);
    // The first line has another tag as well, which counts among the others.
    expect(amounts('tag', 'trip', 'none')).toEqual([-500, -200]);
  });
});

describe('the filter for the same lines in the register', () => {
  function found(link: ReturnType<typeof registerFilter>) {
    if (!link) throw new Error('There is no link');
    return link;
  }
  const filterFor = (
    filter: Parameters<typeof registerFilter>[0]['filter'],
    drill: Partial<Drill>,
    by: ReportConfig['by'] = 'category',
  ) => linkFor(filter, drill, { by }).filter;
  const linkFor = (
    filter: Parameters<typeof registerFilter>[0]['filter'],
    drill: Partial<Drill>,
    config: Partial<ReportConfig> = {},
  ) =>
    found(
      registerFilter({
        filter,
        config: { ...defaults, ...config },
        drill: { currency: 'CAD', ...drill },
        categories: records.categories,
        tags: records.tags,
        accounts: [
          { id: 'chequing', currency: 'CAD' },
          { id: 'card', currency: 'CAD' },
        ],
      }),
    );
  const last = { kind: 'last-full', count: 2, unit: 'month' } as const;

  it('keeps the filter of the report and its date rule, and says what counts', () => {
    expect(filterFor({ dates: last, text: 'tea' }, {})).toEqual({
      dates: last,
      text: 'tea',
      countsAs: 'expense',
    });
    const income = linkFor({ kinds: ['income'] }, {}, { type: 'income' }).filter;
    expect(income).toEqual({ kinds: ['income'], countsAs: 'income' });
    const refunds = linkFor({}, { part: 'refunds' }, { type: 'net' }).filter;
    expect(refunds).toEqual({ countsAs: 'expense', direction: 'in' });
    const spent = linkFor({}, { part: 'spending' }, { type: 'net', refunds: 'separate' }).filter;
    expect(spent).toEqual({ countsAs: 'expense', direction: 'out' });
    expect(linkFor({}, {}, { type: 'net' }).filter).toEqual({ inReports: true });
  });

  it('finds what is left out as well when the report shows it, by the kinds of the lines', () => {
    const { categories, tags } = records;
    const shown = (
      type: ReportConfig['type'],
      more: Partial<Parameters<typeof registerFilter>[0]>,
    ) =>
      registerFilter({
        filter: {},
        config: { ...defaults, type, excluded: 'show' },
        drill: { currency: 'CAD' },
        ...{ categories, tags, accounts: [] },
        ...more,
      });
    const separate: ReportConfig = { ...defaults, excluded: 'show', refunds: 'separate' };
    expect(shown('net', { kinds: ['income', 'transfer'] })).toEqual({ filter: {}, isExact: true });
    expect(shown('spending', { kinds: ['expense'] })).toEqual({
      filter: { kinds: ['expense'] },
      isExact: true,
    });
    // Money that came in with a transfer counts as income, and there is no filter for that.
    expect(shown('spending', { kinds: ['expense', 'transfer'] })).toEqual({
      filter: { kinds: ['expense', 'transfer'] },
      isExact: false,
    });
    expect(shown('spending', { kinds: ['expense', 'transfer'], config: separate })).toEqual({
      filter: { kinds: ['expense', 'transfer'], direction: 'out' },
      isExact: true,
    });
    const refunds: Drill = { currency: 'CAD', part: 'refunds' };
    expect(shown('spending', { kinds: ['expense'], drill: refunds })).toEqual({
      filter: { kinds: ['expense'], direction: 'in' },
      isExact: true,
    });
    // Without the kinds it is every line, and says so.
    for (const kinds of [undefined, []]) {
      expect(shown('income', { kinds })).toEqual({ filter: {}, isExact: false });
    }
    // A filter that leaves out what is not in reports keeps doing so.
    expect(shown('spending', { kinds: ['expense'], filter: { inReports: true } })?.filter).toEqual({
      kinds: ['expense'],
      inReports: true,
    });
  });

  it('adds the group', () => {
    const group = (...keys: string[]) => ({ group: { keys } });
    expect(filterFor({}, group('food'))).toMatchObject({ categoryIds: ['food'] });
    expect(filterFor({}, group('own_food'))).toMatchObject({ ownCategoryIds: ['food'] });
    expect(filterFor({ categoryIds: ['food'] }, group('none'))).toEqual({
      uncategorised: true,
      countsAs: 'expense',
    });
    expect(filterFor({}, group('trip'), 'tag')).toMatchObject({ tagIds: ['trip'] });
    expect(filterFor({}, group('none'), 'tag')).toMatchObject({ untagged: true });
    expect(filterFor({}, group('p1'), 'payee')).toMatchObject({ payeeIds: ['p1'] });
    expect(filterFor({}, group('card'), 'account')).toMatchObject({ accountIds: ['card'] });
    expect(filterFor({}, group('none'), 'payee')).toMatchObject({ noPayee: true });
  });

  it('keeps to the accounts in the currency, when there are others', () => {
    const accounts = [
      { id: 'chequing', currency: 'CAD' as const },
      { id: 'card', currency: 'CAD' as const },
      { id: 'dollars', currency: 'USD' as const },
    ];
    const accountsFor = (
      filter: { accountIds?: string[]; exclude?: ['accounts'] },
      drill: Drill,
      by: ReportConfig['by'] = 'category',
    ) => {
      const config = { ...defaults, by };
      const link = found(registerFilter({ filter, config, drill, categories: [], accounts }));
      expect(link.filter.exclude).toBeUndefined();
      return link.filter.accountIds;
    };
    expect(accountsFor({}, { currency: 'CAD' })).toEqual(['chequing', 'card']);
    expect(accountsFor({}, { currency: 'USD' })).toEqual(['dollars']);
    expect(accountsFor({ accountIds: ['card', 'dollars'] }, { currency: 'CAD' })).toEqual(['card']);
    expect(
      accountsFor({ accountIds: ['card'], exclude: ['accounts'] }, { currency: 'CAD' }),
    ).toEqual(['chequing']);
    const rest = { currency: 'CAD', group: { keys: ['card'], except: true } } as const;
    expect(
      accountsFor({}, { ...rest, group: { ...rest.group, keys: ['card'] } }, 'account'),
    ).toEqual(['chequing']);
  });

  it('narrows a filter by category to the part inside the group', () => {
    const food = { group: { keys: ['food'] } };
    expect(filterFor({ categoryIds: ['bakery', 'home'] }, food)).toMatchObject({
      categoryIds: ['bakery'],
    });
    expect(filterFor({ categoryIds: ['food'] }, { group: { keys: ['groceries'] } })).toMatchObject({
      categoryIds: ['groceries'],
    });
  });

  it('keeps a group whole when the filter has it, or one above it, beside one inside it', () => {
    const idsFor = (categoryIds: string[], ...keys: string[]) => {
      const { categoryIds: ids, ownCategoryIds: own } = filterFor(
        { categoryIds },
        { group: { keys } },
      );
      return ids ?? own;
    };
    expect(idsFor(['food', 'groceries'], 'food')).toEqual(['food']);
    expect(idsFor(['groceries', 'food'], 'own_food')).toEqual(['food']);
    expect(idsFor(['food', 'bakery'], 'groceries')).toEqual(['groceries']);
    expect(idsFor(['food', 'bakery'], 'own_groceries')).toEqual(['groceries']);
    expect(idsFor(['groceries', 'dining', 'home'], 'food')).toEqual(['groceries', 'dining']);
    // Each group by itself.
    expect(idsFor(['bakery', 'home'], 'food', 'home')).toEqual(['home', 'bakery']);
  });

  it('adds the group to a filter that leaves out others of its sort', () => {
    const food = { group: { keys: ['food'] } };
    const left = {
      categoryIds: ['home'],
      tagIds: ['gift'],
      payeeIds: ['p2'],
      accountIds: ['card'],
    };
    const exclude = ['categories', 'tags', 'payees', 'accounts'] as const;
    const filter = { ...left, exclude: [...exclude] };
    const countsAs = 'expense';
    expect(filterFor(filter, food)).toEqual({
      ...left,
      categoryIds: ['food'],
      except: { categoryIds: ['home'] },
      exclude: ['tags', 'payees', 'accounts'],
      countsAs,
    });
    expect(filterFor(filter, { group: { keys: ['none'] } })).toEqual({
      tagIds: ['gift'],
      payeeIds: ['p2'],
      accountIds: ['card'],
      uncategorised: true,
      except: { categoryIds: ['home'] },
      exclude: ['tags', 'payees', 'accounts'],
      countsAs,
    });
    expect(filterFor(filter, { group: { keys: ['trip'] } }, 'tag')).toEqual({
      ...left,
      tagIds: ['trip'],
      except: { tagIds: ['gift'] },
      exclude: ['categories', 'payees', 'accounts'],
      countsAs,
    });
    expect(filterFor(filter, { group: { keys: ['p1'] } }, 'payee')).toEqual({
      ...left,
      payeeIds: ['p1'],
      except: { payeeIds: ['p2'] },
      exclude: ['categories', 'tags', 'accounts'],
      countsAs,
    });
    expect(filterFor(filter, { group: { keys: ['chequing'] } }, 'account')).toEqual({
      ...left,
      accountIds: ['chequing'],
      exclude: ['categories', 'tags', 'payees'],
      countsAs,
    });
  });

  it('adds "everything but some groups" to what the filter leaves out already', () => {
    const rest = { group: { keys: ['food'], except: true } };
    expect(filterFor({ tagIds: ['gift'], exclude: ['tags'] }, rest)).toEqual({
      tagIds: ['gift'],
      categoryIds: ['food'],
      exclude: ['tags', 'categories'],
      countsAs: 'expense',
    });
    const both = { categoryIds: ['home'], exclude: ['categories' as const] };
    expect(filterFor(both, rest)).toMatchObject({ ...both, categoryIds: ['home', 'food'] });
    expect(filterFor({ uncategorised: true, exclude: ['categories'] }, rest)).toEqual({
      categoryIds: ['food'],
      uncategorised: true,
      exclude: ['categories'],
      countsAs: 'expense',
    });
  });

  it('keeps only the groups that the filter allows, when there are several', () => {
    const link = (
      filter: Parameters<typeof linkFor>[0],
      by: ReportConfig['by'],
      ...keys: string[]
    ) => linkFor(filter, { group: { keys } }, { by });
    const countsAs = 'expense';
    const exact = (filter: object) => ({ filter: { ...filter, countsAs }, isExact: true });
    const wider = (filter: object) => ({ filter: { ...filter, countsAs }, isExact: false });

    expect(link({ payeeIds: ['p1'] }, 'payee', 'p1', 'p2')).toEqual(exact({ payeeIds: ['p1'] }));
    expect(link({ categoryIds: ['food'] }, 'category', 'food', 'none')).toEqual(
      exact({ categoryIds: ['food'] }),
    );
    expect(link({ uncategorised: true }, 'category', 'food', 'none')).toEqual(
      exact({ uncategorised: true }),
    );
    expect(
      link({ categoryIds: ['bakery'], uncategorised: true }, 'category', 'food', 'none'),
    ).toEqual(exact({ categoryIds: ['bakery'], uncategorised: true }));
    expect(link({ tagIds: ['trip'] }, 'tag', 'trip', 'none')).toEqual(exact({ tagIds: ['trip'] }));
    expect(link({ tagIds: ['trip'] }, 'tag', 'trip', 'gift')).toEqual(exact({ tagIds: ['trip'] }));
    expect(link({ untagged: true }, 'tag', 'trip', 'none')).toEqual(exact({ untagged: true }));
    // A line with the tags `trip` and `other` is in the figure without having `gift`.
    expect(link({ tagIds: ['trip', 'gift'] }, 'tag', 'gift', 'other')).toEqual(
      wider({ tagIds: ['gift', 'other'] }),
    );
    // The figure has no lines, and an empty list would find everything.
    expect(link({ payeeIds: ['p1'] }, 'payee', 'p2')).toEqual(wider({ payeeIds: ['p2'] }));
    expect(link({ categoryIds: ['home'] }, 'category', 'none')).toEqual(
      wider({ uncategorised: true }),
    );
  });

  it('says when it finds more than the lines of the figure', () => {
    const group = (...keys: string[]) => ({ group: { keys } });
    const rest = (...keys: string[]) => ({ group: { keys, except: true } });
    const exact = [
      linkFor({}, {}),
      linkFor({}, group('food')),
      linkFor({ categoryIds: ['bakery'] }, group('food')),
      linkFor({}, group('none')),
      linkFor({}, group('none'), { by: 'tag' }),
      linkFor({ tagIds: ['trip', 'gift'] }, group('trip'), { by: 'tag' }),
      linkFor({}, group('p1'), { by: 'payee' }),
      linkFor({}, group('card'), { by: 'account' }),
      linkFor({}, rest('food', 'none')),
      linkFor({}, { part: 'income' }, { type: 'net' }),
      linkFor({}, {}, { type: 'net', refunds: 'separate' }),
    ];
    expect(exact.map(({ isExact }) => isExact)).toEqual(exact.map(() => true));
    // These were wider while a filter could not say all of this.
    const nowExact = [
      linkFor({}, group('none'), { by: 'payee' }),
      linkFor({}, group('own_food')),
      linkFor({}, { part: 'refunds' }),
      linkFor({}, group('food'), { refunds: 'separate' }),
      linkFor({}, { part: 'spending' }, { type: 'net', refunds: 'separate' }),
      linkFor({}, rest('trip'), { by: 'tag' }),
      linkFor({}, rest('own_food')),
      linkFor({}, rest('none'), { by: 'payee' }),
      linkFor({ payeeIds: ['p1', 'p2'] }, rest('p1'), { by: 'payee' }),
      linkFor({ uncategorised: true, exclude: ['categories'] }, rest('food')),
      linkFor({ tagIds: ['gift'], exclude: ['tags'] }, group('trip'), { by: 'tag' }),
      linkFor({ categoryIds: ['bakery'], exclude: ['categories'] }, group('food')),
    ];
    expect(nowExact.map(({ isExact }) => isExact)).toEqual(nowExact.map(() => true));
    const wider = [
      // One place in the filter for two conditions on tags.
      linkFor({ tagIds: ['gift'] }, group('trip'), { by: 'tag' }),
      linkFor({ tagIds: ['gift', 'trip'] }, rest('trip'), { by: 'tag' }),
      // No line can be both, so there is no figure to open either.
      linkFor({ inReports: false }, {}, { type: 'net' }),
      linkFor({ countsAs: 'income' }, {}),
      linkFor({ categoryIds: ['home'] }, group('food')),
    ];
    expect(wider.map(({ isExact }) => isExact)).toEqual(wider.map(() => false));
  });

  it('turns everything but some groups into an exclusion', () => {
    const rest = (...keys: string[]) => ({ group: { keys, except: true } });
    expect(filterFor({}, rest('food', 'none'))).toMatchObject({
      categoryIds: ['food'],
      uncategorised: true,
      exclude: ['categories'],
    });
    expect(filterFor({}, rest('p1'), 'payee')).toMatchObject({
      payeeIds: ['p1'],
      exclude: ['payees'],
    });
    expect(filterFor({}, rest('own_food'))).toMatchObject({
      ownCategoryIds: ['food'],
      exclude: ['categories'],
    });
    expect(filterFor({}, rest('trip'), 'tag')).toMatchObject({ tagIds: ['gift'], untagged: true });
    expect(filterFor({}, rest('gift', 'none'), 'tag')).toEqual({
      tagIds: ['trip'],
      countsAs: 'expense',
    });
    expect(filterFor({ payeeIds: ['p1', 'p2'] }, rest('p1'), 'payee')).toMatchObject({
      payeeIds: ['p2'],
      except: { payeeIds: ['p1'] },
    });
  });

  it('narrows the dates to the period, but not beyond the range', () => {
    const between = (from: string, to: string) => ({
      dates: { kind: 'fixed' as const, from, to },
      countsAs: 'expense',
    });
    const fixed = { kind: 'fixed', from: '2026-01-15', to: '2026-03-10' } as const;
    const on = (
      period: string,
      dates: typeof fixed | undefined,
      bucket: ReportConfig['bucket'] = 'month',
    ) =>
      registerFilter({
        filter: { dates },
        config: { ...defaults, bucket },
        drill: { currency: 'CAD', period },
        categories: [],
        accounts: [],
        range: { from: dates?.from ?? null, to: dates?.to ?? null },
      })?.filter;
    expect(on('2026-01', fixed)).toEqual(between('2026-01-15', '2026-01-31'));
    expect(on('2026-03', fixed)).toEqual(between('2026-03-01', '2026-03-10'));
    expect(on('2026-Q1', undefined, 'quarter')).toEqual(between('2026-01-01', '2026-03-31'));
    // The URL can still name a period from before the range was changed. It has no lines to link to.
    expect(on('2025-12', fixed)).toBeUndefined();
    expect(on('2026-04', fixed)).toBeUndefined();
  });

  it('is not there for a figure that the report does not have', () => {
    const { categories, tags } = records;
    const link = (config: Partial<ReportConfig>, drill: Partial<Drill>) =>
      registerFilter({
        filter: {},
        config: { ...defaults, ...config },
        drill: { currency: 'CAD', ...drill },
        ...{ categories, tags, accounts: [] },
      });
    const group = (...keys: string[]) => ({ group: { keys } });
    for (const [config, drill] of [
      [{}, { period: '2026-Q1' }],
      [{}, { period: '2026' }],
      [{ bucket: 'quarter' }, { period: '2026-02' }],
      [{ bucket: 'year' }, { period: '2026-Q1..2026-Q2' }],
      [{ type: 'income' }, { part: 'refunds' }],
      [{ type: 'income' }, { part: 'spending' }],
      [{ type: 'spending' }, { part: 'income' }],
      // There is nothing under Dining, so no part of it is its own.
      [{}, group('own_dining')],
      [{}, { group: { keys: ['own_gone'], except: true } }],
      [{ by: 'payee' }, group('p1', 'own_food')],
    ] satisfies [Partial<ReportConfig>, Partial<Drill>][]) {
      expect(link(config, drill), JSON.stringify([config, drill])).toBeNull();
    }
    expect(link({ bucket: 'year' }, { period: '2025..2026' })).not.toBeNull();
    expect(link({ type: 'income' }, { part: 'income' })).not.toBeNull();
    expect(link({ type: 'net' }, { part: 'refunds' })).not.toBeNull();
    expect(link({}, group('own_food'))).not.toBeNull();
  });

  it('is not there when the register would refuse it for naming too many records', () => {
    const many = (count: number, name: string) =>
      Array.from({ length: count }, (_, index) => `${name}-${index}`);
    const link = (payees: number) =>
      registerFilter({
        filter: { payeeIds: many(payees, 'payee') },
        config: { ...defaults, by: 'tag' },
        drill: { currency: 'CAD', group: { keys: ['tag-0'], except: true } },
        tags: many(101, 'tag').map((id) => ({ id })),
        ...{ categories: [], accounts: [] },
      });
    expect(link(mostRecords - 100)?.isExact).toBe(true);
    expect(link(mostRecords - 99)).toBeNull();
  });
});

describe('reportQuery', () => {
  it('fills in what is left out, and reads the level as a number', () => {
    expect(reportQuery.parse({})).toEqual(defaults);
    expect(reportQuery.parse({ level: '2', by: 'tag' })).toMatchObject({ level: 2, by: 'tag' });
  });

  it.each([{ type: 'profit' }, { level: '0' }, { level: 'x' }, { bucket: 'week' }])(
    'refuses %o',
    (query) => {
      expect(reportQuery.safeParse(query).success).toBe(false);
    },
  );
});

describe('the periods of the records', () => {
  const on = '2026-05-17';
  const few = [line('food', -1, { date: '2026-03-05' }), line('food', -1, { date: '2026-04-05' })];
  const shown = (
    from: string | null,
    to: string | null,
    since: string | null,
    { given = few, bucket = 'month' as const } = {},
  ) => {
    const keys = periodsShown(given, bucket, { from, to }, { on, since });
    return [keys[0], keys.at(-1), keys.length];
  };

  it('are those of the dates', () => {
    expect(shown('2025-01-10', '2026-12-31', '2026-02-01')).toEqual(['2025-01', '2026-12', 24]);
    expect(shown('2006-06-01', '2026-05-17', null)).toEqual(['2006-06', '2026-05', 240]);
  });

  it('begin with the records and go on until today when the dates have no limit', () => {
    expect(shown(null, on, '2025-01-20')).toEqual(['2025-01', '2026-05', 17]);
    expect(shown(null, null, '2025-01-20')).toEqual(['2025-01', '2026-05', 17]);
    expect(shown(null, '2025-12-31', '2025-01-20')).toEqual(['2025-01', '2025-12', 12]);
    expect(shown('2026-02-01', null, '2025-01-20')).toEqual(['2026-02', '2026-05', 4]);
    // What is left out of reports can be older, and a line can be of a day to come.
    const given = [
      line('food', -1, { date: '2024-12-31' }),
      line('food', -1, { date: '2026-07-01' }),
    ];
    expect(shown(null, null, '2025-01-20', { given })).toEqual(['2024-12', '2026-07', 20]);
    expect(shown(null, null, '1990-01-05')).toEqual(['1990-01', '2026-05', 437]);
  });

  it('are none without records, and those with records when the dates have too many', () => {
    expect(shown(null, on, null, { given: [] })).toEqual([undefined, undefined, 0]);
    expect(shown('0001-01-01', '9999-12-31', '2025-01-20')).toEqual(['2025-01', '2026-05', 17]);
    expect(shown('1990-01-01', '2026-04-30', '2025-01-20')).toEqual(['2025-01', '2026-04', 16]);
    expect(shown('1900-01-01', '1950-12-31', '2025-01-20')).toEqual([undefined, undefined, 0]);
  });
});
