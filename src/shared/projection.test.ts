import { describe, expect, it } from 'vitest';
import { addDays, addMonths, daysInRange } from './dates.ts';
import {
  lowestPoint,
  type ProjectionAccount,
  type ProjectionEvent,
  project,
} from './projection.ts';
import { occurrencesBetween, type Schedule } from './recurrence.ts';

const account = (id: string, rest: Partial<ProjectionAccount> = {}): ProjectionAccount => ({
  ...{ id, currency: 'CAD', balance: 0, floor: null },
  ...rest,
});
const event = (accountId: string, date: string, amount: number) => ({ accountId, date, amount });
const only = <T>([first, ...rest]: T[]): T => {
  if (!first || rest.length > 0) throw new Error('Expected exactly one');
  return first;
};
const january = { from: '2027-01-01', to: '2027-01-31' };

describe('a projection', () => {
  it('counts what is still to come on its day', () => {
    // Synthetic: 1,840.00 in the account, a card payment, pay, and rent on the first.
    const range = { from: '2026-06-12', to: '2026-07-01' };
    const events = [
      event('a', '2026-07-01', -150_000),
      event('a', '2026-06-15', -90_000),
      event('a', '2026-06-20', 260_000),
    ];
    const {
      opening,
      closing,
      lowest,
      days,
      events: counted,
    } = only(project(range, [account('a', { balance: 184_000 })], events));
    expect({ opening, closing, lowest }).toEqual({
      ...{ opening: 184_000, closing: 204_000 },
      lowest: { date: '2026-06-15', balance: 94_000 },
    });
    expect(days).toHaveLength(20);
    expect(days[0]).toEqual({ date: '2026-06-12', balance: 184_000 });
    expect(days[2]).toEqual({ date: '2026-06-14', balance: 184_000 });
    expect(days[3]).toEqual({ date: '2026-06-15', balance: 94_000 });
    expect(days.at(-1)).toEqual({ date: '2026-07-01', balance: 204_000 });
    expect(counted.map(({ day, balance }) => [day, balance])).toEqual([
      ['2026-06-15', 94_000],
      ['2026-06-20', 354_000],
      ['2026-07-01', 204_000],
    ]);
  });

  it('counts the first and the last day, and nothing after it', () => {
    const events = [
      event('a', '2027-01-01', 1),
      event('a', '2027-01-31', 10),
      event('a', '2027-02-01', 100),
    ];
    const { closing, days, events: counted } = only(project(january, [account('a')], events));
    expect([days[0]?.balance, days.at(-1)?.balance, closing]).toEqual([1, 11, 11]);
    expect(counted).toHaveLength(2);
  });

  it('counts what is late as today, before the rest of the day, and keeps its date', () => {
    const events = [
      event('a', '2027-01-01', 5),
      event('a', '2026-12-30', -20),
      event('a', '2026-11-02', -300),
    ];
    const { days, events: counted } = only(project(january, [account('a')], events));
    expect(days[0]).toEqual({ date: '2027-01-01', balance: -315 });
    expect(counted).toEqual([
      { ...event('a', '2026-11-02', -300), day: '2027-01-01', isLate: true, balance: -300 },
      { ...event('a', '2026-12-30', -20), day: '2027-01-01', isLate: true, balance: -320 },
      { ...event('a', '2027-01-01', 5), day: '2027-01-01', isLate: false, balance: -315 },
    ]);
  });

  it('leaves out events of other accounts', () => {
    const events = [event('b', '2027-01-05', -100)];
    const { closing, events: counted } = only(project(january, [account('a')], events));
    expect([closing, counted]).toEqual([0, []]);
  });

  it('never adds up two currencies', () => {
    const accounts = [
      account('usd', { currency: 'USD', balance: 700 }),
      account('cad', { balance: 50 }),
    ];
    const events = [event('usd', '2027-01-02', -1), event('cad', '2027-01-02', -20)];
    const shown = project(january, accounts, events).map(({ currency, opening, closing, events }) =>
      [currency, opening, closing, events.length].join(' '),
    );
    expect(shown).toEqual(['CAD 50 30 1', 'USD 700 699 1']);
  });

  it('shows both sides of a transfer between its accounts, which cancel', () => {
    const accounts = [account('a', { balance: 1000 }), account('b', { balance: -1000 })];
    const events = [event('a', '2027-01-09', -400), event('b', '2027-01-09', 400)];
    const both = only(project(january, accounts, events));
    expect(new Set(both.days.map(({ balance }) => balance))).toEqual(new Set([0]));
    expect(both.events).toHaveLength(2);
    expect(both.accounts.map(({ closing }) => closing)).toEqual([600, -600]);
  });

  it('says for each account when it first goes under its floor', () => {
    const accounts = [
      account('cash', { balance: 100, floor: 0 }),
      account('card', { balance: -900, floor: -1000 }),
      account('loan', { balance: -5000 }),
      account('rich', { balance: 99_999, floor: 0 }),
    ];
    const events = [
      event('cash', '2027-01-03', -100),
      event('cash', '2027-01-05', -1),
      event('cash', '2027-01-07', -50),
      event('card', '2027-01-04', -100),
      event('card', '2027-01-06', -1),
    ];
    const { accounts: each } = only(project(january, accounts, events));
    expect(each.map(({ id, shortfall }) => [id, shortfall])).toEqual([
      ['cash', { date: '2027-01-05', balance: -1 }],
      ['card', { date: '2027-01-06', balance: -1001 }],
      ['loan', null],
      ['rich', null],
    ]);
    expect(each[0]?.lowest).toEqual({ date: '2027-01-07', balance: -51 });
  });

  it('is flat for an account without anything, and empty without accounts', () => {
    const { days, lowest, events } = only(project(january, [account('a')], []));
    expect(days).toHaveLength(31);
    expect(lowest).toEqual({ date: '2027-01-01', balance: 0 });
    expect(events).toEqual([]);
    expect(project(january, [], [event('a', '2027-01-02', 1)])).toEqual([]);
  });

  it('can end today', () => {
    const today = { from: '2027-01-01', to: '2027-01-01' };
    const events = [event('a', '2027-01-01', 7), event('a', '2027-01-02', 70)];
    expect(only(project(today, [account('a')], events)).days).toEqual([
      { date: '2027-01-01', balance: 7 },
    ]);
  });
});

