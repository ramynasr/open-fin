import { describe, expect, it } from 'vitest';
import { comparePeriod } from './comparison.ts';
import type { LedgerLine } from './ledger.ts';
import type { ReportRecords } from './reports.ts';
import { buildSpending } from './spending.ts';
import { buildSummary, savingsRate, summaryQuery, summaryRange } from './summary.ts';

const records: ReportRecords = {
  accounts: [{ id: 'chequing', name: 'Chequing' }],
  categories: [
    { id: 'food', name: 'Food', parentId: null, colour: 'green' },
    { id: 'groceries', name: 'Groceries', parentId: 'food', colour: 'green' },
    { id: 'home', name: 'Home', parentId: null, colour: 'blue' },
    { id: 'trips', name: 'Trips', parentId: null, colour: 'teal' },
    { id: 'gifts', name: 'Gifts', parentId: null, colour: null },
    { id: 'pay', name: 'Pay', parentId: null, colour: null },
    { id: 'salary', name: 'Salary', parentId: 'pay', colour: null },
  ],
  tags: [],
};

let made = 0;
/** Money that went out on a day. A refund is below zero. */
function spent(date: string, amount: number, path: string[], rest: Partial<LedgerLine> = {}) {
  made += 1;
  const line: LedgerLine = {
    id: `line-${made}`,
    transactionId: `line-${made}`,
    parentId: null,
    accountId: 'chequing',
    currency: 'CAD',
    date,
    amount: -amount,
    payeeId: null,
    payeeName: null,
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
}
const earned = (date: string, amount: number, rest: Partial<LedgerLine> = {}) =>
  spent(date, -amount, ['pay', 'salary'], { kind: 'income', countsAs: 'income', ...rest });
const usd = { currency: 'USD' } as const;

const build = (
  lines: LedgerLine[],
  period = '2026-04',
  { on = '2026-05-17', since = '2020-01-01' as string | null } = {},
) => buildSummary(lines, { period }, records, { on, since });
const cad = (summary: ReturnType<typeof build>) => {
  const [section] = summary.currencies;
  if (section?.currency !== 'CAD') throw new Error('No Canadian dollars');
  return section;
};
const amounts = (groups: { key: string; amount: number; compared: number | null }[] = []) =>
  groups.map(({ key, amount, compared }) => [key, amount, compared]);

const lines = [
  earned('2026-03-15', 4000),
  spent('2026-03-02', 1000, ['home']),
  spent('2026-03-05', 300, ['food', 'groceries']),
  spent('2026-03-09', 500, ['trips']),
  earned('2026-04-15', 5000),
  spent('2026-04-02', 1100, ['home']),
  spent('2026-04-05', 700, ['food', 'groceries']),
  spent('2026-04-06', 200, ['food']),
  spent('2026-04-20', -50, ['food']),
  spent('2026-04-21', 40, []),
];

describe('the period', () => {
  it('is a month or a year', () => {
    const isPeriod = (period: string) => summaryQuery.safeParse({ period }).success;
    expect(['2026-04', '2026'].map(isPeriod)).toEqual([true, true]);
    expect(['2026-Q2', '2026-13', '0001', 'april'].map(isPeriod)).toEqual(Array(4).fill(false));
  });

  it('has income, spending with refunds taken off, and what was left, beside the month before', () => {
    const { net } = cad(build(lines));
    expect(net.total).toMatchObject({ income: 5000, spending: 1990, amount: 3010, refunds: 50 });
    expect(net.other).toMatchObject({ income: 4000, spending: 1800, amount: 2200 });
  });

  it('says what part of the income was left', () => {
    const rate = (income: number, amount: number) => savingsRate({ income, amount });
    expect(rate(5000, 3010)).toBe(6020);
    expect(rate(4000, -1000)).toBe(-2500);
    expect(rate(0, -1000)).toBeNull();
    expect(rate(-10, -1000)).toBeNull();
  });

  it('has the spending and the income by category, as the spending page has them', () => {
    const summary = build(lines);
    const { spending, income } = cad(summary);
    const page = buildSpending(
      lines,
      { period: '2026-04', by: 'category', compare: 'prior' },
      records,
      { on: '2026-05-17', since: '2020-01-01' },
    );
    const [section] = page.current.currencies;
    expect(spending.total).toEqual(section?.total);
    expect(
      spending.groups.map(({ key, amount, share, other }) => [key, amount, share, other?.amount]),
    ).toEqual(
      section?.groups.map(({ key, amount, share, compared }) => [key, amount, share, compared]),
    );
    expect(income).toEqual(page.income.currencies[0]);
    expect(summary.average?.spans).toHaveLength(12);
  });

  it('has the payees with the most spending, five of them', () => {
    const at = (name: string, amount: number, date = '2026-04-03') =>
      spent(date, amount, ['food'], { payeeId: name, payeeName: name.toUpperCase() });
    const { payees } = cad(
      build([
        ...['a', 'b', 'c', 'd', 'e', 'f'].map((name, index) => at(name, 100 + index)),
        at('f', 30, '2026-03-03'),
        // Only the month before has it, and nothing of it is left to be among the largest.
        at('z', 999, '2026-03-03'),
      ]),
    );
    expect(payees.map(({ name, amount, other }) => [name, amount, other?.amount])).toEqual([
      ['F', 105, 30],
      ['E', 104, 0],
      ['D', 103, 0],
      ['C', 102, 0],
      ['B', 101, 0],
    ]);
  });

  it('has no payee that only the month before has, nor one with more back than spent', () => {
    const at = (name: string, amount: number, date: string) =>
      spent(date, amount, ['food'], { payeeId: name, payeeName: name });
    const found = [at('a', 10, '2026-04-03'), at('b', -5, '2026-04-03'), at('z', 9, '2026-03-03')];
    expect(cad(build(found)).payees.map(({ name }) => name)).toEqual(['a']);
  });

  it('has the largest lines of spending', () => {
    expect(cad(build(lines)).largest.map(({ date, amount }) => [date, amount])).toEqual([
      ['2026-04-02', -1100],
      ['2026-04-05', -700],
      ['2026-04-06', -200],
      ['2026-04-21', -40],
    ]);
  });
});

describe('the biggest changes', () => {
  it('are the categories that differ most from the month before, both ways', () => {
    const { prior } = cad(build(lines)).changes;
    expect(amounts(prior?.more)).toEqual([
      ['food', 850, 300],
      ['home', 1100, 1000],
      ['none', 40, 0],
    ]);
    expect(amounts(prior?.less)).toEqual([['trips', 0, 500]]);
  });

  it('are at most three each way, the largest first and equal ones by name', () => {
    const many = ['home', 'trips', 'food', 'gifts'].map((id) => spent('2026-04-02', 100, [id]));
    const { prior } = cad(build(many)).changes;
    expect(prior?.more.map(({ name }) => name)).toEqual(['Food', 'Gifts', 'Home']);
    expect(prior?.less).toEqual([]);
  });

  it('leave out what did not change', () => {
    const same = [spent('2026-03-02', 100, ['home']), spent('2026-04-02', 100, ['home'])];
    expect(cad(build(same)).changes.prior).toEqual({ more: [], less: [] });
  });

  it('compare with the average of the twelve months before', () => {
    const { average } = cad(build([...lines, spent('2025-04-30', 1200, ['trips'])])).changes;
    expect(amounts(average?.more)).toEqual([
      ['home', 1100, 83],
      ['food', 850, 25],
      ['none', 40, 0],
    ]);
    // 500 in March and 1,200 a year ago, over twelve months.
    expect(amounts(average?.less)).toEqual([['trips', 0, 142]]);
  });

  it('take the average of the months that the records cover in full', () => {
    const summary = build(lines, '2026-04', { since: '2026-02-10' });
    expect(summary.average?.spans.map(({ period }) => period)).toEqual(['2026-03']);
    expect(amounts(cad(summary).changes.average?.less)).toEqual([['trips', 0, 500]]);
  });

  it('are not there without records to compare with', () => {
    const summary = build(lines, '2026-04', { since: '2026-04-02' });
    expect(cad(summary).changes).toEqual({ prior: null, average: null });
    expect(summary.net.comparison).toMatchObject({ other: null, missing: 'no-records' });
    expect(summary.average).toMatchObject({ spans: [], missing: 'no-records' });
    expect(cad(summary).net.other).toBeUndefined();
  });

  it('of a month in progress are against the same days', () => {
    const summary = build(
      [
        spent('2026-04-17', 100, ['home']),
        spent('2026-04-18', 900, ['home']),
        spent('2026-05-17', 300, ['home']),
      ],
      '2026-05',
    );
    expect(summary.net.range).toEqual({ from: '2026-05-01', to: '2026-05-17' });
    expect(summary.net.comparison?.other).toEqual({ from: '2026-04-01', to: '2026-04-17' });
    expect(amounts(cad(summary).changes.prior?.more)).toEqual([['home', 300, 100]]);
    expect(amounts(cad(summary).changes.average?.more)).toEqual([['home', 300, 8]]);
  });

  it('say from which day there are records when they cover only a part', () => {
    const summary = build(lines, '2026-04', { since: '2026-03-02' });
    expect(summary.net.comparison).toMatchObject({ partlySince: '2026-03-02' });
    expect(summary.spending.comparison).toMatchObject({ partlySince: '2026-03-02' });
  });
});

describe('a year', () => {
  const years = [
    earned('2025-01-10', 3000),
    spent('2025-02-10', 1000, ['home']),
    spent('2025-06-10', 5000, ['trips']),
    earned('2026-01-10', 4000),
    spent('2026-02-10', 1500, ['home']),
    spent('2026-05-17', 200, ['food']),
  ];

  it('has its months up to the one in progress, and the same days of the year before', () => {
    const summary = build(years, '2026');
    expect(summary.net.periods).toEqual(['2026-01', '2026-02', '2026-03', '2026-04', '2026-05']);
    const { net } = cad(summary);
    expect(net.periods.map(({ income, spending }) => [income, spending])).toEqual([
      [4000, 0],
      [0, 1500],
      [0, 0],
      [0, 0],
      [0, 200],
    ]);
    expect(net.other).toMatchObject({ income: 3000, spending: 1000, amount: 2000 });
  });

  it('is compared with the year before, and with no average', () => {
    const summary = build(years, '2025', { since: '2024-01-01' });
    expect(summary.average).toBeNull();
    expect(cad(summary).changes.average).toBeNull();
    expect(amounts(cad(summary).changes.prior?.more)).toEqual([
      ['trips', 5000, 0],
      ['home', 1000, 0],
    ]);
  });
});

describe('the currencies', () => {
  it('begin with one that has something to show in either period', () => {
    const order = (found: LedgerLine[], options = {}) =>
      build(found, '2026-04', options).currencies.map(({ currency }) => currency);
    const found = [spent('2026-04-03', 0, ['food']), spent('2026-04-04', 50, ['food'], usd)];
    expect(order(found)).toEqual(['USD', 'CAD']);
    expect(order(found, { since: '2026-04-01' })).toEqual(['USD', 'CAD']);
    expect(order([...found, spent('2026-03-04', 9, ['food'])])).toEqual(['CAD', 'USD']);
  });

  it('begin with the default currency of the owner, compared or not', () => {
    const found = [...lines, spent('2026-04-03', 77, ['trips'], usd)];
    for (const since of ['2020-01-01', '2026-04-01']) {
      const own = { ...records, defaultCurrency: 'USD' as const };
      const summary = buildSummary(found, { period: '2026-04' }, own, { on: '2026-05-17', since });
      expect(summary.currencies.map(({ currency }) => currency)).toEqual(['USD', 'CAD']);
    }
  });

  it('are kept apart', () => {
    const summary = build([...lines, spent('2026-04-03', 77, ['trips'], usd)]);
    const [first, second] = summary.currencies;
    expect([first?.currency, second?.currency]).toEqual(['CAD', 'USD']);
    expect(second?.net.total).toMatchObject({ income: 0, spending: 77 });
    expect(second?.income).toMatchObject({ currency: 'USD', groups: [], total: { amount: 0 } });
    expect(second?.largest).toHaveLength(1);
  });

  it('begin with one that has something in the period or the one before', () => {
    const summary = build([
      spent('2025-08-03', 1200, ['home']),
      spent('2026-04-03', 77, ['trips'], usd),
    ]);
    expect(summary.currencies.map(({ currency }) => currency)).toEqual(['USD', 'CAD']);
    // Nothing now nor in March, and still less than on average.
    const [, last] = summary.currencies;
    expect(amounts(last?.changes.average?.less)).toEqual([['home', 0, 100]]);
    // So its figures are zeros on both sides, and not without a comparison.
    expect(last?.net).toMatchObject({ total: { amount: 0 }, other: { amount: 0 } });
  });
});

describe('the dates to read', () => {
  it('go back to the first day that anything is compared with', () => {
    const range = (period: string, on: string, since: string | null = '2020-01-01') =>
      summaryRange({ period }, on, since);
    expect(range('2026-04', '2026-05-17')).toEqual({ from: '2025-04-01', to: '2026-04-30' });
    expect(range('2026-05', '2026-05-17')).toEqual({ from: '2025-05-01', to: '2026-05-17' });
    expect(range('2026', '2026-05-17')).toEqual({ from: '2025-01-01', to: '2026-05-17' });
    expect(range('2026-04', '2026-05-17', null)).toEqual({ from: '2026-04-01', to: '2026-04-30' });
  });

  it.each(['2026-05-17', '2027-01-01', '2027-03-31', '2028-02-29', '2028-12-31'])(
    'are those of the one rule for comparing periods, on %s',
    (on) => {
      for (const period of [on.slice(0, 7), on.slice(0, 4), '2026-02', '2025']) {
        const summary = build([], period, { on, since: '2024-05-05' });
        const { spans, partlySince, missing } = comparePeriod(period, 'prior', on, '2024-05-05');
        const [span] = spans;
        expect(summary.net.comparison, period).toMatchObject({
          other: span ? { from: span.from, to: span.to } : null,
          partlySince,
          missing,
        });
      }
    },
  );
});
