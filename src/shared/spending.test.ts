import { describe, expect, it } from 'vitest';
import type { LedgerLine } from './ledger.ts';
import { buildReport, type ReportRecords } from './reports.ts';
import { buildSpending, type SpendingQuery, spendingQuery, spendingRange } from './spending.ts';

const records: ReportRecords = {
  accounts: [{ id: 'chequing', name: 'Chequing' }],
  categories: [
    { id: 'food', name: 'Food', parentId: null, colour: 'green' },
    { id: 'groceries', name: 'Groceries', parentId: 'food', colour: 'green' },
    { id: 'home', name: 'Home', parentId: null, colour: 'blue' },
    { id: 'trips', name: 'Trips', parentId: null, colour: 'teal' },
  ],
  tags: [
    { id: 'gift', name: 'Gift', colour: null },
    { id: 'work', name: 'Work', colour: null },
  ],
};

let made = 0;
/** Money spent on a day, above zero. */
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

const on = '2026-05-17';
const build = (
  lines: LedgerLine[],
  query: Partial<SpendingQuery> = {},
  options: { on?: string; since?: string | null } = {},
) =>
  buildSpending(lines, { period: '2026-05', by: 'category', compare: 'prior', ...query }, records, {
    on,
    since: '2020-01-01',
    ...options,
  });
const cad = (spending: ReturnType<typeof build>) => {
  const [section] = spending.current.currencies;
  if (section?.currency !== 'CAD') throw new Error('No Canadian dollars');
  return section;
};

const lines = [
  spent('2025-05-10', 700, ['home']),
  spent('2026-03-31', 900, ['home']),
  spent('2026-04-02', 100, ['food', 'groceries']),
  spent('2026-04-17', 50, ['trips']),
  // After the 17th, so no part of a comparison with a month in progress.
  spent('2026-04-18', 1000, ['home']),
  spent('2026-05-01', 120, ['food', 'groceries']),
  spent('2026-05-16', 30, ['food']),
  spent('2026-05-17', -20, ['food'], { reviewed: false }),
  spent('2026-05-17', 5, [], { reviewed: false }),
];

describe('the period', () => {
  it('has the figures of the spending report for the same days', () => {
    const { current, range, isInProgress } = build(lines);
    expect(range).toEqual({ from: '2026-05-01', to: '2026-05-17' });
    expect(isInProgress).toBe(true);
    const config = {
      type: 'spending',
      by: 'category',
      level: 1,
      bucket: 'month',
      refunds: 'net',
    } as const;
    const report = buildReport(lines, config, records, range);
    expect(current).toMatchObject(config);
    expect(current.currencies[0]?.total).toEqual(report.currencies[0]?.total);
    expect(current.currencies[0]?.total.amount).toBe(135);
    // With the groups there were nothing for, beside those of the report.
    const groups = current.currencies[0]?.groups.filter(({ count }) => count > 0);
    expect(groups).toMatchObject(report.currencies[0]?.groups ?? []);
  });

  it('comes with the eleven before it', () => {
    const { history } = build(lines);
    expect(history.periods).toHaveLength(12);
    expect(history.periods.at(0)).toBe('2025-06');
    const totals = history.currencies[0]?.periods.map(({ amount }) => amount);
    expect(totals?.slice(-3)).toEqual([900, 1150, 135]);
    expect(build(lines, { period: '2026-Q2' }).history.periods.at(0)).toBe('2023-Q3');
    expect(build(lines, { period: '2026' }).history.periods.at(0)).toBe('2015');
  });
});

