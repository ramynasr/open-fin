import { describe, expect, it } from 'vitest';
import {
  addDays,
  addMonths,
  addPeriods,
  countPeriods,
  type DateRangeSpec,
  dateRangePresets,
  dateRangeSpec,
  daysInRange,
  daysLeft,
  isoDate,
  lastYearRange,
  periodOf,
  periodRange,
  periodsIn,
  periodUnit,
  priorRange,
  resolveRange,
  toIsoDate,
} from './dates.ts';

describe('calendar arithmetic', () => {
  it('takes the date from the local clock, not from UTC', () => {
    expect(toIsoDate(new Date(2026, 0, 31, 23, 59))).toBe('2026-01-31');
  });

  it('crosses month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
  });

  it('keeps to the last day when the target month is shorter', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2028-02-29', -12)).toBe('2027-02-28');
    expect(addMonths('2026-03-15', -3)).toBe('2025-12-15');
  });

  it('refuses a month key, which addPeriods is for', () => {
    expect(() => addMonths('2026-03', 1)).toThrow(/addPeriods/);
  });

  it('counts both ends of a range', () => {
    expect(daysInRange({ from: '2026-02-01', to: '2026-02-28' })).toBe(28);
    expect(daysInRange({ from: '2026-03-05', to: '2026-03-05' })).toBe(1);
  });

  it('accepts only real calendar dates', () => {
    expect(isoDate.safeParse('2028-02-29').success).toBe(true);
    for (const wrong of ['2026-02-29', '2026-2-1', '2026-02-01T00:00:00Z']) {
      expect(isoDate.safeParse(wrong).success).toBe(false);
    }
  });
});