describe('the lowest point', () => {
  it('is the first of equal days', () => {
    const days = [3, 1, 2, 1].map((balance, index) => ({ date: `2027-01-0${index + 1}`, balance }));
    expect(lowestPoint(days)).toEqual({ date: '2027-01-02', balance: 1 });
  });
  it('needs a day', () => expect(() => lowestPoint([])).toThrow(RangeError));
});

/** The same thing worked out in the plainest way: day after day, looking at every event each time. */
function byHand(
  { from, to }: { from: string; to: string },
  accounts: ProjectionAccount[],
  events: ProjectionEvent[],
  currency: string,
) {
  const held = new Map(
    accounts.filter((each) => each.currency === currency).map(({ id, balance }) => [id, balance]),
  );
  const days: { date: string; balance: number }[] = [];
  const clock = new Date(`${from}T12:00:00Z`);
  for (;;) {
    const date = clock.toISOString().slice(0, 10);
    for (const { accountId, date: due, amount } of events) {
      const before = held.get(accountId);
      const isDue = due === date || (date === from && due < from);
      if (before !== undefined && isDue) held.set(accountId, before + amount);
    }
    days.push({ date, balance: [...held.values()].reduce((sum, each) => sum + each, 0) });
    if (date === to) return { days, held };
    clock.setUTCDate(clock.getUTCDate() + 1);
  }
}

describe('against a day-by-day count', () => {
  const schedules: Schedule[] = [
    { every: 'once' },
    { every: 'day', interval: 9 },
    { every: 'week', interval: 2 },
    { every: 'week', interval: 1, weekdays: [1, 5] },
    { every: 'month', interval: 1, days: [31] },
    { every: 'month', interval: 1, days: [15, 28] },
    { every: 'month', interval: 3, days: [30] },
    { every: 'month', interval: 1, weekday: 5, nths: [-1] },
    { every: 'month', interval: 1, weekday: 0, nths: [2, 5] },
    { every: 'year', interval: 1 },
    { every: 'dates', dates: ['02-29', '11-01', '03-14'] },
  ];
  // Year ends, leap days, short months, and the days the clocks change in Canada.
  const starts = [
    '2026-12-31',
    '2027-01-31',
    '2027-02-28',
    '2028-02-29',
    '2027-03-14',
    '2027-11-07',
  ];
  const lengths = [
    (from: string) => from,
    (from: string) => addDays(from, 13),
    (from: string) => addDays(addMonths(from, 1), -1),
    (from: string) => addDays(addMonths(from, 12), -1),
  ];
  const accounts = [
    account('a', { balance: 123_456, floor: 0 }),
    account('b', { balance: -50_000, floor: -60_000 }),
    account('usd', { balance: 777, currency: 'USD', floor: 0 }),
  ];
  const cases = starts.flatMap((from) => lengths.map((end) => ({ from, to: end(from) })));

  it.each(cases)('$from to $to', (range) => {
    const { from, to } = range;
    // Each starts at another time, so some are late and some end after the range.
    const events = schedules.flatMap((schedule, index) => {
      const startDate = addDays(from, (index - 5) * 6);
      const span = { from: addDays(from, -40), to: addDays(to, 20) };
      const dates = occurrencesBetween({ schedule, startDate, endDate: null }, span);
      const amount = (index % 2 ? 1 : -1) * (1000 + 37 * index);
      const { id } = accounts[index % 3] ?? { id: '' };
      return dates.flatMap((date) => [
        event(id, date, amount),
        ...(index === 3 ? [event('b', date, -amount)] : []),
        event('elsewhere', date, 5),
      ]);
    });
    const projections = project(range, accounts, events);
    expect(projections.map(({ currency }) => currency)).toEqual(['CAD', 'USD']);
    for (const {
      currency,
      days,
      closing,
      lowest,
      accounts: each,
      events: counted,
    } of projections) {
      const expected = byHand(range, accounts, events, currency);
      expect(days).toEqual(expected.days);
      expect(days).toHaveLength(daysInRange(range));
      expect(closing).toBe(expected.days.at(-1)?.balance);
      expect(lowest.balance).toBe(Math.min(...expected.days.map(({ balance }) => balance)));
      expect(new Map(each.map(({ id, closing }) => [id, closing]))).toEqual(expected.held);
      // The list tells the same story as the chart.
      for (const [day, own] of Map.groupBy(counted, ({ day }) => day)) {
        expect(own.at(-1)?.balance).toBe(days.find(({ date }) => date === day)?.balance);
      }
    }
  });
});
