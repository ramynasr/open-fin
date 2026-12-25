import { describe, expect, it } from 'vitest';
import {
  averageOf,
  type Comparison,
  changeFrom,
  comparisonSpans,
  comparisonsFor,
  currentSpan,
  isInProgress,
} from './comparison.ts';
import { addPeriods, priorRange } from './dates.ts';

const spans = (period: string, comparison: Comparison, on: string, since = '2000-01-01') =>
  comparisonSpans(period, comparison, on, since).map(({ from, to }) => `${from}..${to}`);

describe('the period itself', () => {
  it('runs to today while it is in progress, and is whole once it is over', () => {
    expect(currentSpan('2026-05', '2026-05-17')).toEqual({ from: '2026-05-01', to: '2026-05-17' });
    expect(currentSpan('2026-05', '2026-05-01')).toEqual({ from: '2026-05-01', to: '2026-05-01' });
    expect(currentSpan('2026-05', '2026-06-01')).toEqual({ from: '2026-05-01', to: '2026-05-31' });
    expect(currentSpan('2026-Q2', '2026-05-17')).toEqual({ from: '2026-04-01', to: '2026-05-17' });
    // One that has not begun is whole too.
    expect(currentSpan('2027', '2026-05-17')).toEqual({ from: '2027-01-01', to: '2027-12-31' });
  });

  it('is in progress on its first day and on its last', () => {
    const on = ['2026-04-30', '2026-05-01', '2026-05-31', '2026-06-01'];
    expect(on.map((day) => isInProgress('2026-05', day))).toEqual([false, true, true, false]);
  });
});

describe('the prior period', () => {
  it.each([
    ['a finished month, whole', '2026-03', '2026-06-10', '2026-02-01..2026-02-28'],
    ['days 1 to 17 against days 1 to 17', '2026-05', '2026-05-17', '2026-04-01..2026-04-17'],
    ['the first day against the first day', '2026-05', '2026-05-01', '2026-04-01..2026-04-01'],
    ['day 31 against a month of 30 days', '2026-05', '2026-05-31', '2026-04-01..2026-04-30'],
    ['day 30 against February', '2026-03', '2026-03-30', '2026-02-01..2026-02-28'],
    ['day 29 against February in a leap year', '2028-03', '2028-03-29', '2028-02-01..2028-02-29'],
    ['a last day in progress, by days', '2026-02', '2026-02-28', '2026-01-01..2026-01-28'],
    ['January against December', '2026-01', '2026-01-09', '2025-12-01..2025-12-09'],
    ['day 60 of a quarter', '2026-Q1', '2026-03-01', '2025-10-01..2025-11-29'],
    ['a finished quarter', '2026-Q1', '2026-04-01', '2025-10-01..2025-12-31'],
    ['day 20 of a year', '2026', '2026-01-20', '2025-01-01..2025-01-20'],
    ['a finished year', '2025', '2026-01-20', '2024-01-01..2024-12-31'],
  ])('is %s', (_, period, on, expected) => {
    expect(spans(period, 'prior', on)).toEqual([expected]);
  });

  it('is the same as `priorRange` gives, on every day of three years', () => {
    for (let day = Date.UTC(2027, 0, 1); day < Date.UTC(2030, 0, 1); day += 86_400_000) {
      const on = new Date(day).toISOString().slice(0, 10);
      const quarter = `${on.slice(0, 4)}-Q${Math.ceil(Number(on.slice(5, 7)) / 3)}`;
      for (const [period, unit] of [
        [on.slice(0, 7), 'month'],
        [quarter, 'quarter'],
        [on.slice(0, 4), 'year'],
      ] as const) {
        const { from, to } = priorRange(currentSpan(period, on), unit, on);
        expect(spans(period, 'prior', on)).toEqual([`${from}..${to}`]);
      }
    }
  });
});