describe('the comparison', () => {
  const compared = (query: Partial<SpendingQuery>, options = {}) => {
    const found = build(lines, query, options);
    return [cad(found).compared, found.comparison.spans.map(({ from, to }) => `${from}..${to}`)];
  };

  it('takes the same days of the other period', () => {
    expect(compared({})).toEqual([150, ['2026-04-01..2026-04-17']]);
    expect(compared({ compare: 'last-year' })).toEqual([700, ['2025-05-01..2025-05-17']]);
    expect(compared({ compare: 'none' })).toEqual([null, []]);
    // A finished month has all of it.
    expect(compared({ period: '2026-04' })).toEqual([900, ['2026-03-01..2026-03-31']]);
  });

  it('counts a period without lines in an average, but none from before the records', () => {
    // 150 in April, nothing by 17 March, nothing in February.
    expect(compared({ compare: 'average-3' })[0]).toBe(50);
    expect(compared({ compare: 'average-3' }, { since: '2026-02-20' })[0]).toBe(75);
    // March is covered only from its second day.
    expect(compared({ compare: 'average-3' }, { since: '2026-03-02' })[0]).toBe(150);
    expect(compared({}, { since: '2026-05-01' })).toEqual([null, []]);
    // A single other period is compared all the same, and known to be covered only partly.
    expect(compared({}, { since: '2026-04-02' })).toEqual([150, ['2026-04-01..2026-04-17']]);
    expect(build(lines, {}, { since: '2026-04-02' }).comparison.partlySince).toBe('2026-04-02');
  });

  it('is that of the current period in place of one that has not begun', () => {
    expect(build(lines, { period: '2026-06' })).toEqual(build(lines, { period: '2026-05' }));
    expect(build(lines, { period: '2027' })).toEqual(build(lines, { period: '2026' }));
  });

  it('is there for each group and its parts, also for one with nothing now', () => {
    const outline = (groups: ReturnType<typeof cad>['groups']): unknown[] =>
      groups.map(({ name, amount, compared, children }) =>
        children.length > 0
          ? [name, amount, compared, outline(children)]
          : [name, amount, compared],
      );
    expect(outline(cad(build(lines)).groups)).toEqual([
      [
        'Food',
        130,
        100,
        [
          ['Groceries', 120, 100],
          ['Food, no sub-category', 10, 0],
        ],
      ],
      ['Uncategorised', 5, 0],
      ['Trips', 0, 50],
    ]);
    expect(cad(build(lines)).groups.at(-1)).toMatchObject({ count: 0, share: 0, periods: [null] });
    expect(cad(build(lines, { compare: 'none' })).groups.map(({ compared }) => compared)).toEqual([
      null,
      null,
    ]);
  });

  it('gives a group with nothing now no share either, when the others have none', () => {
    const refund = spent('2026-05-03', -50, ['home']);
    const { groups } = cad(build([...lines, refund]));
    expect(groups.map(({ name }) => name)).toContain('Trips');
    expect(groups.every(({ share }) => share === null)).toBe(true);
  });

  it('gives nothing a share of a period without spending', () => {
    const { groups } = cad(build([spent('2026-04-02', 100, ['food', 'groceries'])]));
    expect(groups).toMatchObject([{ name: 'Food', amount: 0, share: null }]);
    expect(groups[0]?.children.map(({ share }) => share)).toEqual([null]);
  });

  describe('of a category with lines of its own', () => {
    /** Each part with its amount and what it is compared with. */
    const partsOf = (lines: LedgerLine[], query: Partial<SpendingQuery> = {}) =>
      cad(build(lines, query)).groups.map(({ children, ...group }) => {
        const sum = (key: 'amount' | 'compared') =>
          children.reduce((total, part) => total + (part[key] ?? 0), 0);
        // Whatever is in the group is in its parts.
        if (children.length > 0) {
          expect(sum('amount')).toBe(group.amount);
          expect(Math.abs(sum('compared') - (group.compared ?? 0))).toBeLessThan(children.length);
        }
        return children.map(({ key, amount, compared, count }) => [key, amount, compared, count]);
      });

    it('has a part for them when only the other period has sub-categories', () => {
      const lines = [
        spent('2026-05-02', 80, ['food']),
        spent('2026-04-02', 50, ['food', 'groceries']),
      ];
      expect(partsOf(lines)).toEqual([
        [
          ['own_food', 80, 0, 1],
          ['groceries', 0, 50, 0],
        ],
      ]);
      expect(cad(build(lines)).groups[0]?.children[0]?.name).toBe('Food, no sub-category');
    });

    it('compares with a part for them when only this period has sub-categories', () => {
      const lines = [
        spent('2026-05-02', 50, ['food', 'groceries']),
        spent('2026-04-02', 80, ['food']),
      ];
      expect(partsOf(lines)).toEqual([
        [
          ['groceries', 50, 0, 1],
          ['own_food', 0, 80, 0],
        ],
      ]);
    });

    it('averages over periods with and without sub-categories', () => {
      const lines = [
        spent('2026-05-02', 90, ['food']),
        spent('2026-04-02', 30, ['food']),
        spent('2026-03-02', 60, ['food', 'groceries']),
        spent('2026-03-03', 30, ['food']),
      ];
      expect(partsOf(lines, { compare: 'average-3' })).toEqual([
        [
          ['own_food', 90, 20, 1],
          ['groceries', 0, 20, 0],
        ],
      ]);
      // Also with nothing in it now, where only the periods before differ.
      expect(partsOf(lines.slice(1), { compare: 'average-3' })).toEqual([
        [
          ['own_food', 0, 20, 0],
          ['groceries', 0, 20, 0],
        ],
      ]);
    });

    it('has no parts when no period has sub-categories', () => {
      const lines = [spent('2026-05-02', 80, ['food']), spent('2026-04-02', 50, ['food'])];
      expect(partsOf(lines)).toEqual([[]]);
    });
  });

  it('counts a line once in the total, however many tags it has', () => {
    const tagged = [
      spent('2026-05-02', 40, ['food'], { tagIds: ['gift', 'work'] }),
      spent('2026-04-02', 30, ['food'], { tagIds: ['gift', 'work'] }),
    ];
    const section = cad(build(tagged, { by: 'tag' }));
    expect([section.total.amount, section.compared]).toEqual([40, 30]);
    expect(section.groups.map(({ amount, compared }) => [amount, compared])).toEqual([
      [40, 30],
      [40, 30],
    ]);
  });
});

