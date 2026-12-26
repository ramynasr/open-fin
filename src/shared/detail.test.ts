import { describe, expect, it } from 'vitest';
import { type DateRangeSpec, resolveRange } from './dates.ts';
import {
  buildDetail,
  type DetailQuery,
  type DetailRecords,
  detailQuery,
  historyRange,
} from './detail.ts';
import type { LedgerLine } from './ledger.ts';

const records: DetailRecords = {
  accounts: [{ id: 'chequing', name: 'Chequing' }],
  categories: [
    { id: 'food', name: 'Food', parentId: null, colour: 'green', kind: 'expense' },
    { id: 'groceries', name: 'Groceries', parentId: 'food', colour: 'green', kind: 'expense' },
    { id: 'home', name: 'Home', parentId: null, colour: 'blue', kind: 'expense' },
    { id: 'pay', name: 'Pay', parentId: null, colour: null, kind: 'income' },
    { id: 'moves', name: 'Moves', parentId: null, colour: null, kind: 'transfer' },
  ],
  tags: [
    { id: 'gift', name: 'Gift', colour: null },
    { id: 'work', name: 'Work', colour: null },
  ],
};

let made = 0;
function line(date: string, amount: number, path: string[], rest: Partial<LedgerLine> = {}) {
  made += 1;
  const isIncome = path[0] === 'pay' || (path.length === 0 && amount > 0);
  const kind = isIncome ? 'income' : 'expense';
  const line: LedgerLine = {
    id: `line-${made}`,
    transactionId: `line-${made}`,
    parentId: null,
    accountId: 'chequing',
    currency: 'CAD',
    date,
    amount,
    payeeId: null,
    payeeName: null,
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
}
const by = (name: string) => ({ payeeId: name, payeeName: name });

const on = '2026-05-17';
const lastMonth: DateRangeSpec = { kind: 'last-full', count: 1, unit: 'month' };
const usual: DateRangeSpec = { kind: 'recent', count: 13, unit: 'month' };
function build(
  lines: LedgerLine[],
  query: Partial<DetailQuery> = {},
  { dates = lastMonth, since = '2020-01-01' as string | null } = {},
) {
  return buildDetail(lines, { by: 'category', key: 'food', ...query }, records, {
    range: resolveRange(dates, on),
    on,
    since,
  });
}
const cad = (detail: ReturnType<typeof build>) => {
  const [section] = detail.currencies;
  if (section?.currency !== 'CAD') throw new Error('No Canadian dollars');
  return section;
};
const amounts = (groups: { name: string; amount: number }[]) =>
  groups.map(({ name, amount }) => [name, amount]);

const lines = [
  line('2025-04-30', -7000, ['food']),
  line('2025-05-01', -1200, ['food'], by('Corner')),
  line('2026-04-02', -5000, ['food', 'groceries'], by('Market')),
  line('2026-04-09', -900, ['food', 'groceries'], by('Corner')),
  line('2026-04-10', 400, ['food', 'groceries'], by('Market')),
  line('2026-04-20', -500, ['food'], by('Corner')),
  line('2026-04-21', -5000, ['home'], { ...by('Corner'), tagIds: ['gift', 'work'] }),
  line('2026-04-25', 90000, ['pay'], by('Employer')),
  line('2026-04-26', -100, ['pay'], by('Employer')),
  line('2026-05-03', -2400, ['food', 'groceries'], by('Market')),
];

describe('the months of the chart', () => {
  it.each<[string, DateRangeSpec, string | null, string]>([
    ['the last 12 full months and the one in progress', usual, '2025-05-01', on],
    ['twelve full months up to one that is over', lastMonth, '2025-05-01', '2026-04-30'],
    [
      'whole months for dates that stop inside one',
      { kind: 'fixed', from: '2026-02-10', to: '2026-03-20' },
      '2025-04-01',
      '2026-03-31',
    ],
    [
      'every month of longer dates, from the first day of the first',
      { kind: 'fixed', from: '2024-01-15', to: '2025-12-31' },
      '2024-01-01',
      '2025-12-31',
    ],
    ['all of them without a first day', { kind: 'all' }, null, on],
    [
      'days still to come when the dates have them',
      { kind: 'fixed', from: '2026-05-01', to: '2026-05-31' },
      '2025-05-01',
      '2026-05-31',
    ],
    [
      'twelve that are over for a year that is not',
      { kind: 'fixed', from: '2026-01-01', to: '2026-12-31' },
      '2025-05-01',
      '2026-12-31',
    ],
    [
      'twelve that are over before dates that are all to come',
      { kind: 'fixed', from: '2026-06-01', to: '2026-08-15' },
      '2025-05-01',
      '2026-08-15',
    ],
  ])('has %s', (_, dates, from, to) => {
    expect(historyRange(resolveRange(dates, on), on)).toEqual({ from, to });
  });
});

describe('the months of the answer', () => {
  /** Two lines of one payee, long after the records began with a line that the filter leaves out. */
  const few = [
    line('2026-03-05', -12000, ['food'], by('Corner')),
    line('2026-04-05', -12000, ['food'], by('Corner')),
  ];
  const all: DateRangeSpec = { kind: 'all' };
  const monthsOf = (dates: DateRangeSpec, since: string | null, own = few) => {
    const { months, bars } = build(own, {}, { dates, since });
    expect([bars.from.slice(0, 7), bars.to.slice(0, 7)]).toEqual([months[0], months.at(-1)]);
    return [months[0], months.at(-1), months.length];
  };

  it('begin with the records when the dates have no first day, and count months without lines', () => {
    expect(monthsOf(all, '2020-02-01')).toEqual(['2020-02', '2026-05', 76]);
    const detail = build(few, {}, { dates: all, since: '2020-02-01' });
    expect(detail.span).toEqual({ key: '2020-02..2026-04', count: 75 });
    expect(cad(detail).average).toEqual({ amount: 320, count: 2 });
    expect(cad(detail).total.amount).toBe(24000);
    expect(detail.range).toEqual({ from: null, to: on });
    // The same as with these dates written out.
    const dates: DateRangeSpec = { kind: 'fixed', from: '2020-02-01', to: on };
    const written = build(few, {}, { dates, since: '2020-02-01' });
    expect(written.currencies).toEqual(detail.currencies);
    expect([written.months, written.span]).toEqual([detail.months, detail.span]);
  });

  it('begin twelve full months back when the records are younger, or with an older line', () => {
    expect(monthsOf(all, '2026-02-10')).toEqual(['2025-05', '2026-05', 13]);
    expect(monthsOf(all, null, [])).toEqual(['2025-05', '2026-05', 13]);
    // What is left out of reports can be older than the records.
    const older = [line('2024-07-30', -100, ['food']), ...few];
    expect(monthsOf(all, '2025-01-10', older)).toEqual(['2024-07', '2026-05', 23]);
  });

  it('are those with records for dates of more than twenty years', () => {
    const fixed = (from: string, to: string) => ({ kind: 'fixed' as const, from, to });
    expect(monthsOf(fixed('1990-01-01', '2026-04-30'), '2024-12-01')).toEqual([
      ...['2024-12', '2026-04', 17],
    ]);
    expect(monthsOf(fixed('0001-01-01', '9999-12-31'), '2024-12-01')).toEqual([
      ...['2024-12', '2026-05', 18],
    ]);
    // Only a little too long, and in no case before the dates begin.
    expect(monthsOf(fixed('2005-03-10', '2026-05-17'), '2005-01-01')).toEqual([
      ...['2005-03', '2026-05', 255],
    ]);
    expect(monthsOf(all, '2001-01-01')).toEqual(['2001-01', '2026-05', 305]);
    const later = [...few, line('2027-02-03', -100, ['food'])];
    expect(monthsOf(fixed('2000-01-01', '2099-12-31'), '2025-01-01', later)).toEqual([
      ...['2025-01', '2027-02', 26],
    ]);
  });

  it('have the average of twelve in a year that is not over', () => {
    const dates: DateRangeSpec = { kind: 'fixed', from: '2026-01-01', to: '2026-12-31' };
    const detail = build(few, {}, { dates });
    expect(detail.span).toEqual({ key: '2025-05..2026-04', count: 12 });
    expect(cad(detail).average?.amount).toBe(2000);
    expect(detail.months.at(-1)).toBe('2026-12');
  });

  it('are given once, and not for every payee and sub-category', () => {
    const { parts, inside } = cad(build(lines));
    expect([...parts, ...inside].map(({ periods }) => periods.length)).toEqual([0, 0, 0, 0]);
  });
});

describe('one category', () => {
  it('has its amount and share in the dates, with refunds taken off and its sub-categories in it', () => {
    const detail = build(lines);
    expect(detail).toMatchObject({ key: 'food', config: { type: 'spending' } });
    expect(detail.range).toEqual({ from: '2026-04-01', to: '2026-04-30' });
    // 50 + 9 - 4 + 5, of that and 50 for the home.
    expect(cad(detail)).toMatchObject({
      total: { amount: 6000, refunds: 400, count: 4 },
      share: 5450,
    });
    // The parts are shares of the category, and not of everything.
    expect(cad(detail).parts.map(({ name, amount, share }) => [name, amount, share])).toEqual([
      ['Groceries', 5500, 9170],
      ['Food, no sub-category', 500, 830],
    ]);
  });

  it('has the twelve months up to those dates, and their average', () => {
    const { months, currencies } = build(lines);
    expect(months).toHaveLength(12);
    expect([months[0], months.at(-1)]).toEqual(['2025-05', '2026-04']);
    expect(currencies[0]?.months.map((figure) => figure?.amount ?? null)).toEqual([
      1200,
      ...Array(10).fill(null),
      6000,
    ]);
    expect(build(lines).span).toEqual({ key: '2025-05..2026-04', count: 12 });
    expect(cad(build(lines)).average).toEqual({ amount: 600, count: 5 });
  });

  it('leaves the month in progress out of the average, and months before the records', () => {
    const now = build(lines, {}, { dates: usual });
    expect(now.months).toHaveLength(13);
    expect(cad(now).total.amount).toBe(9600);
    expect(now.span).toEqual({ key: '2025-05..2026-04', count: 12 });
    expect(cad(now).average?.amount).toBe(600);

    const later = build(lines, {}, { dates: usual, since: '2026-02-02' });
    expect(later.span).toEqual({ key: '2026-03..2026-04', count: 2 });
    expect(cad(later).average?.amount).toBe(3000);
    const all = build(lines, {}, { dates: { kind: 'all' }, since: '2025-04-30' });
    expect(all.span?.key).toBe('2025-05..2026-04');
    for (const since of ['2026-04-02', null]) {
      const none = build(lines, {}, { since });
      expect([none.span, cad(none).average]).toEqual([null, null]);
    }
  });

  it('has the payees in it, and the largest lines, which are no refunds', () => {
    const { inside, largest } = cad(build(lines));
    expect(inside.map(({ name, amount, share }) => [name, amount, share])).toEqual([
      ['Market', 4600, 7670],
      ['Corner', 1400, 2330],
    ]);
    expect(largest.map(({ amount }) => amount)).toEqual([-5000, -900, -500]);
  });

  it('has the five largest lines at most, the newest first of equal ones', () => {
    const many = [1, 2, 3, 4, 5, 6, 7].map((day) =>
      line(`2026-04-0${day}`, day === 3 ? -900 : -100, ['food']),
    );
    expect(cad(build(many)).largest.map(({ date }) => date.slice(-1))).toEqual([
      ...['3', '7', '6', '5', '4'],
    ]);
  });

  it('can be a sub-category, or only what is directly in a category', () => {
    const groceries = cad(build(lines, { key: 'groceries' }));
    expect([groceries.total.amount, groceries.share, groceries.parts]).toEqual([5500, 5000, []]);
    const own = cad(build(lines, { key: 'own_food' }));
    expect([own.total.amount, own.months[0]?.amount, own.parts]).toEqual([500, 1200, []]);
    expect(amounts(own.inside)).toEqual([['Corner', 500]]);
  });

  it('knows the lines directly in a category when the dates have no others of it', () => {
    const only = [line('2026-04-20', -500, ['food'])];
    expect(cad(build(only)).parts).toEqual([]);
    expect(cad(build(only, { key: 'own_food' })).total.amount).toBe(500);
    // Without sub-categories at all, these are simply its lines.
    const home = build([line('2026-04-20', -500, ['home'])], { key: 'own_home' });
    expect([home.key, cad(home).total.amount]).toEqual(['home', 500]);
  });

  it('counts income as money that came in, whatever type was asked for', () => {
    const detail = build(lines, { key: 'pay', type: 'spending' });
    expect(detail).toMatchObject({ config: { type: 'income' } });
    expect(cad(detail)).toMatchObject({ total: { amount: 89900, count: 2 }, share: 10_000 });
    expect(amounts(cad(detail).inside)).toEqual([['Employer', 89900]]);
    expect(cad(detail).largest.map(({ amount }) => amount)).toEqual([90000]);
  });

  it('is there with its months when the dates have nothing of it', () => {
    const section = cad(build(lines.slice(0, 2)));
    expect(section).toMatchObject({ total: { amount: 0, count: 0 }, share: null, largest: [] });
    expect(section.months[0]?.amount).toBe(1200);
    expect(build(lines, { key: 'gone' }).currencies).toEqual([]);
  });
});

describe('a payee, a tag, or none', () => {
  it('has the categories of a payee', () => {
    const detail = build(lines, { by: 'payee', key: 'Corner' });
    expect(cad(detail)).toMatchObject({ total: { amount: 6400 }, share: 5820, parts: [] });
    expect(amounts(cad(detail).inside)).toEqual([
      ['Home', 5000],
      ['Food', 1400],
    ]);
  });

  it('has no share when one beside it is below zero', () => {
    const refund = line('2026-04-28', 700, ['food'], by('Harbour'));
    for (const key of ['Corner', 'Harbour']) {
      expect(cad(build([...lines, refund], { by: 'payee', key })).share).toBeNull();
    }
  });

  it('counts a line once for its tag, against every line of the dates', () => {
    const section = cad(build(lines, { by: 'tag', key: 'gift' }));
    expect(section).toMatchObject({ total: { amount: 5000, count: 1 }, share: 4550 });
    expect(amounts(section.inside)).toEqual([['Home', 5000]]);
  });

  it('is either spending or income when the category does not say', () => {
    const loose = [line('2026-04-02', -300, []), line('2026-04-03', 800, [])];
    for (const [type, amount] of [
      ['spending', 300],
      ['income', 800],
    ] as const) {
      const detail = build(loose, { key: 'none', type });
      expect([detail.config.type, cad(detail).total.amount]).toEqual([type, amount]);
    }
    const moves = (type?: 'income') => build([], { key: 'moves', type }).config.type;
    expect([moves(), moves('income')]).toEqual(['spending', 'income']);
    expect(cad(build(loose, { by: 'payee', key: 'none' })).total.amount).toBe(300);
  });

  it('keeps currencies apart, and counts what is left out only when asked', () => {
    const other = [
      ...lines,
      line('2026-04-02', -100, ['food'], { currency: 'USD' }),
      line('2026-04-02', -70, ['food'], { inReports: false, countsAs: null }),
    ];
    const totals = (query: Partial<DetailQuery>) =>
      build(other, query).currencies.map(({ currency, total }) => [currency, total.amount]);
    expect(totals({})).toEqual([
      ['CAD', 6000],
      ['USD', 100],
    ]);
    expect(totals({ excluded: 'show' })[0]).toEqual(['CAD', 6070]);
  });

  it('opens on the currency with figures in the chosen dates', () => {
    const abroad = [
      line('2026-03-02', -500, ['food']),
      line('2026-04-02', -100, ['food'], { currency: 'USD' }),
    ];
    const totals = build(abroad).currencies.map(({ currency, total }) => [currency, total.amount]);
    expect(totals).toEqual([
      ['USD', 100],
      ['CAD', 0],
    ]);
  });
});

it('reads what a detail is of from a query, and refuses anything else', () => {
  const id = '01890000-0000-7000-8000-000000000010';
  for (const key of [id, `own_${id}`, 'none']) {
    expect(detailQuery.parse({ by: 'category', key })).toEqual({ by: 'category', key });
  }
  for (const wrong of [
    { by: 'category' },
    { by: 'category', key: 'food' },
    { by: 'payee', key: `own_${id}` },
    { by: 'account', key: id },
    { by: 'tag', key: id, type: 'net' },
  ]) {
    expect(detailQuery.safeParse(wrong).success).toBe(false);
  }
});
