import { describe, expect, it } from 'vitest';
import { randomFor } from '../db/seed/index.ts';
import { addPeriods, daysInRange, periodRange } from './dates.ts';
import type { LedgerLine } from './ledger.ts';
import type { Currency } from './money.ts';
import {
  buildPlan,
  type CurrencyPlan,
  carriesOnFrom,
  defaultSettings,
  type ItemMonth,
  type PlanItem,
  type PlanOccurrence,
  type PlanSettings,
  type PlanSource,
  planLines,
  planRange,
} from './plan.ts';

/** Food has Groceries and Dining, and Dining has Cafes. */
const paths: Record<string, string[]> = {
  food: ['food'],
  groceries: ['food', 'groceries'],
  dining: ['food', 'dining'],
  cafes: ['food', 'dining', 'cafes'],
  home: ['home'],
  fun: ['fun'],
  pay: ['pay'],
  moved: ['moved'],
};
let count = 0;
const nextId = () => String(++count).padStart(6, '0');

/** Without a category, the sign says which kind it is. */
function line(
  date: string,
  amount: number,
  category: string | null = null,
  rest: Partial<LedgerLine> = {},
): LedgerLine {
  const id = nextId();
  const byCategory = category === 'pay' ? 'income' : category === 'moved' ? 'transfer' : 'expense';
  const kind = category ? byCategory : amount <= 0 ? 'expense' : 'income';
  const categoryPath = category ? (paths[category] ?? []) : [];
  return {
    ...{ id, transactionId: id, parentId: null, accountId: 'chequing', currency: 'CAD' },
    ...{ date, amount, payeeId: null, payeeName: null, categoryId: category, categoryPath },
    ...{ rootCategoryId: categoryPath[0] ?? null, kind, countsAs: null, tagIds: [], notes: null },
    ...{ originalDescription: null, status: 'cleared', reviewed: true, flag: null },
    ...{ recurringOccurrenceId: null, planSection: null, inReports: true },
    // As a transfer category does it.
    inPlan: kind !== 'transfer',
    ...rest,
  };
}
const split = (date: string, ...parts: [number, string | null][]): LedgerLine[] => {
  const id = nextId();
  return parts.map(([amount, category]) =>
    line(date, amount, category, { transactionId: id, parentId: id }),
  );
};
const due = (
  id: string,
  dueDate: string,
  amount: number,
  rest: Partial<PlanOccurrence> = {},
): PlanOccurrence => ({
  ...{ id, seriesId: `series ${id}`, name: id, kind: amount > 0 ? 'income' : 'bill' },
  ...{ currency: 'CAD', status: 'open', dueDate, amount, isEstimate: false, isLeftOut: false },
  ...rest,
});
const item = (categoryId: string, target: number, rest: Partial<PlanItem> = {}): PlanItem => ({
  ...{ id: categoryId, name: null, categoryId, currency: 'CAD', target },
  ...{ startMonth: '2026-01', endMonth: null, rollover: false, openingRollover: 0, months: [] },
  ...rest,
});
const own = (month: string, rest: Partial<ItemMonth>): ItemMonth => ({
  ...{ month, target: null, rolloverIn: null, released: false, skipped: false },
  ...rest,
});
const settings = (rest: Partial<PlanSettings>): PlanSettings => ({
  ...defaultSettings('CAD'),
  ...rest,
});
const source = (rest: Partial<PlanSource> = {}): PlanSource => ({
  ...{ lines: [], occurrences: [], items: [], goals: [], settings: [] },
  ...{ purchases: [], movedToGoals: new Map() },
  customIncome: new Map(),
  accounts: [
    { id: 'chequing', currency: 'CAD' },
    { id: 'dollars', currency: 'USD' },
  ],
  categoryPaths: new Map(Object.entries(paths)),
  since: '2025-01-01',
  ...rest,
});

const on = '2026-06-12';
const all = (rest: Partial<PlanSource>, month = '2026-06', today = on) =>
  buildPlan(source(rest), { month, on: today });
const plan = (rest: Partial<PlanSource>, month?: string, today?: string): CurrencyPlan => {
  const plans = all(rest, month, today);
  expect(plans).toHaveLength(1);
  return plans[0] as CurrencyPlan;
};
/** Income, bills, goals, planned, other and what is available. */
const figures = ({ income, bills, goals, planned, other, available }: CurrencyPlan) => [
  ...[income.total, bills.total, goals.total, planned.total, other.total, available],
];