describe('periods', () => {
  it('buckets a date by month, quarter or year', () => {
    expect(periodOf('2026-05-17', 'month')).toBe('2026-05');
    expect(periodOf('2026-05-17', 'quarter')).toBe('2026-Q2');
    expect(periodOf('2026-05-17', 'year')).toBe('2026');
  });

  it('turns a key back into its dates', () => {
    expect(periodRange('2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(periodRange('2026-Q4')).toEqual({ from: '2026-10-01', to: '2026-12-31' });
    expect(periodRange('2026')).toEqual({ from: '2026-01-01', to: '2026-12-31' });
  });

  it('tells what a key is of', () => {
    expect(['2026-05', '2026-Q2', '2026'].map(periodUnit)).toEqual(['month', 'quarter', 'year']);
  });

  it('refuses a key it does not know', () => {
    expect(() => periodRange('2026-13')).toThrow(RangeError);
    expect(() => periodRange('2026-Q5')).toThrow(RangeError);
  });

  it('steps by whole periods', () => {
    expect(addPeriods('2026-01', -1)).toBe('2025-12');
    expect(addPeriods('2026-Q1', -1)).toBe('2025-Q4');
    expect(addPeriods('2026', 2)).toBe('2028');
  });

  it('lists every period a range touches, for chart axes without gaps', () => {
    const range = { from: '2025-11-20', to: '2026-02-03' };
    expect(periodsIn(range, 'month')).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
    expect(periodsIn(range, 'quarter')).toEqual(['2025-Q4', '2026-Q1']);
    expect(periodsIn(range, 'year')).toEqual(['2025', '2026']);
    expect(periodsIn({ from: range.to, to: range.from }, 'month')).toEqual([]);
  });

  it('lists periods up to the last date there is, and those of the first years', () => {
    expect(periodsIn({ from: '9999-11-05', to: '9999-12-31' }, 'month')).toEqual([
      '9999-11',
      '9999-12',
    ]);
    expect(periodsIn({ from: '9999-08-01', to: '9999-12-31' }, 'quarter')).toEqual([
      '9999-Q3',
      '9999-Q4',
    ]);
    expect(periodsIn({ from: '9998-01-01', to: '9999-12-31' }, 'year')).toEqual(['9998', '9999']);
    expect(periodsIn({ from: '0001-12-01', to: '0002-01-31' }, 'month')).toEqual([
      '0001-12',
      '0002-01',
    ]);
  });

  it('counts periods without listing them', () => {
    const range = { from: '2025-11-20', to: '2026-02-03' };
    expect(countPeriods(range, 'month')).toBe(4);
    expect(countPeriods(range, 'quarter')).toBe(2);
    expect(countPeriods({ from: '0001-01-01', to: '9999-12-31' }, 'month')).toBe(9999 * 12);
    expect(countPeriods({ from: range.to, to: range.from }, 'month')).toBe(0);
  });

  it('counts the days left, including today', () => {
    expect(daysLeft('2026-04', '2026-04-10')).toBe(21);
    expect(daysLeft('2026-04', '2026-04-30')).toBe(1);
    expect(daysLeft('2026-05', '2026-04-30')).toBe(31);
    expect(daysLeft('2026-03', '2026-04-10')).toBe(0);
  });
});

describe('resolveRange', () => {
  const today = '2026-05-17';

  it.each([
    ['month-to-date', '2026-05-01', today],
    ['quarter-to-date', '2026-04-01', today],
    ['year-to-date', '2026-01-01', today],
    ['last-month', '2026-04-01', '2026-04-30'],
    ['last-quarter', '2026-01-01', '2026-03-31'],
    ['last-year', '2025-01-01', '2025-12-31'],
    ['recent-2-months', '2026-04-01', today],
    ['recent-3-months', '2026-03-01', today],
    ['recent-6-months', '2025-12-01', today],
    ['recent-12-months', '2025-06-01', today],
    ['all-time', null, today],
  ] as const)('resolves the preset %s', (preset, from, to) => {
    expect(resolveRange(dateRangePresets[preset], today)).toEqual({ from, to });
  });

  it('re-evaluates dynamic ranges against today', () => {
    const lastTwoQuarters: DateRangeSpec = { kind: 'last-full', count: 2, unit: 'quarter' };
    expect(resolveRange(lastTwoQuarters, today)).toEqual({ from: '2025-10-01', to: '2026-03-31' });
    expect(resolveRange(lastTwoQuarters, '2026-07-01')).toEqual({
      from: '2026-01-01',
      to: '2026-06-30',
    });
    expect(resolveRange({ kind: 'since', from: '2026-02-10' }, today)).toEqual({
      from: '2026-02-10',
      to: today,
    });
  });

  it('never moves a fixed range', () => {
    const range = { from: '2024-01-05', to: '2024-02-03' };
    expect(resolveRange({ kind: 'fixed', ...range }, today)).toEqual(range);
  });

  it('rejects a stored range that runs backwards', () => {
    const backwards = { kind: 'fixed', from: '2026-02-01', to: '2026-01-01' };
    expect(dateRangeSpec.safeParse(backwards).success).toBe(false);
  });
});

describe('priorRange', () => {
  const month = periodRange('2026-05');

  it('compares a period in progress with the same span of the one before', () => {
    const expected = { from: '2026-04-01', to: '2026-04-17' };
    expect(priorRange(month, 'month', '2026-05-17')).toEqual(expected);
    expect(priorRange({ from: month.from, to: '2026-05-17' }, 'month', '2026-05-17')).toEqual(
      expected,
    );
  });

  it('compares a finished period with the whole one before', () => {
    expect(priorRange(month, 'month', '2026-06-01')).toEqual(periodRange('2026-04'));
    expect(priorRange(periodRange('2026-02'), 'month', '2026-06-01')).toEqual(
      periodRange('2026-01'),
    );
  });

  it('stops at the end of a shorter prior period', () => {
    expect(priorRange(periodRange('2026-03'), 'month', '2026-03-31')).toEqual(
      periodRange('2026-02'),
    );
  });

  it('counts days, not months, inside a quarter or a year', () => {
    // 1 March is day 60 of the first quarter; day 60 of the fourth quarter is 29 November.
    expect(priorRange(periodRange('2026-Q1'), 'quarter', '2026-03-01')).toEqual({
      from: '2025-10-01',
      to: '2025-11-29',
    });
    expect(priorRange(periodRange('2026'), 'year', '2026-01-20')).toEqual({
      from: '2025-01-01',
      to: '2025-01-20',
    });
  });

  it('steps back over as many periods as the range covers', () => {
    const lastThree = { from: '2026-02-01', to: '2026-04-30' };
    expect(priorRange(lastThree, 'month', '2026-05-17')).toEqual({
      from: '2025-11-01',
      to: '2026-01-31',
    });
  });

  it('compares finished months whole and only the month in progress by days', () => {
    // Counting days over the whole range would end on 23 September: the months differ in length.
    const recentThree = { from: '2026-10-01', to: '2026-12-24' };
    expect(priorRange(recentThree, 'month', '2026-12-24')).toEqual({
      from: '2026-07-01',
      to: '2026-09-24',
    });
    expect(priorRange({ from: '2026-01-01', to: '2026-03-31' }, 'month', '2026-02-10')).toEqual({
      from: '2025-10-01',
      to: '2025-11-10',
    });
  });

  it('compares a range that has not begun with whole periods', () => {
    expect(priorRange(periodRange('2026-08'), 'month', '2026-05-17')).toEqual(
      periodRange('2026-07'),
    );
  });

  it('compares a range that stops inside a period by the days it covers', () => {
    const firstTen = { from: '2026-04-01', to: '2026-04-10' };
    expect(priorRange(firstTen, 'month', '2026-05-17')).toEqual({
      from: '2026-03-01',
      to: '2026-03-10',
    });
  });

  it('refuses a range that does not start with a period', () => {
    const midMonth = { from: '2026-04-02', to: '2026-04-30' };
    expect(() => priorRange(midMonth, 'month', '2026-05-17')).toThrow(RangeError);
    expect(() => priorRange(periodRange('2026-02'), 'quarter', '2026-05-17')).toThrow(RangeError);
  });

  it('uses the days just before a range that is not made of whole periods', () => {
    expect(priorRange({ from: '2026-05-05', to: '2026-05-14' }, null, '2026-05-17')).toEqual({
      from: '2026-04-25',
      to: '2026-05-04',
    });
  });

  it('takes only the first of those days while such a range is in progress', () => {
    const range = { from: '2026-05-05', to: '2026-05-14' };
    expect(priorRange(range, null, '2026-05-07')).toEqual({ from: '2026-04-25', to: '2026-04-27' });
    expect(priorRange(range, null, '2026-05-14').to).toBe('2026-05-04');
    expect(priorRange(range, null, '2026-05-04').to).toBe('2026-05-04');
  });
});

describe('lastYearRange', () => {
  it.each([
    ['finished months, whole', '2026-02-01', '2026-03-31', 'month', '2025-02-01', '2025-03-31'],
    ['up to the day it is', '2026-03-01', '2026-05-31', 'month', '2025-03-01', '2025-05-17'],
    ['whole after a leap year', '2029-02-01', '2029-02-28', 'month', '2028-02-01', '2028-02-29'],
    ['a quarter', '2026-01-01', '2026-03-31', 'quarter', '2025-01-01', '2025-03-31'],
    ['two years', '2024-01-01', '2025-12-31', 'year', '2023-01-01', '2024-12-31'],
    ['any days', '2026-04-10', '2026-04-20', null, '2025-04-10', '2025-04-20'],
    ['any days, in progress', '2026-05-10', '2026-06-20', null, '2025-05-10', '2025-05-17'],
    ['29 February', '2028-02-29', '2028-02-29', null, '2027-02-28', '2027-02-28'],
  ] as const)('is one year earlier: %s', (_, from, to, unit, expectedFrom, expectedTo) => {
    expect(lastYearRange({ from, to }, unit, '2026-05-17')).toEqual({
      from: expectedFrom,
      to: expectedTo,
    });
  });
});
