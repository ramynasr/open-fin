import { describe, expect, it } from 'vitest';
import {
  askedDay,
  buildNetWorth,
  type HeldAccount,
  netOf,
  netWorthRanges,
  sampleDays,
} from './net-worth.ts';

const on = '2026-05-17';

let made = 0;
/** An account whose balance changes on the days given, to the amount given. */
const held = (balances: Record<string, number>, rest: Partial<HeldAccount> = {}): HeldAccount => {
  made += 1;
  const days = Object.keys(balances).sort();
  return {
    id: `account-${made}`,
    name: `Account ${made}`,
    type: 'chequing',
    kind: 'cash',
    institution: null,
    currency: 'CAD',
    hidden: false,
    counted: true,
    firstDay: days[0] ?? null,
    since: days[0] ?? null,
    closedOn: null,
    on: (day) => {
      const last = days.findLast((other) => other <= day);
      return last ? (balances[last] ?? null) : null;
    },
    ...rest,
  };
};
const card = { kind: 'credit', type: 'credit_card' } as const;

const only = (accounts: HeldAccount[], range: (typeof netWorthRanges)[number] = '1m', day = on) => {
  const [section] = buildNetWorth(accounts, range, day).currencies;
  if (!section) throw new Error('No currency');
  return section;
};

describe('the day a range starts from', () => {
  it.each([
    [
      on,
      ['2026-04-17', '2026-02-17', '2025-11-17', '2025-05-17', '2021-05-17', '2025-12-31', null],
    ],
    // The change this year includes 1 January.
    [
      '2027-01-01',
      ['2026-12-01', '2026-10-01', '2026-07-01', '2026-01-01', '2022-01-01', '2026-12-31', null],
    ],
    [
      '2027-03-31',
      ['2027-02-28', '2026-12-31', '2026-09-30', '2026-03-31', '2022-03-31', '2026-12-31', null],
    ],
    [
      '2028-02-29',
      ['2028-01-29', '2027-11-29', '2027-08-29', '2027-02-28', '2023-02-28', '2027-12-31', null],
    ],
  ])('is counted back from %s', (day, expected) => {
    expect(netWorthRanges.map((range) => askedDay(range, day))).toEqual(expected);
  });
});

describe('the days to draw', () => {
  it('are all of them up to 3 months', () => {
    const days = sampleDays({ from: '2026-02-17', to: on });
    expect([days.length, days[0], days[1], days.at(-1)]).toEqual([
      ...[90, '2026-02-17', '2026-02-18', on],
    ]);
  });

  it('are a week apart up to a year, and end on the last day', () => {
    const days = sampleDays({ from: '2026-02-16', to: on });
    expect(days.slice(0, 3)).toEqual(['2026-02-16', '2026-02-22', '2026-03-01']);
    expect(days.slice(-2)).toEqual(['2026-05-10', on]);
    expect(sampleDays({ from: '2025-05-17', to: on })).toHaveLength(54);
  });

  it('are the ends of the months beyond, with the first and the last day', () => {
    const days = sampleDays({ from: '2025-05-16', to: on });
    expect(days).toHaveLength(14);
    expect(days.slice(0, 3)).toEqual(['2025-05-16', '2025-05-31', '2025-06-30']);
    expect(days.slice(-2)).toEqual(['2026-04-30', on]);
    expect(sampleDays({ from: '2006-05-17', to: on })).toHaveLength(242);
  });

  it('are the ends of the years beyond 20 years, however far a mistyped one goes back', () => {
    const days = sampleDays({ from: '2006-05-16', to: on });
    expect(days).toHaveLength(22);
    expect(days.slice(0, 3)).toEqual(['2006-05-16', '2006-12-31', '2007-12-31']);
    expect(days.slice(-2)).toEqual(['2025-12-31', on]);
    const mistyped = sampleDays({ from: '0202-03-04', to: on });
    expect(mistyped).toHaveLength(1826);
    expect(mistyped.slice(0, 2)).toEqual(['0202-03-04', '0202-12-31']);
  });

  it('never repeat a day at either end', () => {
    expect(sampleDays({ from: on, to: on })).toEqual([on]);
    expect(sampleDays({ from: '2026-05-16', to: on })).toEqual(['2026-05-16', on]);
    const months = sampleDays({ from: '2024-12-31', to: '2028-02-29' });
    expect(months).toHaveLength(39);
    expect(new Set(months).size).toBe(39);
    expect(sampleDays({ from: '2026-05-03', to: on })).toHaveLength(15);
    expect(sampleDays({ from: '1999-12-31', to: '2026-12-31' })).toHaveLength(28);
  });
});