describe('a whole month', () => {
  it('takes bills, goals, what is planned and the rest off income', () => {
    const june = plan({
      lines: [
        line('2026-06-05', 260_000, 'pay', { recurringOccurrenceId: 'first pay' }),
        line('2026-06-08', 15_000),
        line('2026-06-01', -150_000, 'home', { recurringOccurrenceId: 'rent' }),
        line('2026-06-09', -13_450, 'home', { recurringOccurrenceId: 'power' }),
        line('2026-06-03', -41_000, 'groceries'),
        line('2026-06-04', -23_600, 'dining'),
        line('2026-06-06', -31_240, 'fun'),
      ],
      occurrences: [
        due('first pay', '2026-06-05', 260_000, { status: 'paid' }),
        due('second pay', '2026-06-20', 260_000),
        due('rent', '2026-06-01', -150_000, { status: 'paid' }),
        due('power', '2026-06-10', -12_000, { status: 'paid' }),
        due('internet', '2026-06-22', -7_000),
      ],
      items: [item('groceries', 60_000), item('dining', 20_000)],
      goals: [
        {
          ...{ id: 'trip', name: 'Trip', currency: 'CAD', due: 25_000, contributed: 0 },
          ...{ released: 0, counted: 25_000 },
        },
      ],
    });
    // Planned: 600.00 for groceries, and the 236.00 that dining came to.
    expect(figures(june)).toEqual([520_000, 170_450, 25_000, 83_600, 31_240, 209_710]);
    expect(june.income).toMatchObject({ done: 260_000, expected: 260_000, overdue: 0 });
    expect(june.planned).toMatchObject({ targets: 80_000, overCounted: 3_600, over: 3_600 });
    // 12 to 30 June are 19 days.
    expect([june.days, june.perDay]).toEqual([19, 11_037]);
  });

  it('keeps currencies apart, and leads with one that has something to show', () => {
    const dollars = { currency: 'USD', accountId: 'dollars' } as const;
    const lines = [line('2026-06-02', -500, 'fun', dollars), line('2026-05-02', -900, 'fun')];
    expect(all({ lines }).map(({ currency }) => currency)).toEqual(['USD']);
    expect(all({ lines: [...lines, line('2026-06-03', -100, 'fun')] }).map(figures)).toEqual([
      [0, 0, 0, 0, 100, -100],
      [0, 0, 0, 0, 500, -500],
    ]);
    const nothing = buildPlan(source(), { month: '2026-06', on }, 'USD');
    expect(nothing).toMatchObject([{ currency: 'USD', isEmpty: true, available: 0 }]);
  });

  it('leads with the default currency only among equals', () => {
    const dollars = { currency: 'USD', accountId: 'dollars' } as const;
    const both = [line('2026-06-02', -500, 'fun', dollars), line('2026-06-03', -100, 'fun')];
    const leads = (first: Currency, lines: LedgerLine[]) =>
      buildPlan(source({ lines }), { month: '2026-06', on }, first).map(({ currency }) => currency);
    expect(leads('USD', both)).toEqual(['USD', 'CAD']);
    expect(leads('CAD', both)).toEqual(['CAD', 'USD']);
    // Income that is only listed is nothing to lead with.
    const listed = [line('2026-06-02', 900, null), ...both.slice(0, 1)];
    expect(leads('CAD', listed)).toEqual(['USD', 'CAD']);
    // Nobody can have a plan in a currency that no account has.
    const accounts = [{ id: 'dollars', currency: 'USD' as const }];
    const none = buildPlan(source({ accounts }), { month: '2026-06', on }, 'CAD');
    expect(none.map(({ currency }) => currency)).toEqual(['USD']);
  });
});

