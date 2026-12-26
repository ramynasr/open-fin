import { z } from 'zod';
import { type AlignedGroup, alignGroups, emptyFigure } from './aligned-groups.ts';
import {
  averageOf,
  comparePeriod,
  comparisons,
  currentSpan,
  isInProgress,
  type PeriodComparison,
} from './comparison.ts';
import {
  addPeriods,
  type DateRange,
  daysInRange,
  periodOf,
  periodRange,
  periodUnit,
} from './dates.ts';
import type { LedgerLine } from './ledger.ts';
import { type Currency, leadingFirst } from './money.ts';
import {
  buildReport,
  type CurrencyReport,
  type Figure,
  type Report,
  type ReportConfig,
  type ReportGroup,
  type ReportRecords,
  reportLines,
} from './reports.ts';

export const spendingGroupings = ['category', 'payee', 'tag'] as const;

export const spendingUnits = ['month', 'quarter', 'year'] as const;

/** `GET /api/spending`, together with the shared filter. The period takes the place of its dates. */
export const spendingQuery = z.object({
  /** A month, quarter or year. Not before 1900, because the periods before it are looked at too. */
  period: z
    .string()
    .regex(/^(19|2\d)\d{2}(-Q[1-4]|-(0[1-9]|1[0-2]))?$/, 'Expected a period')
    .optional(),
  /** Without a `period`: how long the current one is to be. */
  per: z.enum(spendingUnits).optional(),
  by: z.enum(spendingGroupings).default('category'),
  compare: z.enum(comparisons).default('prior'),
});
export type SpendingRequest = z.infer<typeof spendingQuery>;
export type SpendingQuery = SpendingRequest & { period: string };

/** The period a request is about on the day `on`: the current one without any, or before it begins. */
export function spendingPeriod(
  { period, per = 'month' }: Pick<SpendingRequest, 'period' | 'per'>,
  on: string,
): string {
  const current = periodOf(on, period ? periodUnit(period) : per);
  return period && period < current ? period : current;
}

export interface SpendingGroup extends ReportGroup {
  /** What it is compared with, in minor units. Null when there is nothing to compare with. */
  compared: number | null;
  children: SpendingGroup[];
}

/** Lines that need the owner's attention. */
export interface Unsettled {
  count: number;
}

export interface SpendingSection extends CurrencyReport {
  compared: number | null;
  /** Also those with nothing in this period, when the comparison has them. They come last. */
  groups: SpendingGroup[];
  /**
   * What was spent up to and including each day, counted from the first. This period stops today;
   * the comparison goes on. At the day reached both are the figures of the section.
   */
  running: { current: (number | null)[]; compared: number[] | null };
  uncategorised: Unsettled;
  unreviewed: Unsettled;
}

export interface Spending {
  /** That of `spendingPeriod`. */
  period: string;
  /** The day it is to the server. */
  today: string;
  /** Up to today while the period is in progress. */
  range: DateRange;
  isInProgress: boolean;
  /** What it is compared with, or why there is nothing. */
  comparison: PeriodComparison;
  /** The day the records begin. Null without any. */
  since: string | null;
  /**
   * The spending report of the period, with a section for each currency in any of the reports. Those
   * with something in the period come first.
   */
  current: Omit<Report, 'currencies'> & { currencies: SpendingSection[] };
  /** The income report of the period. See `incomeConfig`. */
  income: Report;
  /** The spending report of the last twelve periods, of which this is the last. */
  history: Report;
}

export const shownPeriods = 12;

export function historyRange(period: string, on: string): DateRange {
  const { from } = periodRange(addPeriods(period, 1 - shownPeriods));
  return { from, to: currentSpan(period, on).to };
}

/** How the page asks for its reports: by top category, with refunds taken off their group. */
export const spendingConfig = ({
  period,
  by,
}: Pick<SpendingQuery, 'period' | 'by'>): ReportConfig => ({
  type: 'spending',
  by,
  level: 1,
  bucket: periodUnit(period),
  refunds: 'net',
});

/**
 * How it asks for the income beside it: in the same groups, but by the categories under the top one,
 * because all income is often under a single one.
 */
export const incomeConfig = (query: Pick<SpendingQuery, 'period' | 'by'>): ReportConfig => ({
  ...spendingConfig(query),
  type: 'income',
  level: 2,
});

/** The dates of all the lines that `buildSpending` needs, so that one read is enough. */
export function spendingRange(
  request: SpendingRequest,
  on: string,
  since: string | null,
): DateRange {
  const { compare } = request;
  const period = spendingPeriod(request, on);
  const range = historyRange(period, on);
  const earliest = comparePeriod(period, compare, on, since).spans.at(-1);
  return earliest && earliest.from < range.from ? { ...range, from: earliest.from } : range;
}

