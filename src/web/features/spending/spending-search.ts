import {
  type Comparison,
  comparisons,
  comparisonsFor,
  currentSpan,
  type PeriodComparison,
} from '@/shared/comparison';
import {
  type DateRange,
  type DateRangeSpec,
  daysInRange,
  type PeriodUnit,
  periodOf,
  periodRange,
  periodUnit,
} from '@/shared/dates';
import type { DetailType } from '@/shared/detail';
import { type Filter, filterFromParams, filterSearch } from '@/shared/filters';
import { currencies } from '@/shared/money';
import { type Drill, drillQuery, drillToParams } from '@/shared/reports';
import {
  historyRange,
  type Spending,
  type SpendingRequest,
  type SpendingSection,
  shownPeriods,
  spendingGroupings,
  spendingPeriod,
  spendingQuery,
  spendingUnits,
} from '@/shared/spending';
import type { DetailTarget } from '@/web/features/reports/detail-search';
import { periodLabel } from '@/web/features/reports/report-search';
import { ownSearch } from '@/web/lib/search-params';
import type { OwnParams } from '@/web/lib/url-filter';

export const views = ['bars', 'shares', 'flow', 'grid', 'list'] as const;
export type View = (typeof views)[number];

const { period } = spendingQuery.shape;
const { group } = drillQuery.shape;
const isPeriod = (text: string) => period.safeParse(text).success;
const ownParams = ownSearch({
  /** The length of the current period, which a link without `period` keeps moving with today. */
  per: spendingUnits,
  /** A period that was chosen. Its key says how long it is. */
  period: isPeriod,
  by: spendingGroupings,
  compare: comparisons,
  view: views,
  // The figure whose lines are open beside the page.
  currency: currencies,
  /** Set when the figure is of income and not of spending. */
  part: ['income'],
  /** One of the last twelve periods. Without it, the period of the page. */
  bar: isPeriod,
  group: (text) => group.safeParse(text).success,
  /** Everything up to and including this day of the period. */
  until: (text) => /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text)),
});

export const spendingSearch = (search: Record<string, unknown>) => ({
  ...filterSearch(search),
  // The period stands for the dates.
  date: undefined,
  ...ownParams(search),
});
export type SpendingSearch = ReturnType<typeof spendingSearch>;

/** Takes the open figure out of the URL. */
export const nothingOpen: OwnParams = {
  currency: undefined,
  part: undefined,
  bar: undefined,
  group: undefined,
  until: undefined,
};

/** The search params for a period that was chosen. It stays, also when it is the current one. */
export const periodParams = (period: string): OwnParams => ({ per: undefined, period });
/** Those for whichever period is the current one, which move with today. */
export const currentParams = (unit: PeriodUnit): OwnParams => ({
  per: unit === 'month' ? undefined : unit,
  period: undefined,
});

/** The period of another length to show in the place of this one: the last that it reaches. */
export const samePlace = (key: string, unit: PeriodUnit, on: string): string =>
  periodOf(currentSpan(key, on).to, unit);

/** What to ask the server for. It names a period only when one was chosen. */
export function readRequest(search: SpendingSearch) {
  const { period, per = 'month', by = 'category', compare = 'prior' } = search;
  const unit = period ? periodUnit(period) : per;
  const request: SpendingRequest = {
    ...(period ? { period } : per !== 'month' && { per }),
    by,
    // Another length of period may not have it.
    compare: comparisonsFor(unit).includes(compare) ? compare : 'prior',
  };
  return { request, unit, filter: filterFromParams(search) };
}

/** What the search params ask for on the day `on`, which is the `today` of the answer once there is one. */
export function readSearch(search: SpendingSearch, on: string) {
  const { request, unit, filter } = readRequest(search);
  const query = { ...request, period: spendingPeriod(request, on) };
  return {
    ...{ query, unit, filter },
    isChosen: search.period !== undefined,
    view: search.view ?? 'bars',
    open: readOpen(search, query, on),
  };
}

export type SpendingState = ReturnType<typeof readSearch>;

/** The figure whose lines are open, and the filter with the dates that go with it. */
function readOpen(search: SpendingSearch, { period }: { period: string }, on: string) {
  const { currency, part, bar, group: text, until } = search;
  if (!currency) return null;
  const { from, to } = currentSpan(period, on);
  // An old link can name a day outside the period.
  const day = until && until >= from && until <= to ? until : null;
  const drill: Drill = drillQuery.parse({
    currency,
    part,
    period: day ? undefined : (bar ?? period),
    group: text,
  });
  return { drill, dates: day ? { from, to: day } : historyRange(period, on) };
}
export type OpenFigure = NonNullable<ReturnType<typeof readOpen>>;