describe('what accounts add up to', () => {
  it('is what is held less what is owed, with debts as positive amounts', () => {
    const { points, accounts } = only([
      held({ '2026-01-01': 100_00, '2026-05-01': 150_00 }),
      held({ '2026-01-01': -40_00, '2026-05-10': -25_00 }, card),
      held({ '2026-01-01': -500_00 }, { kind: 'loan', type: 'loan' }),
    ]);
    expect(points[0]).toEqual({ date: '2026-04-17', assets: 100_00, debts: 540_00 });
    expect(points.at(-1)).toEqual({ date: on, assets: 150_00, debts: 525_00 });
    expect(points.map(netOf).at(-1)).toBe(-375_00);
    expect(accounts.map(({ side, start, end }) => [side, start, end])).toEqual([
      ['asset', 100_00, 150_00],
      ['debt', 40_00, 25_00],
      ['debt', 500_00, 500_00],
    ]);
  });

  it('keeps an overdrawn account with what is held, and a card paid ahead with what is owed', () => {
    const { points, accounts } = only([
      held({ '2026-01-01': -30_00 }),
      held({ '2026-01-01': 12_00 }, card),
      held({ '2026-01-01': 0 }, card),
    ]);
    expect(points.at(-1)).toEqual({ date: on, assets: -30_00, debts: -12_00 });
    expect(Object.is(accounts[2]?.end, 0), 'no -0').toBe(true);
  });

  it('has a section per currency, and never one sum of two', () => {
    const { currencies } = buildNetWorth(
      [held({ '2026-01-01': 5_00 }, { currency: 'USD' }), held({ '2026-03-01': 7_00 })],
      'all',
      on,
    );
    expect(currencies.map(({ currency, range, points }) => [currency, range.from, points.at(-1)]))
      // Each begins with its own records.
      .toEqual([
        ['CAD', '2026-03-01', { date: on, assets: 7_00, debts: 0 }],
        ['USD', '2026-01-01', { date: on, assets: 5_00, debts: 0 }],
      ]);
    expect(buildNetWorth([], 'all', on).currencies).toEqual([]);
  });

  it('begins with a currency that has figures, and among those with the default one', () => {
    const orderOf = (cad: number, usd: number) =>
      buildNetWorth(
        [held({ '2026-01-01': cad }), held({ '2026-01-01': usd }, { currency: 'USD' })],
        '1m',
        on,
      ).currencies.map(({ currency }) => currency);
    expect(orderOf(5, 9)).toEqual(['CAD', 'USD']);
    expect(orderOf(0, 9)).toEqual(['USD', 'CAD']);
    expect(orderOf(0, 0)).toEqual(['CAD', 'USD']);
    // As much owed as held is a figure too.
    const even = [held({ '2026-01-01': 5 }), held({ '2026-01-01': -5 }, card)];
    const dollars = held({ '2026-01-01': 9 }, { currency: 'USD' });
    expect(buildNetWorth([...even, dollars], '1m', on).currencies[0]?.currency).toBe('CAD');
  });

  it('says which accounts begin during the range, also when closed since or not counted', () => {
    const { accounts } = only([
      held({ '2026-01-01': 1 }, { name: 'before' }),
      held({ '2026-05-01': 1 }, { name: 'late' }),
      held({ '2026-05-01': 1 }, { name: 'closed since', closedOn: '2026-05-10' }),
      held({ '2026-05-01': 1 }, { name: 'not counted', counted: false }),
      held({ '2026-05-01': 1 }, { name: 'closed at once', closedOn: '2026-05-01' }),
      // An opening balance on the day it was closed: it held that when the day before ended.
      held({ '2026-05-01': 1 }, { name: 'one day', since: '2026-05-02', closedOn: '2026-05-02' }),
      held({ '2026-06-01': 1 }, { name: 'to come' }),
      held({}, { name: 'no records' }),
    ]);
    const late = accounts.filter(({ beginsLate }) => beginsLate).map(({ name }) => name);
    expect(late).toEqual(['late', 'closed since', 'not counted', 'one day']);
  });

  it('begins with the records when a range asks for more', () => {
    const accounts = [held({ '2026-05-02': 5_00 }), held({ '2026-05-10': 1_00 })];
    for (const range of netWorthRanges) {
      const section = only(accounts, range);
      expect(section.range, range).toEqual({ from: '2026-05-02', to: on });
      expect(section.points, range).toHaveLength(16);
      expect(section.points[0]).toEqual({ date: '2026-05-02', assets: 5_00, debts: 0 });
      expect(section.accounts.map(({ start, end }) => [start, end])).toEqual([
        [5_00, 5_00],
        [null, 1_00],
      ]);
    }
    expect(buildNetWorth(accounts, '5y', on).asked).toBe('2021-05-17');
  });

  it('counts a closed account for the days it was open', () => {
    const { points, accounts } = only([
      held({ '2026-01-01': 100_00 }),
      held({ '2026-01-01': 20_00 }, { closedOn: '2026-05-10' }),
      held({ '2026-01-01': 3_00 }, { closedOn: '2026-04-17' }),
    ]);
    const at = (day: string) => points.find(({ date }) => date === day)?.assets;
    expect([at('2026-04-17'), at('2026-05-09'), at('2026-05-10'), at(on)]).toEqual([
      120_00, 120_00, 100_00, 100_00,
    ]);
    expect(
      accounts.map(({ start, end }) => [start, end]),
      'without the one that was closed before the range',
    ).toEqual([
      [100_00, 100_00],
      [20_00, null],
    ]);
  });

  it('leaves out what the owner does not count, but still says what it holds', () => {
    const { points, accounts, range } = only(
      [
        held({ '2026-04-01': 100_00 }),
        held({ '2026-01-01': 9_00 }, { counted: false, closedOn: '2026-02-01' }),
        held({ '2026-01-01': 5_00 }, { counted: false }),
      ],
      'all',
    );
    expect(range.from, 'the records of an account that does not count').toBe('2026-04-01');
    expect(points.at(-1)?.assets).toBe(100_00);
    // The closed one has to be there to be counted again.
    expect(accounts.map(({ counted, end }) => [counted, end])).toEqual([
      [true, 100_00],
      [false, null],
      [false, 5_00],
    ]);
  });

  it('has nothing to draw when no account counts or has records yet', () => {
    const none = only([held({ '2026-01-01': 5_00 }, { counted: false })], 'ytd');
    expect(none).toMatchObject({ points: [], range: { from: '2025-12-31', to: on } });
    expect(only([held({ '2026-01-01': 5_00 }, { counted: false })], 'all').points).toEqual([]);
    const later = only([held({ '2026-06-01': 5_00 }), held({})], 'all');
    expect(later.points).toEqual([]);
    expect(later.accounts.map(({ since, end }) => [since, end])).toEqual([
      [null, null],
      [null, null],
    ]);
    const sameDay = held({ '2026-05-01': 5_00 }, { closedOn: '2026-05-01' });
    expect(only([sameDay], 'all').points).toEqual([]);
  });

  it('says from when all the records are there, when that is not the whole range', () => {
    const old = held({ '2020-01-01': 5_00 });
    const partly = (accounts: HeldAccount[], range: (typeof netWorthRanges)[number]) =>
      only(accounts, range).partlySince;
    expect(partly([old], '1y')).toBeNull();
    // All there is counts as the whole of it.
    expect(partly([old], 'all')).toBeNull();
    expect(partly([held({ '2025-05-17': 5_00 })], '1y'), 'from that very day').toBeNull();
    expect(partly([held({ '2025-05-18': 5_00 })], '1y')).toBe('2025-05-18');

    const mortgage = held({ '2025-10-01': -3000_00 }, { kind: 'loan', type: 'mortgage' });
    const later = held({ '2026-02-01': 1_00 });
    expect(partly([old, mortgage, later], '1y')).toBe('2026-02-01');
    expect(partly([old, mortgage, later], 'all')).toBe('2026-02-01');
    expect(partly([old, mortgage, later], '3m')).toBeNull();
    expect(partly([old, { ...mortgage, counted: false }], '1y')).toBeNull();
    // It is part of neither end, but its money can be in the one of today.
    const closed = { ...mortgage, closedOn: '2026-01-01' };
    expect(partly([old, closed], '1y')).toBe('2025-10-01');
    expect(partly([old, { ...closed, counted: false }], '1y')).toBeNull();
    expect(partly([old, closed], '3m'), 'closed before the range').toBeNull();
    const sameDay = { ...mortgage, closedOn: '2025-10-01' };
    expect(partly([old, sameDay], '1y'), 'never counted').toBeNull();
    expect(partly([old, held({}), held({ '2026-06-01': 1_00 })], '1y'), 'no records').toBeNull();
  });

  it('gives the day the owner entered, and compares with the end of the day before', () => {
    const opened = held({ '2025-09-30': 5_00 }, { since: '2025-10-01' });
    const section = only([opened], '1y');
    expect(section.range.from).toBe('2025-09-30');
    expect([section.partlySince, section.accounts[0]?.since]).toEqual(['2025-10-01', '2025-10-01']);
  });

  it('has nothing of an account that was closed before the range', () => {
    const closed = held({ '2020-01-01': 5_00 }, { closedOn: '2024-02-01' });
    expect(only([closed], '1y')).toMatchObject({ points: [], accounts: [], partlySince: null });
    expect(only([closed], '5y').points.length).toBeGreaterThan(30);
    // Nor do its records make those of the others begin earlier.
    const { range } = only([closed, held({ '2026-01-01': 7_00 })], '1y');
    expect(range.from).toBe('2026-01-01');
  });
});
