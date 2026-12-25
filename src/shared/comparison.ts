import { z } from 'zod';
import {
  addPeriods,
  type DateRange,
  type DateRangeSpec,
  isoDate,
  lastYearRange,
  type PeriodUnit,
  periodOf,
  periodRange,
  priorRange,
  resolveRange,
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
   * The day the records begin, when they do not cover both this period and the one compared with from
   * their first day. Show both amounts and their difference then, but no percentage, call nothing new,
   * and say from which day there are records.
   */
  partlySince: string | null;
  /** Why there are no spans. Null when there are, or when none were asked for. */
  missing: 'not-begun' | 'first-of-year' | 'no-records' | null;
}

/** `partlySince` for records that begin on the day `since`: one rule for this period and the others. */
const partlyFrom = (since: string | null, ranges: readonly { from: string | null }[]) =>
  since !== null && ranges.some(({ from }) => from !== null && since > from) ? since : null;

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

  const range = currentSpan(period, on);
  const isAverage = comparison !== 'prior' && comparison !== 'last-year';
  const spans = periods
    .map((key) => ({ period: key, ...sameDays(key, range.to, on) }))
    .filter((span) => since !== null && since <= (isAverage ? span.from : span.to));
  if (spans.length === 0) return nothing('no-records');
  return { spans, partlySince: partlyFrom(since, [range, ...spans]), missing: null };
}

const splitDates = (text: string): DateRange => {
  const [from = '', to = ''] = text.split('..');
  return { from, to };
};

/**
 * What the dates of a filter are compared with, as a URL, the API and a saved report say it. The first
 * two move along with the dates. Two dates of the owner's choice, `2025-01-01..2025-03-31`, stay.
 */
export const rangeComparison = z.union([
  z.enum(['prior', 'last-year']),
  z.templateLiteral([isoDate, '..', isoDate]).refine((text) => {
    const { from, to } = splitDates(text);
    return from <= to;
  }, 'The range ends before it starts'),
]);
export type RangeComparison = z.infer<typeof rangeComparison>;

/** The search param and part of a query that asks to compare. Left out, there is no comparison. */
export const compareQuery = z.object({ compare: rangeComparison.optional() });

/** The two dates of a comparison that names them. */
export const chosenDates = (comparison: RangeComparison): DateRange | null =>
  comparison === 'prior' || comparison === 'last-year' ? null : splitDates(comparison);

export interface ComparedRanges {
  /** The dates themselves, up to today while they are in progress. No `from` for all time. */
  range: { from: string | null; to: string };
  /** The last day that was asked for, when `range` stops before it because it is still to come. */
  cutFrom: string | null;
  /** What they are compared with. */
  other: DateRange | null;
  /**
   * Why there is no `other`. All time has nothing before it, and dates that have not begun, these or
   * those of the owner's choice, have nothing to compare.
   */
  missing: 'all-time' | 'not-begun' | 'no-records' | null;
  /**
   * Which of them is not over yet, though it is counted whole. Only dates of the owner's choice are, so
   * a smaller amount may only mean that the rest is still to come. Left out when both are over.
   */
  inProgress?: 'this' | 'other' | 'both';
}

/**
 * The dates to compare the dates of a filter with, by the same rule as `comparePeriod`: on its day N, a
 * period in progress is compared with the first N days. The periods are those of the rule. Fixed dates
 * that start on the first of a month are taken as months, the last of them maybe cut short, and
 * others as so many days. Two dates of the owner's choice are compared as they are, whole.
 */
export function rangesToCompare(
  spec: DateRangeSpec,
  comparison: RangeComparison,
  on: string,
): ComparedRanges {
  const { from, to } = resolveRange(spec, on);
  const nothing = (missing: ComparedRanges['missing']) => ({
    range: { from, to },
    cutFrom: null,
    other: null,
    missing,
  });
  if (from && from > on) return nothing('not-begun');
  const chosen = chosenDates(comparison);
  if (chosen) {
    if (chosen.from > on) return nothing('not-begun');
    const isOpen = { this: to > on, other: chosen.to > on };
    const inProgress = isOpen.this && isOpen.other ? 'both' : isOpen.this ? 'this' : 'other';
    return {
      ...nothing(null),
      other: chosen,
      ...((isOpen.this || isOpen.other) && { inProgress }),
    };
  }
  if (!from) return nothing('all-time');

  const unit = 'unit' in spec ? spec.unit : from.endsWith('-01') ? 'month' : null;
  // There is no year before the year 1.
  const [first, last] = [from, to].map((date) => Number(date.slice(0, 4))) as [number, number];
  if (first - (comparison === 'prior' ? last - first + 1 : 1) < 1) return nothing('no-records');
  return {
    range: { from, to: on < to ? on : to },
    cutFrom: on < to ? to : null,
    other: (comparison === 'prior' ? priorRange : lastYearRange)({ from, to }, unit, on),
    missing: null,
  };
}

/** `rangesToCompare` when the records begin on the day `since`. `partlySince` is that of a `PeriodComparison`. */
export function compareRange(
  spec: DateRangeSpec,
  comparison: RangeComparison,
  on: string,
  since: string | null,
): ComparedRanges & Pick<PeriodComparison, 'partlySince'> {
  const ranges = rangesToCompare(spec, comparison, on);
  const { range, other } = ranges;
  if (other && (since === null || since > other.to)) {
    return { ...ranges, other: null, missing: 'no-records', partlySince: null };
  }
  return { ...ranges, partlySince: other && partlyFrom(since, [range, other]) };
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