/**
 * Puts beside each group what it is compared with: the average over the same group in `before`. With
 * `isShared` false no group has a share, as of a total that is zero or less.
 */
export const compareGroups = (
  now: ReportGroup[],
  before: ReportGroup[][],
  isShared?: boolean,
): SpendingGroup[] => alignGroups(now, before, 1, isShared).map(withAverage);

const withAverage = ({ others, ...group }: AlignedGroup): SpendingGroup => ({
  ...group,
  compared: averageOf(others.map((figure) => figure?.amount ?? 0)),
  children: group.children.map(withAverage),
});

const nothing = emptyFigure();

/**
 * Everything the spending page shows of a period, from one read of `spendingRange` with scope
 * `reports`. `on` is today, and `since` the day the records begin.
 */
export function buildSpending(
  lines: readonly LedgerLine[],
  request: SpendingRequest,
  records: ReportRecords,
  { on, since }: { on: string; since: string | null },
): Spending {
  const query = { ...request, period: spendingPeriod(request, on) };
  const { period, compare } = query;
  const config = spendingConfig(query);
  const range = currentSpan(period, on);
  const comparison = comparePeriod(period, compare, on, since);
  const { spans } = comparison;
  const current = buildReport(lines, config, records, range);
  const history = buildReport(lines, config, records, historyRange(period, on));
  const income = buildReport(lines, incomeConfig(query), records, range);
  const before = spans.map((span) => buildReport(lines, config, records, span));

  // By account, which are few, because only the totals of the days are used.
  const daily = (dates: DateRange) =>
    buildReport(lines, { ...config, by: 'account', bucket: 'day' }, records, dates);
  const daysNow = daily(range);
  const daysBefore = spans.map((span) => daily(periodRange(span.period)));

  const sectionOf = (report: Pick<Report, 'currencies'>, currency: Currency) =>
    report.currencies.find((section) => section.currency === currency);
  // The months before count as a whole: a line in the rest of the oldest one is in no other report.
  const isIn = (currency: Currency) =>
    [history, income, ...before, ...daysBefore].some((report) => sectionOf(report, currency));
  const hasFigure = (figures: Figure[] = []) => figures.some(({ amount }) => amount !== 0);
  // The page draws the days and the groups of the period, so either is something to begin with.
  const isShown = (currency: Currency) =>
    hasFigure(sectionOf(daysNow, currency)?.periods) ||
    hasFigure(sectionOf(current, currency)?.groups);
  const present = leadingFirst(isShown, records.defaultCurrency).filter(isIn);
  const lead = present.find(isShown) ?? null;

  return {
    period,
    today: on,
    range,
    isInProgress: isInProgress(period, on),
    comparison,
    since,
    income,
    history,
    current: {
      ...current,
      leads: { income: null, spending: lead, amount: lead },
      currencies: present.map((currency): SpendingSection => {
        const section = sectionOf(current, currency);
        const others = before.map((report) => sectionOf(report, currency));
        const unsettled = (found: LedgerLine[]): Unsettled => ({ count: found.length });
        const own = reportLines(lines, config, records, { currency }, range);
        const runningOf = (report: Report<'day'>) => {
          let sum = 0;
          // Without a section nothing was spent on any of the days.
          const days = sectionOf(report, currency)?.periods ?? report.periods.map(() => nothing);
          return days.map(({ amount }) => (sum += amount));
        };
        return {
          currency,
          total: section?.total ?? nothing,
          periods: section?.periods ?? [nothing],
          groups: compareGroups(
            section?.groups ?? [],
            others.map((other) => other?.groups ?? []),
            (section?.total.amount ?? 0) > 0,
          ),
          compared: averageOf(others.map((other) => other?.total.amount ?? 0)),
          running: runningTotals(period, runningOf(daysNow), daysBefore.map(runningOf)),
          uncategorised: unsettled(own.filter(({ categoryId }) => categoryId === null)),
          unreviewed: unsettled(own.filter(({ reviewed }) => !reviewed)),
        };
      }),
    },
  };
}

/** Both lines, as long as the longest period in them. A shorter one stays where it ended. */
function runningTotals(
  period: string,
  now: number[],
  before: number[][],
): SpendingSection['running'] {
  const length = Math.max(daysInRange(periodRange(period)), ...before.map((days) => days.length));
  const days = Array.from({ length }, (_, index) => index);
  return {
    current: days.map((day) => now[day] ?? null),
    compared:
      before.length === 0
        ? null
        : days.map((day) => averageOf(before.map((sums) => sums[day] ?? sums.at(-1) ?? 0)) ?? 0),
  };
}
