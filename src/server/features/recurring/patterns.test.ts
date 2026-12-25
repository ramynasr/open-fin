import { describe, expect, it } from 'vitest';
import { randomFor } from '../../../db/seed/index.ts';
import { addDays, addMonths } from '../../../shared/dates.ts';
import { occurrencesBetween, type Schedule } from '../../../shared/recurrence.ts';
import { findPatterns, type Paid } from './patterns.ts';

const today = '2026-12-10';
/** The dates of a schedule up to today, each some days off. */
function paid(
  schedule: Schedule,
  startDate: string,
  { until = today, off = [0], amounts = [-5000] } = {},
): Paid[] {
  const dates = occurrencesBetween(
    { schedule, startDate, endDate: null },
    { from: startDate, to: until },
  );
  return dates
    .map((date, index) => ({
      date: addDays(date, off[index % off.length] ?? 0),
      amount: amounts[index % amounts.length] ?? 0,
    }))
    .filter(({ date }) => date <= until)
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}
const found = (payments: Paid[], on = today) =>
  findPatterns(payments, on).map(({ schedule, amount, isSteady }) => ({
    schedule,
    amount: isSteady ? amount : 'any',
  }));
const monthly = (...days: number[]): Schedule => ({ every: 'month', interval: 1, days });

describe('finds', () => {
  const cases: [string, Schedule, string, number[]?][] = [
    ['every week', { every: 'week', interval: 1 }, '2026-09-04'],
    ['every two weeks', { every: 'week', interval: 2 }, '2026-08-07', [0, 0, 1, 0, -1]],
    ['every four weeks', { every: 'week', interval: 4 }, '2026-01-09'],
    ['twice a month', monthly(15, 31), '2026-06-15', [0, 0, -1, -2]],
    ['every month', monthly(3), '2026-02-03', [0, 1, 0, 2, 0]],
    ['the end of the month', monthly(31), '2026-03-31'],
    ['every two months', { every: 'month', interval: 2, days: [20] }, '2026-02-20'],
    ['every quarter', { every: 'month', interval: 3, days: [5] }, '2026-03-05'],
    ['every half year', { every: 'month', interval: 6, days: [9] }, '2025-06-09'],
    ['every year', { every: 'year', interval: 1 }, '2024-08-14'],
    ['the last Friday', { every: 'month', interval: 1, weekday: 5, nths: [-1] }, '2026-01-30'],
  ];
  it.each(cases)('%s', (_, schedule, startDate, off = [0]) => {
    expect(found(paid(schedule, startDate, { off }))).toEqual([{ schedule, amount: -5000 }]);
  });

  it('what became more expensive, at its new price', () => {
    const old = paid(monthly(3), '2026-01-03', { until: '2026-07-31' });
    const now = paid(monthly(3), '2026-08-03', { amounts: [-6500] });
    expect(found([...old, ...now])).toEqual([{ schedule: monthly(3), amount: -6500 }]);
  });

  it('an amount that changes each time, once there are six', () => {
    const amounts = [-9100, -12_400, -7300, -15_800];
    const heating = paid(monthly(12), '2026-01-12', { amounts });
    expect(found(heating)).toEqual([{ schedule: monthly(12), amount: 'any' }]);
    expect(found(heating.slice(-5))).toEqual([]);
  });

  it('two bills of one payee, told apart by their amounts', () => {
    const both = [
      ...paid(monthly(16), '2026-05-16', { amounts: [-8000] }),
      ...paid(monthly(4), '2026-05-04', { amounts: [-14_000] }),
    ].sort((a, b) => (a.date < b.date ? -1 : 1));
    expect(found(both)).toEqual([
      { schedule: monthly(4), amount: -14_000 },
      { schedule: monthly(16), amount: -8000 },
    ]);
  });
});

describe('proposes nothing for', () => {
  it('two payments, or three that are two weeks apart', () => {
    expect(found(paid(monthly(3), '2026-11-03'))).toEqual([]);
    expect(found(paid({ every: 'week', interval: 2 }, '2026-11-06'))).toEqual([]);
  });

  it('what has stopped, from the eleventh day after it was due', () => {
    const payments = paid(monthly(3), '2026-02-03', { until: '2026-09-30' });
    expect(found(payments, '2026-10-13')).toHaveLength(1);
    expect(found(payments, '2026-10-14')).toEqual([]);
  });

  it('what comes more often than once a week', () => {
    expect(found(paid({ every: 'day', interval: 3 }, '2026-06-01'))).toEqual([]);
  });

  // Visits to a shop: some days apart, at any price. By chance some of them are regular.
  it('visits at random times', () => {
    const random = randomFor('visits');
    let proposed = 0;
    const runs = 2000;
    for (let run = 0; run < runs; run++) {
      const usual = 4 + random() * 40;
      const payments: Paid[] = [];
      let date = addMonths(today, -12);
      while (date <= today) {
        payments.push({ date, amount: -Math.round(500 + random() * 9500) });
        date = addDays(date, 1 + Math.floor(random() * 2 * usual));
      }
      proposed += findPatterns(payments, today).length;
    }
    expect(proposed / runs).toBeLessThan(0.02);
  });
});

it('says the same every time', () => {
  const payments = paid(monthly(3, 17), '2026-02-03', { off: [0, 1, -1], amounts: [-900, -950] });
  expect(findPatterns(payments, today)).toEqual(findPatterns([...payments], today));
});
