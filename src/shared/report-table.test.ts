import { describe, expect, it } from 'vitest';
import { periodsIn } from './dates.ts';
import { averageOfRow, fullPeriods } from './report-table.ts';
import type { Figure } from './reports.ts';

const figure = (amount: number, count = 1): Figure => ({
  amount,
  income: 0,
  spending: amount,
  refunds: 0,
  count,
});

describe('fullPeriods', () => {
  const spanOf = (
    from: string | null,
    to: string | null,
    on: string,
    bucket: 'month' | 'quarter' | 'year' = 'month',
    since: string | null = '2020-01-01',
  ) => {
    const shown = { from: from ?? '2026-01-01', to: to ?? on };
    return fullPeriods(
      { periods: periodsIn(shown, bucket), range: { from, to }, bucket },
      on,
      since,
    );
  };

  it('leaves out the period in progress, up to its last day', () => {
    expect(spanOf('2026-01-01', '2026-04-10', '2026-04-10')).toEqual({
      key: '2026-01..2026-03',
      count: 3,
    });
    expect(spanOf('2026-01-01', '2026-04-30', '2026-04-30')?.count).toBe(3);
    expect(spanOf('2026-01-01', '2026-04-30', '2026-05-01')?.count).toBe(4);
  });

  it('leaves out periods that the dates cut short at either end', () => {
    expect(spanOf('2025-01-15', '2025-04-29', '2026-04-10')).toEqual({
      key: '2025-02..2025-03',
      count: 2,
    });
    expect(spanOf('2025-02-01', '2025-02-28', '2026-04-10')).toEqual({ key: '2025-02', count: 1 });
  });

  it('works by quarter and year', () => {
    expect(spanOf('2025-01-01', '2026-05-10', '2026-05-10', 'quarter')?.key).toBe(
      '2025-Q1..2026-Q1',
    );
    expect(spanOf('2025-01-01', '2026-05-10', '2026-05-10', 'year')).toEqual({
      key: '2025',
      count: 1,
    });
  });

  it('has none in a month to date, in the future or without periods', () => {
    expect(spanOf('2026-04-01', '2026-04-10', '2026-04-10')).toBeNull();
    expect(spanOf('9999-11-01', '9999-12-31', '2026-04-10')).toBeNull();
    expect(
      fullPeriods(
        { periods: [], range: { from: null, to: null }, bucket: 'month' },
        '2026-04-10',
        '2020-01-01',
      ),
    ).toBeNull();
  });

  it.each([
    ['before the dates', '2025-11-20', '2026-01..2026-03', 3],
    ['on the first day of the dates', '2026-01-01', '2026-01..2026-03', 3],
    ['inside a month', '2026-01-02', '2026-02..2026-03', 2],
    ['on the first of a later month', '2026-02-01', '2026-02..2026-03', 2],
    ['on the last day of a month', '2026-02-28', '2026-03', 1],
  ])('has only what the records cover when they begin %s', (_, since, key, count) => {
    for (const from of ['2026-01-01', null]) {
      expect(spanOf(from, '2026-04-10', '2026-04-10', 'month', since)).toEqual({ key, count });
    }
  });

  it('has none without a full period of records', () => {
    for (const since of ['2026-03-02', '2026-04-05', null]) {
      expect(spanOf('2026-01-01', '2026-04-10', '2026-04-10', 'month', since)).toBeNull();
    }
    const quarter = spanOf('2025-01-01', '2026-05-10', '2026-05-10', 'quarter', '2025-04-02');
    expect(quarter).toEqual({ key: '2025-Q3..2026-Q1', count: 3 });
    expect(spanOf('2024-01-01', '2026-05-10', '2026-05-10', 'year', '2024-02-01')?.key).toBe(
      '2025',
    );
  });
});

describe('averageOfRow', () => {
  const periods = ['2026-01', '2026-02', '2026-03', '2026-04'];
  const span = { key: '2026-01..2026-03', count: 3 };

  it('counts a period without lines as zero, and leaves out what is not in the span', () => {
    const figures = [figure(3000, 2), null, figure(600, 1), figure(99_999, 9)];
    expect(averageOfRow(figures, periods, span)).toEqual({ amount: 1200, count: 3 });
    const later = { key: '2026-02..2026-03', count: 2 };
    expect(averageOfRow(figures, periods, later)).toEqual({ amount: 300, count: 1 });
  });

  it('rounds to the nearest cent, halves away from zero', () => {
    const average = (sum: number, count: number) =>
      averageOfRow([figure(sum)], periods, { key: '2026-01', count }).amount;
    expect([average(100, 3), average(200, 3), average(5, 2), average(-5, 2)]).toEqual([
      33, 67, 3, -3,
    ]);
    expect(Object.is(average(-1, 3), 0)).toBe(true);
    expect(average(Number.MAX_SAFE_INTEGER, 2)).toBe(4_503_599_627_370_496);
  });

  it('can be of another amount of the figures', () => {
    const figures = [{ ...figure(10), income: 70 }];
    const one = { key: '2026-01', count: 1 };
    expect(averageOfRow(figures, periods, one, ({ income }) => income).amount).toBe(70);
  });
});
