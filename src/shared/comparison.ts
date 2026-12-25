import {
  addPeriods,
  type DateRange,
  type PeriodUnit,
  periodOf,
  periodRange,
  sameDays,
} from './dates.ts';

/**
 * What a period is compared with. One rule holds for all of them: a finished period is compared with
 * whole periods, and one in progress on its day N with the first N days of the others. The day is
 * always given by the caller.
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

/**
 * What to compare a period with: one span, or several to take the average of. Periods that were over
 * before the records begin, on the day `since`, are left out, because nothing was kept then. A later
 * one without lines stays, and counts as zero. None are left when there is nothing to compare with.
 */
export function comparisonSpans(
  period: string,
  comparison: Comparison,
  on: string,
  since: string | null,
): ComparisonSpan[] {
  const { to } = currentSpan(period, on);
  return periodsOf(period, comparison)
    .map((key) => ({ period: key, ...sameDays(key, to, on) }))
    .filter((span) => since !== null && span.to >= since);
}

/** The average of amounts in minor units, one for each span. Null when there are none. */
export const averageOf = (amounts: readonly number[]): number | null =>
  amounts.length === 0
    ? null
    : Math.round(amounts.reduce((sum, amount) => sum + amount, 0) / amounts.length) || 0;

export interface Change {
  /** Minor units. Above zero when there is more now. */
  amount: number;
  /** Hundredths of a percent of what it is compared with. Null when that is zero or less. */
  share: number | null;
}

/** How an amount differs from the one it is compared with. Null when there is none. */
export function changeFrom(amount: number, before: number | null): Change | null {
  if (before === null) return null;
  const change = amount - before;
  return { amount: change, share: before > 0 ? Math.round((change * 10_000) / before) : null };
}