/** Search params that open the lines behind a figure. */
export const openFigure = ({ period, ...drill }: Drill, until?: string): OwnParams => ({
  ...nothingOpen,
  ...drillToParams(drill),
  bar: period,
  until,
});

/**
 * What pressing a group opens: the page of that category, payee or tag, over the same period, or over
 * all twelve that the page shows. Dates that end today stay a rule, so that a link to them moves on.
 * The `type` is that of a source of income.
 */
export function groupTarget(
  {
    query: { by, period },
    unit,
    filter,
  }: Pick<SpendingState, 'unit' | 'filter'> & {
    query: Pick<SpendingState['query'], 'by' | 'period'>;
  },
  key: string,
  on: string,
  { type = 'spending', isAllPeriods }: { type?: DetailType; isAllPeriods?: boolean } = {},
): DetailTarget {
  const isCurrent = period === periodOf(on, unit);
  const dates: DateRangeSpec = isCurrent
    ? { kind: 'recent', count: isAllPeriods ? shownPeriods : 1, unit }
    : { kind: 'fixed', ...(isAllPeriods ? historyRange(period, on) : periodRange(period)) };
  return { by, key, type, filter: { ...filter, dates } };
}

export const withDates = (filter: Filter, { from, to }: DateRange): Filter => ({
  ...filter,
  dates: { kind: 'fixed', from, to },
});

const days = new Intl.DateTimeFormat('en-CA', { dateStyle: 'medium', timeZone: 'UTC' });

/** "May 2026" for a whole period, and "May 1 – 17, 2026" for a part of one. */
export function spanLabel(period: string, { from, to }: DateRange): string {
  if (to === periodRange(period).to) return periodLabel(period);
  return from === to
    ? days.format(new Date(from))
    : days.formatRange(new Date(from), new Date(to)).replaceAll(/\s*–\s*/g, ' – ');
}

const averageCount = (compare: Comparison) => Number(/^average-(\d+)$/.exec(compare)?.[1] ?? 0);

/** The name of a comparison in the choice, the chart and the table. */
export function compareLabel(compare: Comparison, unit: PeriodUnit): string {
  switch (compare) {
    case 'prior':
      return `Prior ${unit}`;
    case 'last-year':
      return `Same ${unit} last year`;
    case 'year-average':
      return 'Year-to-date average';
    case 'none':
      return 'Nothing';
    default:
      return `Average of ${averageCount(compare)} ${unit}s`;
  }
}

/**
 * Which dates a comparison stands for, for example "Apr 1 – 17, 2026", or "3 months, Feb 2026 to
 * Apr 2026, days 1 to 17". An average can have fewer periods than its name says.
 */
export function comparedDates(
  compare: Comparison,
  unit: PeriodUnit,
  { range, isInProgress, comparison }: Pick<Spending, 'range' | 'isInProgress' | 'comparison'>,
): string {
  const { spans } = comparison;
  const [latest, earliest] = [spans[0], spans.at(-1)];
  if (!latest || !earliest) return '';
  if (compare === 'prior' || compare === 'last-year') return spanLabel(latest.period, latest);
  const names = [...new Set([earliest, latest].map(({ period }) => periodLabel(period)))];
  return [
    ...(spans.length === averageCount(compare)
      ? []
      : [`${spans.length} ${unit}${spans.length === 1 ? '' : 's'}`]),
    names.join(' to '),
    ...(isInProgress ? [`days 1 to ${daysInRange(range)}`] : []),
  ].join(', ');
}

/** Why a comparison has no amount. */
export function missingText(
  { missing }: PeriodComparison,
  compare: Comparison,
  unit: PeriodUnit,
): string {
  if (missing === 'first-of-year') return `This is the first ${unit} of its year`;
  if (missing === 'not-begun') return `This ${unit} has not begun`;
  return compare === 'prior' || compare === 'last-year'
    ? 'There are no records from those days'
    : `The records cover none of these ${unit}s in full`;
}

/** Leaves out currencies in which nothing was spent. They have only income, and only the flow shows it. */
export function withoutIncomeAlone(spending: Spending): Spending {
  const { current, history } = spending;
  const isSpentIn = ({ currency, groups, running }: SpendingSection) =>
    groups.length > 0 ||
    history.currencies.some((section) => section.currency === currency) ||
    // In the rest of a month before, which only the line of the comparison has.
    running.compared?.some((amount) => amount !== 0);
  return { ...spending, current: { ...current, currencies: current.currencies.filter(isSpentIn) } };
}
