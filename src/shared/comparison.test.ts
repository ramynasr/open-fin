import { describe, expect, it } from 'vitest';
import {
  averageOf,
  type Comparison,
  changeFrom,
  comparePeriod,
  compareRange,
  comparisonsFor,
  currentSpan,
  isInProgress,
  type RangeComparison,
  rangeComparison,
  rangesToCompare,
} from './comparison.ts';
import { addPeriods, type DateRangeSpec, periodRange, priorRange } from './dates.ts';

const spans = (period: string, comparison: Comparison, on: string, since = '2000-01-01') =>
  comparePeriod(period, comparison, on, since).spans.map(({ from, to }) => `${from}..${to}`);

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

  it('take only periods that the records cover from their first day', () => {
    const april = '2026-04-01..2026-04-17';
    const march = '2026-03-01..2026-03-17';
    expect(spans('2026-05', 'average-6', '2026-05-17', '2026-03-01')).toEqual([april, march]);
    expect(spans('2026-05', 'average-6', '2026-05-17', '2026-03-02')).toEqual([april]);
    expect(spans('2026-05', 'average-6', '2026-05-17', '2026-02-28')).toEqual([april, march]);
    expect(spans('2026-04', 'year-average', '2026-05-17', '2026-01-02')).toHaveLength(2);
    // What is left is covered in full, so its share of the average can be trusted.
    expect(comparePeriod('2026-05', 'average-6', '2026-05-17', '2026-03-02')).toMatchObject({
      partlySince: null,
      missing: null,
    });
    expect(comparePeriod('2026-05', 'average-6', '2026-05-17', '2026-04-02')).toEqual({
      spans: [],
      partlySince: null,
      missing: 'no-records',
    });
  });

  it('count a period without lines as zero', () => {
    expect(averageOf([300, 0, 0])).toBe(100);
    expect(averageOf([10, 0, 0])).toBe(3);
    expect(averageOf([])).toBeNull();
  });
});

describe('one other period that the records cover only partly', () => {
  it.each(['prior', 'last-year'] as const)(
    'is still compared, with the day they begin: %s',
    (kind) => {
      const [other, day] = kind === 'prior' ? ['2026-04', '2026-04-03'] : ['2025-05', '2025-05-03'];
      const partly = comparePeriod('2026-05', kind, '2026-05-17', day);
      expect(partly).toEqual({
        spans: [{ period: other, from: `${other}-01`, to: `${other}-17` }],
        partlySince: day,
        missing: null,
      });
      // From its first day on it is covered, and up to the 17th there is nothing yet on the 18th.
      expect(comparePeriod('2026-05', kind, '2026-05-17', `${other}-01`).partlySince).toBeNull();
      expect(comparePeriod('2026-05', kind, '2026-05-17', `${other}-18`)).toEqual({
        spans: [],
        partlySince: null,
        missing: 'no-records',
      });
    },
  );
});

describe('why there is nothing to compare with', () => {
  const missing = (period: string, comparison: Comparison, since: string | null = '2000-01-01') => {
    const found = comparePeriod(period, comparison, '2026-05-17', since);
    expect(found.missing === null).toBe(found.spans.length > 0 || comparison === 'none');
    return found.missing;
  };

  it('is told, unless nothing was asked for', () => {
    expect(missing('2026-05', 'none')).toBeNull();
    expect(missing('2026-05', 'none', null)).toBeNull();
    expect(missing('2026-05', 'prior')).toBeNull();
    expect(missing('2026-05', 'prior', null)).toBe('no-records');
    expect(missing('2026-05', 'average-3', null)).toBe('no-records');
    expect(missing('2026-05', 'prior', '2026-05-02')).toBe('no-records');
  });

  it('is that the period is the first of its year, for the average of the year so far', () => {
    expect(missing('2026-01', 'year-average')).toBe('first-of-year');
    expect(missing('2025-Q1', 'year-average', null)).toBe('first-of-year');
    expect(missing('2026-02', 'year-average')).toBeNull();
  });

  it('is that the period has not begun, whatever it would be compared with', () => {
    // Its own days are still to come, so any other period would look like a lot.
    for (const period of ['2026-06', '2026-Q3', '2027']) {
      for (const comparison of comparisonsFor('month')) {
        if (comparison === 'none') continue;
        expect(missing(period, comparison), `${period}, ${comparison}`).toBe('not-begun');
      }
    }
    expect(missing('2026-Q2', 'prior')).toBeNull();
  });
});