describe('the running total', () => {
  it('stops today, while what it is compared with goes on to the end', () => {
    const { running } = cad(build(lines));
    expect(running.current).toHaveLength(31);
    expect(running.current.slice(14, 18)).toEqual([120, 150, 135, null]);
    expect(running.compared?.slice(0, 3)).toEqual([0, 100, 100]);
    expect(running.compared?.slice(16, 18)).toEqual([150, 1150]);
    // April has 30 days, and stays where it was on the 31st.
    expect(running.compared?.at(-1)).toBe(1150);
    expect(cad(build(lines, { compare: 'none' })).running.compared).toBeNull();
  });

  it.each([
    ['2026-05', 'prior', on],
    ['2026-05', 'average-6', '2026-05-31'],
    ['2026-02', 'average-12', '2026-05-17'],
    ['2026-02', 'prior', '2026-02-28'],
    ['2026-Q2', 'prior', on],
    ['2026-Q2', 'average-3', on],
    ['2026', 'prior', on],
    ['2026-04', 'last-year', on],
  ] as const)('of %s against %s passes through the two totals', (period, compare, on) => {
    const spending = build(lines, { period, compare }, { on });
    const { running, total, compared } = cad(spending);
    const known = running.current.filter((amount) => amount !== null);
    expect(known.at(-1)).toBe(total.amount);
    const day = spending.isInProgress ? known.length : running.current.length;
    expect(running.compared?.[day - 1]).toBe(compared);
  });

  it('goes on as long as the longest month in it', () => {
    const { running } = cad(build(lines, { period: '2026-02' }));
    expect(running.current).toHaveLength(31);
    expect(running.current.slice(27, 29)).toEqual([0, null]);
  });
});

describe('currencies', () => {
  const abroad = { currency: 'USD' } as const;
  const order = (all: LedgerLine[]) =>
    build(all).current.currencies.map(({ currency }) => currency);

  it('begin with one that has spending in the period, whatever others had before', () => {
    const before = spent('2026-04-02', 100, ['food']);
    const dollars = spent('2026-05-02', 200, ['home'], abroad);
    expect(order([before, dollars])).toEqual(['USD', 'CAD']);
    expect(order([before, dollars, spent('2026-05-03', 1, ['food'])])).toEqual(['CAD', 'USD']);
    expect(order([before, spent('2026-04-03', 200, ['home'], abroad)])).toEqual(['CAD', 'USD']);
    // Only refunds are something too, and so are groups that cancel out.
    expect(order([spent('2026-05-03', -50, ['food']), dollars])).toEqual(['CAD', 'USD']);
    const [out, back] = [spent('2026-05-03', 50, ['food']), spent('2026-05-03', -50, ['home'])];
    expect(order([out, back, dollars])).toEqual(['CAD', 'USD']);
    const undone = spent('2026-05-03', -50, ['food']);
    expect(order([out, undone, dollars])).toEqual(['USD', 'CAD']);
  });

  it('are kept apart, and one that only the comparison has is there too', () => {
    const dollars = spent('2026-04-05', 60, ['trips'], { currency: 'USD' });
    const { currencies } = build([...lines, dollars]).current;
    expect(currencies.map(({ currency, compared }) => [currency, compared])).toEqual([
      ['CAD', 150],
      ['USD', 60],
    ]);
    expect(currencies[1]).toMatchObject({ total: { amount: 0, count: 0 } });
  });

  it.each(['2026-06-10', '2026-06-19', '2026-06-20'])(
    'are there on %s for a bill later in the oldest month of the average',
    (today) => {
      const yearly = [spent('2025-06-20', 120_000, ['home'])];
      const query = { period: '2026-06', compare: 'average-12' } as const;
      const section = cad(build(yearly, query, { on: today }));
      expect(section.total).toMatchObject({ amount: 0, count: 0 });
      expect(section.compared).toBe(today === '2026-06-20' ? 10_000 : 0);
      expect(section.running.compared?.at(-1)).toBe(10_000);
    },
  );

  it('are there for a line in the rest of the same month last year, and not for an older one', () => {
    const query = { compare: 'last-year' } as const;
    const section = cad(build([spent('2025-05-30', 500, ['home'])], query));
    expect(section.compared).toBe(0);
    expect(section.running.compared?.slice(28, 30)).toEqual([0, 500]);
    expect(build([spent('2025-04-30', 500, ['home'])], query).current.currencies).toEqual([]);
  });
});

