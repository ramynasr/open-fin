import {
  addPeriods,
  type DateRange,
  type PeriodUnit,
  periodOf,
  periodRange,
  sameDays,
} from './dates.ts';
import { shareOf } from './rounding.ts';

/**
 * What a period is compared with. One rule holds for all of them: a finished period is compared with
 * whole periods, and one in progress on its day N with the first N days of the others. The day is
 * always given by the caller. An average takes only periods that the records cover from their first day.
 */
export const comparisons = [
  'prior',
  'last-year',
  /** The average of the periods before this one in the same year. */
  'year-average',
  'average-3',
  'average-6',
  'average-12',
  'none',
] as const;
export type Comparison = (typeof comparisons)[number];

/** For a year, last year is the prior period, and no other period is in the same year. */
export const comparisonsFor = (unit: PeriodUnit): Comparison[] =>
  comparisons.filter(
    (comparison) => unit !== 'year' || !['last-year', 'year-average'].includes(comparison),
  );

export const isInProgress = (period: string, on: string): boolean => {
  const { from, to } = periodRange(period);
  return on >= from && on <= to;
};

/** The dates of a period, up to the day `on` while it is in progress. */
export function currentSpan(period: string, on: string): DateRange {
  const { from, to } = periodRange(period);
  return { from, to: isInProgress(period, on) ? on : to };
}

/** The part of another period that is compared. */
export interface ComparisonSpan extends DateRange {
  period: string;
}

/** The keys of the periods a comparison looks at, latest first. */
function periodsOf(period: string, comparison: Comparison): string[] {
  const back = (count: number) =>
    Array.from({ length: count }, (_, index) => addPeriods(period, -index - 1));
  const year = periodOf(period, 'year');
  switch (comparison) {
    case 'none':
      return [];
    case 'prior':
      return back(1);
    case 'last-year':
      return [`${addPeriods(year, -1)}${period.slice(4)}`];
    case 'year-average':
      return back(12).filter((key) => period !== year && periodOf(key, 'year') === year);
    default:
      return back(Number(comparison.slice('average-'.length)));
  }
}

/** What to compare a period with, and what the owner has to know about it. */
export interface PeriodComparison {
  /** One, or several to take the average of, latest first. */
  spans: ComparisonSpan[];
  /**
   * The day the records begin, when that is inside the one period compared with. Show both amounts and
   * their difference then, but no percentage, and say from which day there are records.
   */
  partlySince: string | null;
  /** Why there are no spans. Null when there are, or when none were asked for. */
  missing: 'not-begun' | 'first-of-year' | 'no-records' | null;
}

/**
 * What to compare a period with on the day `on`, when the records begin on the day `since`.
 *
 * - An average leaves out periods that the records do not cover from their first day. A later one
 *   without lines stays, and counts as zero.
 * - A single other period is left out only when it was over before the records begin.
 * - A period that has not begun is compared with nothing.
 */
export function comparePeriod(
  period: string,
  comparison: Comparison,
  on: string,
  since: string | null,
): PeriodComparison {
  const nothing = (missing: PeriodComparison['missing']) => ({
    spans: [],
    partlySince: null,
    missing,
  });
  if (comparison === 'none') return nothing(null);
  if (periodRange(period).from > on) return nothing('not-begun');
  const periods = periodsOf(period, comparison);
  if (periods.length === 0) return nothing('first-of-year');

  const { to } = currentSpan(period, on);
  const isAverage = comparison !== 'prior' && comparison !== 'last-year';
  const spans = periods
    .map((key) => ({ period: key, ...sameDays(key, to, on) }))
    .filter((span) => since !== null && since <= (isAverage ? span.from : span.to));
  const [first] = spans;
  if (!first) return nothing('no-records');
  return { spans, partlySince: since && since > first.from ? since : null, missing: null };
}

/** The average of amounts in minor units, one for each span. Null when there are none. */
export const averageOf = (amounts: readonly number[]): number | null =>
  amounts.length === 0
    ? null
    : Math.round(amounts.reduce((sum, amount) => sum + amount, 0) / amounts.length) || 0;

export interface Change {
  /** Minor units. Above zero when there is more now. */
  amount: number;
  /**
   * What it is of the other amount, as `shareOf` gives it. Null when that is zero or less, or has records
   * of only a part of its days.
   */
  share: number | null;
}

/**
 * How an amount differs from the one it is compared with. Null when there is none. Set `isPartly` when
 * `partlySince` of the comparison is.
 */
export function changeFrom(
  amount: number,
  before: number | null,
  { isPartly = false }: { isPartly?: boolean } = {},
): Change | null {
  if (before === null) return null;
  const change = amount - before;
  return {
    amount: change,
    share: before > 0 && !isPartly ? shareOf(change, before) : null,
  };
}