it('names the period of each span', () => {
  const found = comparePeriod('2026-Q1', 'average-3', '2026-02-01', '2000-01-01').spans;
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
  // Rounded once, to the tenth of a percent that is shown.
  expect(changeFrom(2, 3)).toEqual({ amount: -1, share: -3330 });
  expect(changeFrom(192_447, 100_000)).toEqual({ amount: 92_447, share: 9240 });
  expect(changeFrom(7355, 10_000)).toEqual({ amount: -2645, share: -2650 });
  // Nothing, or more money back than spent, is no base for a share.
  expect(changeFrom(300, 0)).toEqual({ amount: 300, share: null });
  expect(changeFrom(300, -100)).toEqual({ amount: 400, share: null });
  expect(changeFrom(300, null)).toBeNull();
  // Records of a part of the other period are no base either.
  expect(changeFrom(600, 400, { isPartly: true })).toEqual({ amount: 200, share: null });
});

describe('the dates of a filter', () => {
  const recent = (count: number, unit: 'month' | 'quarter' | 'year'): DateRangeSpec => ({
    kind: 'recent',
    count,
    unit,
  });
  const fixed = (from: string, to: string): DateRangeSpec => ({ kind: 'fixed', from, to });
  const text = (range: { from: string | null; to: string } | null) =>
    range && `${range.from}..${range.to}`;

  it('are compared as a month, quarter or year is, on every day of three years', () => {
    const since = '2027-02-10';
    for (let day = Date.UTC(2027, 0, 1); day < Date.UTC(2030, 0, 1); day += 86_400_000) {
      const on = new Date(day).toISOString().slice(0, 10);
      const quarter = `${on.slice(0, 4)}-Q${Math.ceil(Number(on.slice(5, 7)) / 3)}`;
      for (const [period, unit] of [
        [on.slice(0, 7), 'month'],
        [quarter, 'quarter'],
        [on.slice(0, 4), 'year'],
      ] as const) {
        for (const comparison of ['prior', 'last-year'] as const) {
          for (const [spec, key] of [
            [recent(1, unit), period],
            [{ kind: 'last-full', count: 1, unit }, addPeriods(period, -1)],
          ] as const) {
            const expected = comparePeriod(key, comparison, on, since);
            const [span] = expected.spans;
            expect(compareRange(spec, comparison, on, since)).toEqual({
              range: currentSpan(key, on),
              cutFrom: null,
              other: span ? { from: span.from, to: span.to } : null,
              missing: expected.missing,
              partlySince: expected.partlySince,
            });
          }
        }
      }
    }
  });

  it.each<[string, DateRangeSpec, string, string, string]>([
    [
      'several months, the last by days',
      recent(3, 'month'),
      '2026-03-01..2026-05-17',
      '2025-12-01..2026-02-17',
      '2025-03-01..2025-05-17',
    ],
    [
      'a finished month',
      fixed('2026-03-01', '2026-03-31'),
      '2026-03-01..2026-03-31',
      '2026-02-01..2026-02-28',
      '2025-03-01..2025-03-31',
    ],
    [
      'half a month that is over',
      fixed('2026-03-01', '2026-03-15'),
      '2026-03-01..2026-03-15',
      '2026-02-01..2026-02-15',
      '2025-03-01..2025-03-15',
    ],
    [
      'a year in progress, by its dates',
      fixed('2026-01-01', '2026-12-31'),
      '2026-01-01..2026-05-17',
      '2025-01-01..2025-05-17',
      '2025-01-01..2025-05-17',
    ],
    [
      'any days',
      fixed('2026-04-05', '2026-04-14'),
      '2026-04-05..2026-04-14',
      '2026-03-26..2026-04-04',
      '2025-04-05..2025-04-14',
    ],
    [
      'any days, in progress',
      fixed('2026-05-15', '2026-05-24'),
      '2026-05-15..2026-05-17',
      '2026-05-05..2026-05-07',
      '2025-05-15..2025-05-17',
    ],
    [
      'since a day',
      { kind: 'since', from: '2026-05-10' },
      '2026-05-10..2026-05-17',
      '2026-05-02..2026-05-09',
      '2025-05-10..2025-05-17',
    ],
  ])('have a prior range and one a year before: %s', (_, spec, range, prior, lastYear) => {
    const on = '2026-05-17';
    expect(text(rangesToCompare(spec, 'prior', on).range)).toBe(range);
    expect(text(rangesToCompare(spec, 'prior', on).other)).toBe(prior);
    expect(text(rangesToCompare(spec, 'last-year', on).other)).toBe(lastYear);
  });

  it.each([
    // A shorter month before it is taken whole.
    ['2026-03-01..2026-03-31', '2026-02-01..2026-02-28'],
    ['2028-03-01..2028-03-31', '2028-02-01..2028-02-29'],
    ['2026-03-01..2026-03-30', '2026-02-01..2026-02-28'],
    ['2028-03-01..2028-03-29', '2028-02-01..2028-02-29'],
    ['2026-03-01..2026-03-28', '2026-02-01..2026-02-28'],
    ['2026-05-01..2026-05-31', '2026-04-01..2026-04-30'],
    // Of a longer one, or one as long, the same days.
    ['2026-01-01..2026-01-30', '2025-12-01..2025-12-30'],
    ['2026-01-01..2026-01-31', '2025-12-01..2025-12-31'],
    ['2028-02-01..2028-02-28', '2028-01-01..2028-01-28'],
  ])('go by the days of the month at its end: %s with %s', (dates, prior) => {
    const [from = '', to = ''] = dates.split('..');
    expect(text(rangesToCompare(fixed(from, to), 'prior', '2029-01-01').other)).toBe(prior);
  });

  it('say which day was asked for, when it is still to come', () => {
    const cut = (spec: DateRangeSpec, comparison: RangeComparison = 'prior') =>
      rangesToCompare(spec, comparison, '2026-05-17').cutFrom;
    expect(cut(fixed('2026-05-01', '2026-05-31'))).toBe('2026-05-31');
    expect(cut(fixed('2026-05-01', '2026-05-18'), 'last-year')).toBe('2026-05-18');
    expect(cut(fixed('2026-05-01', '2026-05-17'))).toBeNull();
    expect(cut(recent(1, 'month'))).toBeNull();
    // Dates of choice cut nothing.
    expect(cut(fixed('2026-05-01', '2026-05-31'), '2026-04-01..2026-04-30')).toBeNull();
  });

  it.each([
    ['inside this period', '2026-03-01..2026-03-31', '2026-04-01..2026-04-30', '2026-03-12'],
    ['inside the other', '2026-04-01..2026-04-30', '2026-03-01..2026-03-31', '2026-03-12'],
    ['inside both', '2026-03-01..2026-04-30', '2026-03-10..2026-03-20', '2026-03-12'],
    ['after this period', '2026-02-01..2026-02-28', '2026-03-01..2026-03-31', '2026-03-12'],
    ['on the second day', '2026-03-11..2026-03-31', '2026-04-01..2026-04-30', '2026-03-12'],
    ['on the first day', '2026-03-12..2026-03-31', '2026-04-01..2026-04-30', null],
    ['before both', '2026-04-01..2026-04-30', '2026-03-12..2026-03-31', null],
  ])('are partly covered, whichever of the two it is: records begin %s', (_, dates, other, day) => {
    const [from = '', to = ''] = dates.split('..');
    const found = compareRange(
      fixed(from, to),
      rangeComparison.parse(other),
      '2026-05-17',
      '2026-03-12',
    );
    expect([text(found.range), text(found.other), found.partlySince]).toEqual([dates, other, day]);
  });

  it('are partly covered for all time never, since it has no first day', () => {
    const april = '2026-04-01..2026-04-30';
    const found = compareRange({ kind: 'all' }, april, '2026-05-17', '2026-03-12');
    expect(found.partlySince).toBeNull();
  });

  it.each([
    ['2026-12-01..2026-12-31', '2026-11-01..2026-11-30', 'this'],
    ['2026-11-01..2026-11-30', '2026-12-01..2026-12-31', 'other'],
    ['2026-12-01..2026-12-31', '2026-12-20..2026-12-26', 'both'],
    ['2026-12-01..2026-12-25', '2026-11-01..2026-11-30', undefined],
    // These are cut to the days there have been.
    ['2026-12-01..2026-12-31', 'prior', undefined],
  ])('say which of two dates of choice is not over: %s with %s', (dates, compare, expected) => {
    const [from = '', to = ''] = dates.split('..');
    const found = compareRange(
      fixed(from, to),
      rangeComparison.parse(compare),
      '2026-12-25',
      '2020-01-01',
    );
    expect(found.inProgress).toBe(expected);
    expect(found.other).not.toBeNull();
  });

  it('are compared whole with two dates of choice, also when they are in progress or all time', () => {
    const chosen = '2024-02-03..2024-04-05';
    const other = { from: '2024-02-03', to: '2024-04-05' };
    const may = fixed('2026-05-01', '2026-05-31');
    expect(compareRange(may, chosen, '2026-05-17', '2024-03-01')).toEqual({
      range: periodRange('2026-05'),
      cutFrom: null,
      other,
      missing: null,
      partlySince: '2024-03-01',
      inProgress: 'this',
    });
    expect(compareRange(may, chosen, '2026-05-17', '2024-02-03').partlySince).toBeNull();
    expect(compareRange({ kind: 'all' }, chosen, '2026-05-17', '2020-01-01')).toMatchObject({
      range: { from: null, to: '2026-05-17' },
      other,
    });
  });

  it.each<[string, DateRangeSpec, RangeComparison, string | null, string]>([
    ['all time', { kind: 'all' }, 'prior', '2020-01-01', 'all-time'],
    ['days to come', fixed('2026-06-01', '2026-06-30'), 'last-year', '2020-01-01', 'not-begun'],
    [
      'chosen days to come',
      recent(1, 'month'),
      '2026-05-18..2026-06-20',
      '2020-01-01',
      'not-begun',
    ],
    ['no records', recent(1, 'month'), 'prior', null, 'no-records'],
    ['records that begin later', recent(1, 'month'), 'prior', '2026-04-18', 'no-records'],
    ['before the year 1', fixed('0001-01-01', '2026-01-31'), 'prior', '2020-01-01', 'no-records'],
    ['the year 1', { kind: 'since', from: '0001-03-05' }, 'last-year', '0001-01-01', 'no-records'],
  ])('can have nothing to be compared with: %s', (_, spec, comparison, since, missing) => {
    expect(compareRange(spec, comparison, '2026-05-17', since)).toMatchObject({
      other: null,
      missing,
      partlySince: null,
    });
  });

  it('name two dates in order, and nothing else', () => {
    const accepts = (value: string) => rangeComparison.safeParse(value).success;
    for (const right of [
      'prior',
      'last-year',
      '2025-01-01..2025-03-31',
      '2025-01-01..2025-01-01',
    ]) {
      expect(accepts(right), right).toBe(true);
    }
    for (const wrong of [
      '2025-03-31..2025-01-01',
      '2025-02-29..2025-03-31',
      '2025-01-01',
      '2025-01-01..',
      'x2025-01-01..2025-03-31',
      '2025-01-01..2025-03-31..2025-04-01',
      'none',
      '',
    ]) {
      expect(accepts(wrong), wrong).toBe(false);
    }
  });
});