describe('the same period last year', () => {
  it.each([
    ['the month in progress, by days', '2026-05', '2026-05-17', '2025-05-01..2025-05-17'],
    ['a finished month, whole', '2026-04', '2026-05-17', '2025-04-01..2025-04-30'],
    ['29 February', '2028-02', '2028-02-29', '2027-02-01..2027-02-28'],
    ['28 February before a leap year', '2029-02', '2029-02-28', '2028-02-01..2028-02-28'],
    ['a finished February before', '2029-02', '2029-03-01', '2028-02-01..2028-02-29'],
    ['a quarter', '2026-Q2', '2026-05-17', '2025-04-01..2025-05-17'],
    ['a quarter with 29 February in it', '2028-Q1', '2028-03-01', '2027-01-01..2027-03-02'],
    ['a year', '2026', '2026-05-17', '2025-01-01..2025-05-17'],
  ])('follows the same rule: %s', (_, period, on, expected) => {
    expect(spans(period, 'last-year', on)).toEqual([expected]);
  });
});

describe('averages', () => {
  it('take the same days of each period, latest first', () => {
    expect(spans('2026-05', 'average-3', '2026-05-30')).toEqual([
      '2026-04-01..2026-04-30',
      '2026-03-01..2026-03-30',
      '2026-02-01..2026-02-28',
    ]);
    expect(spans('2026-04', 'average-3', '2026-05-30')).toEqual([
      '2026-03-01..2026-03-31',
      '2026-02-01..2026-02-28',
      '2026-01-01..2026-01-31',
    ]);
    expect(spans('2026-Q2', 'average-6', '2026-05-30')).toHaveLength(6);
    expect(spans('2026-05', 'average-12', '2026-05-30').at(-1)).toBe('2025-05-01..2025-05-30');
  });

  it('over the year so far have the earlier periods of that year only', () => {
    expect(spans('2026-04', 'year-average', '2026-04-10')).toEqual([
      '2026-03-01..2026-03-10',
      '2026-02-01..2026-02-10',
      '2026-01-01..2026-01-10',
    ]);
    expect(spans('2025-Q3', 'year-average', '2026-04-10')).toEqual([
      '2025-04-01..2025-06-30',
      '2025-01-01..2025-03-31',
    ]);
    expect(spans('2026-01', 'year-average', '2026-01-10')).toEqual([]);
    expect(spans('2026', 'year-average', '2026-01-10')).toEqual([]);
  });

  it('leave out what was over before the records begin, but not a period without lines', () => {
    expect(spans('2026-05', 'average-6', '2026-05-17', '2026-03-09')).toEqual([
      '2026-04-01..2026-04-17',
      '2026-03-01..2026-03-17',
    ]);
    // Up to the 17th there was nothing yet.
    expect(spans('2026-05', 'average-6', '2026-05-17', '2026-03-20')).toHaveLength(1);
    expect(spans('2026-05', 'prior', '2026-05-17', '2026-05-02')).toEqual([]);
    expect(comparisonSpans('2026-05', 'average-3', '2026-05-17', null)).toEqual([]);
    expect(averageOf([300, 0, 0])).toBe(100);
    expect(averageOf([10, 0, 0])).toBe(3);
    expect(averageOf([])).toBeNull();
  });
});

it('compares with nothing when asked to', () => {
  expect(spans('2026-05', 'none', '2026-05-17')).toEqual([]);
});

it('names the period of each span', () => {
  const found = comparisonSpans('2026-Q1', 'average-3', '2026-02-01', '2000-01-01');
  expect(found.map(({ period }) => period)).toEqual(['2025-Q4', '2025-Q3', '2025-Q2']);
  expect(found[0]?.period).toBe(addPeriods('2026-Q1', -1));
});

it('offers a year no comparison that would be another one under a second name', () => {
  expect(comparisonsFor('month')).toHaveLength(7);
  expect(comparisonsFor('quarter')).toHaveLength(7);
  expect(comparisonsFor('year')).toEqual(['prior', 'average-3', 'average-6', 'average-12', 'none']);
});

it('gives a change with its share of what it is compared with', () => {
  expect(changeFrom(600, 400)).toEqual({ amount: 200, share: 5000 });
  expect(changeFrom(300, 400)).toEqual({ amount: -100, share: -2500 });
  expect(changeFrom(2, 3)).toEqual({ amount: -1, share: -3333 });
  // Nothing, or more money back than spent, is no base for a share.
  expect(changeFrom(300, 0)).toEqual({ amount: 300, share: null });
  expect(changeFrom(300, -100)).toEqual({ amount: 400, share: null });
  expect(changeFrom(300, null)).toBeNull();
});