it('counts the lines that need sorting or a look', () => {
  const section = cad(build(lines));
  expect(section.uncategorised).toEqual({ count: 1 });
  expect(section.unreviewed).toEqual({ count: 2 });
});

it('says which dates to read at once', () => {
  const range = (period: string, compare: SpendingQuery['compare']) =>
    spendingRange({ period, compare, by: 'category' }, on, '2000-01-01');
  expect(range('2026-05', 'none')).toEqual({ from: '2025-06-01', to: on });
  expect(range('2026-05', 'last-year')).toEqual({ from: '2025-05-01', to: on });
  expect(range('2026-04', 'average-12')).toEqual({ from: '2025-04-01', to: '2026-04-30' });
  expect(range('2026', 'average-12')).toEqual({ from: '2014-01-01', to: on });
});

it('refuses a period that is none, or absurd', () => {
  const isFine = (period: string) => spendingQuery.safeParse({ period }).success;
  expect(['2026-05', '2026-Q4', '2026', '1900'].map(isFine)).toEqual([true, true, true, true]);
  expect(['2026-13', '2026-Q5', '0001', '26', ''].map(isFine)).toEqual([
    false,
    false,
    false,
    false,
    false,
  ]);
});

describe('the income beside it', () => {
  const earned = (date: string, amount: number, rest: Partial<LedgerLine> = {}) =>
    spent(date, -amount, ['home'], { kind: 'income', countsAs: 'income', ...rest });
  const withIncome = [
    ...lines,
    earned('2026-04-30', 9000),
    earned('2026-05-01', 5000),
    earned('2026-05-15', 700, { payeeId: 'studio', payeeName: 'Kite Studio' }),
    earned('2026-05-18', 400),
  ];

  it('is the income report of the same days, and changes no figure of the spending', () => {
    const { income, current } = build(withIncome);
    expect(income).toMatchObject({ type: 'income', by: 'category', range: { to: on } });
    expect(income.currencies[0]?.total.amount).toBe(5700);
    expect(current.currencies).toEqual(build(lines).current.currencies);
  });

  it('is there for a currency in which nothing was spent', () => {
    const { current, income } = build([...lines, earned('2026-05-03', 900, { currency: 'USD' })]);
    expect(income.currencies.map(({ currency }) => currency)).toContain('USD');
    expect(current.currencies.at(-1)).toMatchObject({
      currency: 'USD',
      total: { amount: 0, count: 0 },
      groups: [],
      compared: 0,
    });
  });

  it('is by the categories under the top one, which is often the same for all of it', () => {
    const { income } = build([
      earned('2026-05-02', 300, { categoryId: 'groceries', categoryPath: ['food', 'groceries'] }),
      earned('2026-05-02', 50, { categoryId: 'food', categoryPath: ['food'] }),
    ]);
    expect(income.currencies[0]?.groups.map(({ name, amount }) => [name, amount])).toEqual([
      ['Groceries', 300],
      [expect.stringContaining('Food'), 50],
    ]);
  });

  it('is grouped like the spending', () => {
    const { income } = build(withIncome, { by: 'payee' });
    expect(income.currencies[0]?.groups.map(({ key, amount }) => [key, amount])).toEqual([
      ['none', 5000],
      ['studio', 700],
    ]);
  });
});