describe('income and bills', () => {
  it('counts what was paid by its transaction, in the month of that', () => {
    const early = {
      lines: [line('2026-05-30', -101_000, 'home', { recurringOccurrenceId: 'rent' })],
      occurrences: [due('rent', '2026-06-01', -100_000, { status: 'paid' })],
    };
    expect(plan(early, '2026-05').bills).toMatchObject({ total: 101_000, done: 101_000 });
    expect(plan(early).bills).toMatchObject({ total: 0, rows: [] });
  });

  it('leaves what is overdue in the month it was due in, and says so in this month', () => {
    const occurrences = [due('windows', '2026-05-20', -9_000), due('late', '2026-06-10', -500)];
    const may = plan({ occurrences }, '2026-05');
    expect(may.bills).toMatchObject({ total: 9_000, overdue: 9_000, rows: [{ state: 'overdue' }] });
    const june = plan({ occurrences });
    expect(june.bills).toMatchObject({ total: 500, overdue: 500 });
    expect(june.earlier).toEqual({
      income: { count: 0, amount: 0 },
      bills: { count: 1, amount: 9_000 },
    });
    // Once it is paid, it is a bill of the month it was paid in.
    const paid = {
      lines: [line('2026-06-11', -9_000, 'home', { recurringOccurrenceId: 'windows' })],
      occurrences: [due('windows', '2026-05-20', -9_000, { status: 'paid' })],
    };
    expect([plan(paid, '2026-05'), plan(paid)].map(({ bills }) => bills.total)).toEqual([0, 9_000]);
  });

  it('expects all of a month to come', () => {
    const occurrences = [due('pay', '2026-07-03', 200_000), due('rent', '2026-07-01', -150_000)];
    const july = plan({ occurrences }, '2026-07');
    expect(figures(july)).toEqual([200_000, 150_000, 0, 0, 0, 50_000]);
    expect([july.income.expected, july.bills.expected]).toEqual([200_000, 150_000]);
  });

  it('counts other income only when the owner counts it in', () => {
    const gift = line('2026-06-02', 5_000);
    const before = plan({ lines: [gift] });
    expect(before.income).toMatchObject({ total: 0, rows: [], leftOut: [{ leftOut: 'one-off' }] });
    const after = plan({ lines: [{ ...gift, planSection: 'income' }] });
    expect(after.income).toMatchObject({ total: 5_000, leftOut: [] });
  });

  it('counts a transaction as a bill that the owner marked, and nowhere else', () => {
    const roof = line('2026-06-02', -80_000, 'home', { planSection: 'bill' });
    const june = plan({ lines: [roof], items: [item('home', 10_000)] });
    expect(figures(june)).toEqual([0, 80_000, 0, 10_000, 0, -90_000]);
    expect(june.bills.rows).toMatchObject([{ kind: 'one-time', key: roof.transactionId }]);
  });

  it('counts a split that pays a series as a whole with that series', () => {
    const lines = split('2026-06-05', [300_000, 'pay'], [-80_000, 'home']).map((part) => ({
      ...part,
      recurringOccurrenceId: 'pay',
    }));
    const june = plan({ lines, occurrences: [due('pay', '2026-06-05', 1, { status: 'paid' })] });
    expect(figures(june)).toEqual([220_000, 0, 0, 0, 0, 220_000]);
    expect(june.income.rows).toHaveLength(1);
  });

  it('leaves transfers out unless the owner counts one in', () => {
    const out = line('2026-06-02', -30_000, 'moved');
    const occurrences = [due('car loan', '2026-06-22', -46_500, { kind: 'transfer' })];
    const without = plan({ lines: [out], occurrences });
    expect(without.available).toBe(0);
    expect(without.bills.leftOut).toMatchObject([{ leftOut: 'transfer', amount: 46_500 }]);
    const into = line('2026-06-03', 10_000, 'moved', { inPlan: true });
    const counted = plan({ lines: [{ ...out, inPlan: true }, into] });
    expect(figures(counted)).toEqual([10_000, 30_000, 0, 0, 0, -20_000]);
  });

  it('counts what a transfer put into a goal with the goal, and the rest as a bill', () => {
    const out = line('2026-06-02', -50_000, 'moved', { inPlan: true });
    const goal = { id: 'trip', name: 'Trip', currency: 'CAD', due: 0, released: 0 } as const;
    const goals = [{ ...goal, contributed: 20_000, counted: 20_000 }];
    const june = plan({ lines: [out], goals, movedToGoals: new Map([[out.id, 20_000]]) });
    expect(figures(june)).toEqual([0, 30_000, 20_000, 0, 0, -50_000]);
    expect(june.bills.rows).toMatchObject([{ amount: 30_000, toGoals: 20_000 }]);
  });

  it('leaves out what the series is left out of, paid or not, and does not call it spending', () => {
    const june = plan({
      lines: [line('2026-06-02', -700, 'fun', { recurringOccurrenceId: 'club' })],
      occurrences: [
        due('club', '2026-06-02', -700, { status: 'paid', isLeftOut: true }),
        due('club again', '2026-06-20', -700, { isLeftOut: true }),
      ],
    });
    expect(figures(june)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(june.bills.leftOut.map(({ leftOut }) => leftOut)).toEqual(['excluded', 'excluded']);
  });

  it('takes the amount the owner gives for income, in that month only', () => {
    const occurrences = [due('pay', '2026-06-20', 200_000)];
    const june = plan({ occurrences, customIncome: new Map([['CAD', 150_000]]) });
    expect(june.income).toMatchObject({ total: 150_000, calculated: 200_000, custom: 150_000 });
    expect(june.available).toBe(150_000);
    expect(plan({ occurrences, customIncome: new Map([['CAD', 0]]) }).income.total).toBe(0);
  });
});

describe('what is planned', () => {
  it('covers a category with all under it, and leaves only the rest to other spending', () => {
    const lines = [
      ...[line('2026-06-02', -1_000, 'dining'), line('2026-06-03', -500, 'cafes')],
      ...[line('2026-06-04', -2_000, 'groceries'), line('2026-06-05', -100)],
    ];
    const june = plan({ lines, items: [item('dining', 5_000)] });
    expect(june.planned.rows).toMatchObject([{ spent: 1_500, left: 3_500, counted: 5_000 }]);
    expect(june.other.groups).toMatchObject([
      { key: 'food', amount: 2_000 },
      { key: 'none', amount: 100 },
    ]);
  });

  it('gives a line to the nearest of two items that overlap by now, and to the first of a pair', () => {
    const lines = [line('2026-06-02', -1_000, 'cafes'), line('2026-06-02', -300, 'groceries')];
    const items = [
      ...[item('food', 5_000), item('dining', 2_000)],
      item('dining', 700, { id: 'second' }),
    ];
    const { planned, other } = plan({ lines, items });
    expect(planned.rows.map(({ spent }) => spent)).toEqual([300, 1_000, 0]);
    expect(planned.rows.map(({ overlaps }) => overlaps)).toEqual(['dining', 'food', 'food']);
    expect([planned.total, other.total]).toEqual([7_700, 0]);
  });

  it('takes money back off what was spent, below zero too', () => {
    const lines = [line('2026-06-02', -1_000, 'fun'), line('2026-06-03', 1_400, 'fun')];
    expect(plan({ lines }).other).toMatchObject({ total: -400, count: 2 });
    const [row] = plan({ lines, items: [item('fun', 500)] }).planned.rows;
    expect(row).toMatchObject({ spent: -400, left: 900, counted: 500 });
  });

  it('gives what is left back once the owner releases it, in that month', () => {
    const lines = [line('2026-06-02', -41_000, 'groceries')];
    const items = [item('groceries', 60_000, { months: [own('2026-06', { released: true })] })];
    const june = plan({ lines, items });
    expect(june.planned).toMatchObject({ total: 41_000, targets: 60_000, givenBack: 19_000 });
    expect(plan({ lines, items }, '2026-07').planned.total).toBe(60_000);
  });

  it('can have another target in one month, or be left out of it', () => {
    const months = [own('2026-06', { target: 900 }), own('2026-07', { skipped: true })];
    const items = [item('fun', 500, { months })];
    const lines = [line('2026-07-02', -80, 'fun')];
    expect(plan({ items }).planned.rows).toMatchObject([{ target: 900, usualTarget: 500 }]);
    const july = plan({ lines, items }, '2026-07');
    expect(figures(july)).toEqual([0, 0, 0, 0, 80, -80]);
    expect(july.planned.skipped).toMatchObject([{ id: 'fun' }]);
  });
});

describe('what rolls over', () => {
  /** 150.00 for fun: 130.00 in April, 185.00 in May, 120.00 by now in June. */
  const lines = [
    line('2026-04-10', -13_000, 'fun'),
    line('2026-05-10', -18_500, 'fun'),
    line('2026-06-10', -12_000, 'fun'),
  ];
  const fun = (rest: Partial<PlanItem> = {}) =>
    item('fun', 15_000, { startMonth: '2026-04', rollover: true, ...rest });
  const rows = (items: PlanItem[], months: string[], today = on) =>
    months.map((month) => {
      const { planned } = plan({ lines, items }, month, today);
      const [row] = planned.rows;
      return [row?.rolloverIn, row?.left, planned.total];
    });

  it('goes to the next month above and below zero, while the plan counts the plain target', () => {
    expect(rows([fun()], ['2026-04', '2026-05', '2026-06'])).toEqual([
      [0, 2_000, 15_000],
      [2_000, -1_500, 15_000],
      [-1_500, 1_500, 15_000],
    ]);
    expect(plan({ lines, items: [fun()] }, '2026-05').planned).toMatchObject({
      over: 1_500,
      overCounted: 0,
    });
  });

  it('takes months to come to go as planned', () => {
    expect(rows([fun()], ['2026-07', '2026-08'])).toEqual([
      [1_500, 16_500, 15_000],
      [1_500, 16_500, 15_000],
    ]);
    // Seen in July, when nothing more was spent, June is over and August still to come.
    expect(rows([fun()], ['2026-07', '2026-08'], '2026-07-04')).toEqual([
      [1_500, 16_500, 15_000],
      [16_500, 31_500, 15_000],
    ]);
  });

  it('starts with what the owner gives, or gets another amount in one month', () => {
    expect(rows([fun({ openingRollover: -500 })], ['2026-04', '2026-05'])).toEqual([
      [-500, 1_500, 15_000],
      [1_500, -2_000, 15_000],
    ]);
    const months = [own('2026-05', { rolloverIn: 0 })];
    expect(rows([fun({ months })], ['2026-05', '2026-06'])).toEqual([
      [0, -3_500, 15_000],
      [-3_500, -500, 15_000],
    ]);
  });

  it('passes a month that is left out', () => {
    const months = [own('2026-05', { skipped: true })];
    expect(rows([fun({ months })], ['2026-06'])).toEqual([[2_000, 5_000, 15_000]]);
  });

  it('carries on in the item that a change from a month on makes', () => {
    const before = fun({ endMonth: '2026-05' });
    const after = fun({ id: 'after', startMonth: '2026-06', target: 20_000 });
    expect(carriesOnFrom(after, [before, after])).toBe(before);
    expect(rows([before, after], ['2026-05', '2026-06'])).toEqual([
      [2_000, -1_500, 15_000],
      [-1_500, 6_500, 20_000],
    ]);
    // Without rollover there, or for another category, nothing does.
    for (const change of [{ rollover: false }, { categoryId: 'home' }]) {
      const other = { ...after, ...change };
      expect(carriesOnFrom(other, [before, other])).toBeUndefined();
    }
    // Two that begin together do not both get it.
    const twin = { ...after, id: 'twin' };
    expect(carriesOnFrom(twin, [before, after, twin])).toBeUndefined();
  });

  it('is not released', () => {
    const months = [own('2026-06', { released: true })];
    expect(rows([fun({ months })], ['2026-06'])).toEqual([[-1_500, 1_500, 15_000]]);
  });
});

describe('what was paid from a goal', () => {
  it('comes off the spending parts of a split in their order, and off nothing else', () => {
    const lines = split('2026-06-05', [-5_000, 'food'], [2_000, 'pay']);
    const purchases = [{ transactionId: lines[0]?.transactionId ?? '', amount: 5_000 }];
    const june = plan({ lines, purchases });
    expect(june.other).toMatchObject({ total: 0, groups: [{ amount: 0, fromGoals: 5_000 }] });
    expect(june.income.leftOut).toMatchObject([{ amount: 2_000, fromGoals: 0 }]);
  });

  it('empties one part before the next, and leaves a refund among them alone', () => {
    const lines = split('2026-06-05', [-5_000, 'food'], [1_000, 'fun'], [-3_000, 'home']);
    const purchases = [{ transactionId: lines[0]?.transactionId ?? '', amount: 6_000 }];
    const june = plan({ lines, purchases, items: [item('food', 1_000)] });
    expect(june.planned.rows).toMatchObject([{ spent: 0, fromGoals: 5_000, counted: 1_000 }]);
    expect(june.other.groups).toMatchObject([
      { key: 'home', amount: 2_000 },
      { key: 'fun', amount: -1_000 },
    ]);
    expect(june.other.groups[0]?.register).toMatchObject({ isExact: false });
  });

  it('comes off a bill as well', () => {
    const tires = line('2026-06-05', -80_000, 'home', { planSection: 'bill' });
    const purchases = [{ transactionId: tires.transactionId, amount: 50_000 }];
    expect(plan({ lines: [tires], purchases }).bills).toMatchObject({
      total: 30_000,
      rows: [{ fromGoals: 50_000 }],
    });
  });
});

describe('other spending of a month to come', () => {
  const lines = [
    ...[line('2026-03-05', -10_000, 'fun'), line('2026-04-05', -20_000, 'fun')],
    ...[line('2026-04-06', -7_000, 'dining'), line('2026-05-05', -30_001, 'fun')],
    ...[line('2026-06-05', -99_999, 'fun'), line('2026-05-06', 0, 'fun')],
  ];
  const average = (rest: Partial<PlanSettings> = {}) =>
    settings({ otherSpendingMode: 'average', averageMonths: 3, ...rest });
  const july = (rest: Partial<PlanSource>) => plan({ lines, ...rest }, '2026-07').other;

  it('is nothing, or an amount of the owner', () => {
    expect(all({ lines }, '2026-07')).toMatchObject([{ isEmpty: true, available: 0 }]);
    const custom = settings({ otherSpendingMode: 'custom', otherSpendingAmount: 40_000 });
    expect(july({ settings: [custom] }).total).toBe(40_000);
    expect(plan({ lines, settings: [custom] }).other.total).toBe(99_999);
  });

  it('is the average of finished months, with a percentage on top that is rounded once', () => {
    const { total, estimate } = july({ settings: [average({ bufferPercent: 20 })] });
    // 670.01 over three months is 223.34, and with a fifth more 268.00.
    expect([total, estimate?.average]).toEqual([
      26_800,
      {
        ...{ asked: 3, amount: 22_334, buffer: 4_466 },
        months: [
          { month: '2026-03', amount: 10_000 },
          { month: '2026-04', amount: 27_000 },
          { month: '2026-05', amount: 30_001 },
        ],
      },
    ]);
  });

  it('does not count again what has an item in that month', () => {
    const items = [item('dining', 5_000, { startMonth: '2026-07' })];
    const { estimate } = july({ settings: [average()], items });
    expect(estimate?.average?.months.map(({ amount }) => amount)).toEqual([10_000, 20_000, 30_001]);
  });

  it('only takes months that the records cover from their first day', () => {
    const { estimate } = july({ settings: [average()], since: '2026-04-02' });
    expect(estimate?.average).toMatchObject({ asked: 3, months: [{ month: '2026-05' }] });
    const none = plan(
      { settings: [average()], since: '2026-05-02', items: [item('fun', 1)] },
      '2026-07',
    );
    expect(none.other).toMatchObject({ total: 0, estimate: { amount: null } });
  });

  it('is what is entered already when that is more', () => {
    const custom = settings({ otherSpendingMode: 'custom', otherSpendingAmount: 4_000 });
    const entered = [line('2026-07-05', -5_000, 'fun')];
    expect(plan({ lines: entered, settings: [custom] }, '2026-07').other.total).toBe(5_000);
    expect(plan({ lines: entered }, '2026-07').other.total).toBe(5_000);
  });
});

describe('the amount per day', () => {
  const lines = [line('2026-05-05', 31_000, 'pay', { planSection: 'income' })];
  const perDay = (month: string, today: string) => {
    const moved = lines.map((each) => ({ ...each, date: `${month}-05` }));
    const { days, perDay } = plan({ lines: moved }, month, today);
    return [days, perDay];
  };
  it('counts today, all days of a month to come, and none of a month that is over', () => {
    expect(perDay('2026-05', '2026-05-01')).toEqual([31, 1_000]);
    expect(perDay('2026-05', '2026-05-31')).toEqual([1, 31_000]);
    expect(perDay('2028-02', '2028-01-31')).toEqual([29, 1_069]);
    expect(perDay('2026-05', '2026-06-01')).toEqual([null, null]);
  });
  it('is below zero when more is planned than comes in', () => {
    const june = plan({ items: [item('fun', 19_000)] });
    expect([june.available, june.perDay]).toEqual([-19_000, -1_000]);
  });
});

describe('a month that is over', () => {
  it('stays as it is when the day moves on or a later month changes', () => {
    const rest: Partial<PlanSource> = {
      lines: [line('2026-04-10', -900, 'fun'), line('2026-05-10', -700, 'fun')],
      occurrences: [due('windows', '2026-05-20', -9_000), due('pay', '2026-05-28', 5_000)],
      items: [item('fun', 500, { startMonth: '2026-04', rollover: true })],
    };
    const may = plan(rest, '2026-05');
    expect(may).toEqual(plan(rest, '2026-05', '2027-01-31'));
    const months = [
      own('2026-06', { target: 1, rolloverIn: 7 }),
      own('2026-07', { skipped: true }),
    ];
    const later = {
      ...rest,
      items: [{ ...(rest.items?.[0] as PlanItem), months }],
      settings: [settings({ otherSpendingMode: 'custom', otherSpendingAmount: 1 })],
    };
    expect(plan(later, '2026-05')).toEqual(may);
  });
});

describe('the lines behind a figure', () => {
  const lines = [
    ...[line('2026-06-02', -1_000, 'dining'), line('2026-06-04', -2_000, 'groceries')],
    line('2026-06-05', -300, 'home', { planSection: 'bill' }),
  ];
  const items = [item('dining', 500)];
  const ofFood = (rest: LedgerLine[] = []) =>
    plan({ lines: [...lines, ...rest], items }).other.groups[0]?.register;

  it('has a link that shows exactly them, or says that it does not', () => {
    const { planned, other } = plan({ lines, items });
    const dates = { kind: 'fixed', from: '2026-06-01', to: '2026-06-30' };
    expect(planned.rows[0]?.register).toEqual({
      filter: { dates, categoryIds: ['dining'] },
      isExact: true,
    });
    expect(other.groups[0]?.register).toEqual({
      filter: { dates, categoryIds: ['food'], except: { categoryIds: ['dining'] } },
      isExact: true,
    });
    // One that is left out of the plan is in the register all the same.
    expect(ofFood([line('2026-06-09', -5, 'food', { inPlan: false })])?.isExact).toBe(false);
    const abroad = line('2026-06-09', -5, 'food', { currency: 'USD', accountId: 'dollars' });
    const [canadian] = all({ lines: [...lines, abroad], items });
    expect(canadian?.other.groups[0]?.register).toMatchObject({
      filter: { accountIds: ['chequing'] },
      isExact: true,
    });
  });
});

/*
 * Many made-up plans against another way of working them out: line by line and with running totals,
 * where the engine groups and looks up.
 */
describe('made-up plans', () => {
  const random = randomFor('plan');
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)] as T;
  const upTo = (most: number) => Math.floor(random() * (most + 1));
  const chance = (part: number) => random() < part;
  const months = ['2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08'];
  const dayIn = (month: string) => `${month}-${String(1 + upTo(27)).padStart(2, '0')}`;
  const spendable = ['food', 'groceries', 'dining', 'cafes', 'home', 'fun'];
  const money = () => ({ currency: chance(0.8) ? 'CAD' : 'USD' }) as const;

  function made(): PlanSource {
    const occurrences = Array.from({ length: upTo(6) }, (): PlanOccurrence => {
      const kind = pick(['income', 'bill', 'subscription', 'transfer'] as const);
      const amount = (kind === 'income' ? 1 : -1) * (1 + upTo(9_000));
      return due(nextId(), dayIn(pick(months)), amount, {
        ...{ kind, ...money(), isLeftOut: chance(0.2), status: chance(0.5) ? 'open' : 'paid' },
      });
    });
    const lines = Array.from({ length: upTo(25) }, () => {
      const date = dayIn(pick(months));
      const size = chance(0.1) ? 0 : upTo(9_000) * (chance(0.25) ? 1 : -1);
      const category = pick([...spendable, 'pay', 'moved', null]);
      const { currency } = money();
      const paid = occurrences.filter(
        (each) => each.status === 'paid' && each.currency === currency,
      );
      const shared = {
        ...{ currency, accountId: currency === 'CAD' ? 'chequing' : 'dollars' },
        recurringOccurrenceId: chance(0.2) ? (paid[0]?.id ?? null) : null,
        planSection: chance(0.15) ? pick(['income', 'bill'] as const) : null,
        ...(chance(0.15) && { inPlan: category === 'moved' }),
      };
      if (chance(0.8)) return [line(date, size, category, shared)];
      const parts = split(date, [size, category], [-upTo(5_000), 'fun'], [upTo(2_000), 'home']);
      return parts.map((part) => ({ ...part, ...shared, inPlan: part.inPlan }));
    }).flat();
    const purchases = [...Map.groupBy(lines, ({ transactionId }) => transactionId)].flatMap(
      ([transactionId, parts]) => {
        const spent = parts
          .filter(
            ({ inPlan, kind, amount }) =>
              inPlan && (kind === 'expense' || (kind === 'transfer' && amount <= 0)),
          )
          .reduce((sum, { amount }) => sum - amount, 0);
        return spent > 0 && chance(0.2) ? [{ transactionId, amount: 1 + upTo(spent - 1) }] : [];
      },
    );
    const items = Array.from({ length: upTo(4) }, (_, index): PlanItem => {
      const startMonth = pick(months.slice(0, 5));
      const endMonth = chance(0.4) ? pick(months.filter((month) => month >= startMonth)) : null;
      const own = months
        .filter(() => chance(0.2))
        .map((month) => ({
          ...{ month, target: chance(0.5) ? upTo(5_000) : null, released: chance(0.4) },
          ...{ rolloverIn: chance(0.3) ? upTo(3_000) - 1_500 : null, skipped: chance(0.3) },
        }));
      return item(pick(spendable), upTo(9_000), {
        ...{ id: `item ${index}`, ...money(), startMonth, endMonth, months: own },
        ...{ rollover: chance(0.5), openingRollover: chance(0.3) ? upTo(2_000) - 1_000 : 0 },
      });
    });
    const goals = Array.from({ length: upTo(2) }, () => {
      const [asked, contributed, released] = [upTo(5_000), upTo(5_000), upTo(3_000)];
      const counted = Math.max(0, Math.max(asked, contributed) - released);
      return { id: nextId(), name: 'Goal', ...money(), due: asked, contributed, released, counted };
    });
    return source({
      ...{ lines, occurrences, items, goals, purchases },
      settings: [
        settings({
          otherSpendingMode: pick(['none', 'custom', 'average']),
          otherSpendingAmount: upTo(9_000),
          averageMonths: 1 + upTo(3),
          bufferPercent: chance(0.5) ? 1 + upTo(30) : null,
        }),
      ],
      customIncome: chance(0.2) ? new Map([['CAD', upTo(90_000)]]) : new Map(),
      since: pick(['2025-01-01', '2026-03-01', '2026-04-02', null]),
    });
  }

  /** Income, bills, goals, planned, other, available and per day. */
  function byHand(from: PlanSource, month: string, currency: 'CAD' | 'USD'): (number | null)[] {
    const current = on.slice(0, 7);
    const change = (each: PlanItem, key: string) => each.months.find((own) => own.month === key);
    const runs = (each: PlanItem, key: string) =>
      each.startMonth <= key && (each.endMonth ?? '9999-99') >= key;

    /** What each line spends beyond what a goal paid, or null when it is no spending of its own. */
    const worth = new Map<string, number>();
    const pots = new Map(from.purchases.map((each) => [each.transactionId, each.amount]));
    for (const each of [...from.lines].sort((a, b) => Number(a.id) - Number(b.id))) {
      let value = each.amount;
      const isSpent =
        each.inPlan && (each.kind === 'expense' || (each.kind === 'transfer' && value <= 0));
      while (isSpent && value < 0 && (pots.get(each.transactionId) ?? 0) > 0) {
        const step = Math.min(-value, pots.get(each.transactionId) ?? 0);
        value += step;
        pots.set(each.transactionId, (pots.get(each.transactionId) ?? 0) - step);
      }
      worth.set(each.id, value);
    }
    const bucketOf = (each: LedgerLine): 'in' | 'bill' | 'spent' | 'nowhere' => {
      if (!each.inPlan || each.currency !== currency) return 'nowhere';
      const paid = from.occurrences.find(({ id }) => id === each.recurringOccurrenceId);
      if (paid) return paid.isLeftOut ? 'nowhere' : paid.kind === 'income' ? 'in' : 'bill';
      if (each.planSection) return each.planSection === 'income' ? 'in' : 'bill';
      if (each.kind === 'transfer') return each.amount > 0 ? 'in' : 'bill';
      return each.kind === 'income' ? 'nowhere' : 'spent';
    };
    const itemOf = (each: LedgerLine, key: string) => {
      for (const id of [...each.categoryPath].reverse()) {
        const found = from.items.find(
          (own) =>
            own.categoryId === id &&
            own.currency === currency &&
            runs(own, key) &&
            !change(own, key)?.skipped,
        );
        if (found) return found.id;
      }
      return null;
    };
    const spentOn = (id: string | null, key: string, itemsOf = key) => {
      let sum = 0;
      for (const each of from.lines) {
        if (!each.date.startsWith(key) || bucketOf(each) !== 'spent') continue;
        if (itemOf(each, itemsOf) === id) sum -= worth.get(each.id) ?? 0;
      }
      return sum;
    };
    const carriedInto = (each: PlanItem, key: string): number => {
      const given = change(each, key)?.rolloverIn;
      if (typeof given === 'number') return given;
      const before = addPeriods(key, -1);
      let earlier: PlanItem | undefined = each;
      if (key === each.startMonth) {
        const same = from.items.filter(
          (other) =>
            other.rollover && other.categoryId === each.categoryId && other.currency === currency,
        );
        const isFirst = same.filter((other) => other.startMonth === key)[0] === each;
        earlier = isFirst ? same.filter((other) => other.endMonth === before)[0] : undefined;
        if (!earlier) return each.openingRollover;
      }
      const into = carriedInto(earlier, before);
      if (change(earlier, before)?.skipped) return into;
      const target = change(earlier, before)?.target ?? earlier.target;
      const spent = spentOn(earlier.id, before);
      return into + target - (before > current && spent < target ? target : spent);
    };

    let [income, bills, saved, planned] = [0, 0, 0, 0];
    for (const each of from.lines) {
      if (!each.date.startsWith(month)) continue;
      if (bucketOf(each) === 'in') income += worth.get(each.id) ?? 0;
      if (bucketOf(each) === 'bill') bills -= worth.get(each.id) ?? 0;
    }
    for (const each of from.occurrences) {
      if (each.status !== 'open' || each.isLeftOut || each.kind === 'transfer') continue;
      if (each.currency !== currency || !each.dueDate.startsWith(month)) continue;
      if (each.kind === 'income') income += each.amount;
      else bills -= each.amount;
    }
    income = from.customIncome.get(currency) ?? income;
    for (const goal of from.goals) if (goal.currency === currency) saved += goal.counted;
    const carries: number[] = [];
    for (const each of from.items) {
      const own = change(each, month);
      if (each.currency !== currency || !runs(each, month) || own?.skipped) continue;
      const target = own?.target ?? each.target;
      const spent = spentOn(each.id, month);
      if (each.rollover) planned += target;
      else planned += own?.released || spent > target ? spent : target;
      carries.push(each.rollover ? carriedInto(each, month) : 0);
    }
    let other = spentOn(null, month);
    const wish = from.settings.find((each) => each.currency === currency);
    if (month > current && wish?.otherSpendingMode === 'custom') {
      other = Math.max(other, wish.otherSpendingAmount ?? 0);
    }
    if (month > current && wish?.otherSpendingMode === 'average') {
      let [sum, taken] = [0, 0];
      for (let back = 1; back <= wish.averageMonths; back++) {
        const key = addPeriods(current, -back);
        if (!from.since || from.since > `${key}-01`) continue;
        sum += spentOn(null, key, month);
        taken += 1;
      }
      const share = (Math.max(0, sum) * (100 + (wish.bufferPercent ?? 0))) / 100 / (taken || 1);
      // Far from half a cent, floats are good enough to check whole cents.
      if (taken > 0) other = Math.max(other, Math.round(share + 1e-7));
    }
    const available = income - bills - saved - planned - other;
    const { from: first, to: last } = periodRange(month);
    const days = daysInRange({ from: month === current ? on : first, to: last });
    const perDay =
      month < current ? null : Math.sign(available) * Math.round(Math.abs(available) / days) + 0;
    return [income, bills, saved, planned, other, available, perDay, ...carries];
  }

  it('come out the same another way, add up, and have each line in one place', () => {
    for (let run = 0; run < 2_500; run++) {
      const from = made();
      const month = pick(months);
      const when = { month, on };
      const range = planRange(from, when);
      // Only with the lines it asks for, as on the server.
      const lines = from.lines.filter(({ date }) => date >= range.from && date <= range.to);
      const plans = buildPlan({ ...from, lines }, when);
      for (const currency of ['CAD', 'USD'] as const) {
        const expected = byHand(from, month, currency);
        const found = plans.find((each) => each.currency === currency);
        if (!found) {
          expect(expected.slice(0, 6), `run ${run}`).toEqual([0, 0, 0, 0, 0, 0]);
          continue;
        }
        const carries = found.planned.rows.map(({ rolloverIn }) => rolloverIn);
        expect([...figures(found), found.perDay, ...carries], `run ${run}`).toEqual(expected);
        const { income, bills, goals, planned, other, available } = found;
        const rest = bills.total + goals.total + planned.total + other.total;
        expect(available).toBe(income.total - rest);
        expect(planned.total).toBe(planned.targets + planned.overCounted - planned.givenBack);

        const behind = (section: 'income' | 'bills' | 'planned' | 'other', key?: string) =>
          planLines({ ...from, lines }, when, { currency, section, key });
        const sum = (list: ReturnType<typeof behind>) =>
          list.reduce((total, { counted }) => total + counted, 0);
        expect([sum(behind('income')), sum(behind('bills'))]).toEqual([income.done, bills.done]);
        expect([sum(behind('planned')), sum(behind('other'))]).toEqual([
          planned.spent,
          other.actual,
        ]);
        const leftOut = [
          ...income.leftOut.flatMap(({ key }) => behind('income', key)),
          ...bills.leftOut.flatMap(({ key }) => behind('bills', key)),
        ].filter((each) => each.leftOut !== null);
        const placed = [
          ...[behind('income'), behind('bills'), behind('planned'), behind('other')].flat(),
          ...new Map(leftOut.map((each) => [each.line.id, each])).values(),
        ].map(({ line }) => line.id);
        const inPlan = lines.filter(
          (each) => each.inPlan && each.currency === currency && each.date.startsWith(month),
        );
        expect(placed.toSorted()).toEqual(inPlan.map(({ id }) => id).toSorted());
      }
    }
  });
});
