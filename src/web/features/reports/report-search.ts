import {
  chosenDates,
  compareQuery,
  type RangeComparison,
  rangeComparison,
} from '@/shared/comparison';
import { type DateRangeSpec, periodOf, resolveRange } from '@/shared/dates';
import { type Filter, filterFromParams, filterSearch, filterToParams } from '@/shared/filters';
import { idSchema } from '@/shared/ids';
import { type Currency, currencies } from '@/shared/money';
import type { Reference } from '@/shared/reference';
import {
  type CurrencyReport,
  type Drill,
  drillQuery,
  periodEnds,
  type Report,
  type ReportGroup,
  refundPolicies,
  reportBuckets,
  reportGroupings,
  reportParts,
  reportQuery,
  reportTypes,
} from '@/shared/reports';
import {
  type ChartKind,
  chartKinds,
  reportViews,
  type SavedReportConfig,
} from '@/shared/saved-reports';
import { describeRange, formatDate, formatMonth } from '@/web/lib/date-text';
import { filterChips, withoutFilter } from '@/web/lib/filter-chips';
import { ownSearch } from '@/web/lib/search-params';
import { today } from '@/web/lib/today';

const { level } = reportQuery.shape;
const { period, group } = drillQuery.shape;
const ownParams = ownSearch({
  type: reportTypes,
  by: reportGroupings,
  level: (text) => level.safeParse(text).success,
  bucket: reportBuckets,
  refunds: refundPolicies,
  excluded: ['show'],
  chart: chartKinds,
  view: reportViews,
  compare: (text) => rangeComparison.safeParse(text).success,
  /** The saved report this was opened from. */
  saved: (text) => idSchema.safeParse(text).success,
  // The figure whose lines are open beside the report.
  currency: currencies,
  period: (text) => period.safeParse(text).success,
  part: reportParts,
  group: (text) => group.safeParse(text).success,
  /** The figure is that of the dates compared with. */
  of: ['other'],
});

/** For the route: everything about a report is in the URL, so that a link or a reload shows it again. */
export const reportSearch = (search: Record<string, unknown>) => ({
  ...filterSearch(search),
  ...ownParams(search),
});
export type ReportSearch = ReturnType<typeof reportSearch>;

/** Takes the open figure out of the URL. */
export const noDrill = {
  currency: undefined,
  period: undefined,
  part: undefined,
  group: undefined,
  of: undefined,
};

const lastMonth: DateRangeSpec = { kind: 'last-full', count: 1, unit: 'month' };
const lastYear: DateRangeSpec = { kind: 'recent', count: 12, unit: 'month' };

/** The day it was to the server when it made a report. Until there is one, the day it is there now. */
export const dayOf = (report: Pick<Report, 'today'> | undefined): string =>
  report?.today ?? today();

/** What to ask the server for. */
export function readRequest(search: ReportSearch) {
  const config = reportQuery.parse(search);
  const { compare } = compareQuery.parse(search);
  // Net income always is a table of periods, with a row for each.
  const view = config.type === 'net' ? 'totals' : (search.view ?? 'totals');
  const isOverTime = config.type === 'net' || view === 'matrix';
  const filter: Filter & { dates: DateRangeSpec } = {
    dates: isOverTime ? lastYear : lastMonth,
    ...filterFromParams(search),
  };
  return { config, filter, view, compare };
}

/** What the search params ask for on the day `today`, with the defaults filled in. See `dayOf`. */
export function readSearch(search: ReportSearch, today: string) {
  const { config, filter, view, compare } = readRequest(search);
  const { from, to } = resolveRange(filter.dates, today);
  const isOneMonth = from !== null && periodOf(from, 'month') === periodOf(to, 'month');
  const charts = chartKinds.filter(
    // Tags overlap, so they are no shares of a whole.
    (kind) => (kind !== 'donut' || config.by !== 'tag') && (kind !== 'time' || !isOneMonth),
  );
  const chart =
    charts.find((kind) => kind === search.chart) ?? (isOneMonth ? 'bars' : ('time' as ChartKind));
  const isOther = search.of === 'other';
  const drill = search.currency && (compare || !isOther) ? drillQuery.parse(search) : null;
  /** For saving it. The dates are a rule, and the chart is only named when the owner chose one. */
  const saved: SavedReportConfig = { ...config, view, chart: search.chart, compare, filter };
  return {
    ...{ config, filter, view, charts, chart, compare, isOneMonth, saved },
    ...{ drill, isOther, today },
  };
}

/**
 * The filter for the lines of a figure in a report that compares. Its dates are those that the server
 * counted: worked out again here, on another day or in another time zone, they could be others. Null
 * when the report has no such dates.
 */
export function drillFilter(filter: Filter, report: Report, isOther: boolean): Filter | null {
  const range = isOther ? report.comparison?.other : report.range;
  if (!range) return null;
  const { from, to } = range;
  // All time has no first day to name. The server counts it up to its own today both times.
  return from && to ? { ...filter, dates: { kind: 'fixed', from, to } } : filter;
}

export type ReportState = ReturnType<typeof readSearch>;

/** The search params that show a saved report. */
export const searchFor = (
  { filter, level, ...config }: SavedReportConfig,
  id?: string,
): ReportSearch =>
  reportSearch({ ...filterToParams(filter), ...config, level: `${level}`, saved: id });

/** Whether two reports have the same settings, whatever the order of the ids in their filters. */
export const isSameReport = (a: SavedReportConfig, b: SavedReportConfig) =>
  JSON.stringify(searchFor(a)) === JSON.stringify(searchFor(b));

/** What a comparison is called in a choice, a chart and a table. */
export const compareLabels = {
  prior: 'Prior period',
  'last-year': 'Same period last year',
  chosen: 'Other dates',
} as const;
export const compareLabel = (compare: RangeComparison) =>
  compare === 'prior' || compare === 'last-year' ? compareLabels[compare] : compareLabels.chosen;

/** For the middle of a sentence. The rest may hold names of months. */
export const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** For example "Spending by category, per month". With a comparison there are no periods. */
export function describeReport({
  type,
  by,
  bucket,
  view,
  compare,
}: Pick<SavedReportConfig, 'type' | 'by' | 'bucket' | 'view' | 'compare'>): string {
  if (compare) {
    const dates = chosenDates(compare);
    const other = dates
      ? describeRange({ kind: 'fixed', ...dates })
      : `the ${compareLabel(compare).toLowerCase()}`;
    const what = describeReport({ type, by, bucket, view: 'totals' });
    return `${type === 'net' ? typeLabels.net : what}, compared with ${other}`;
  }
  if (type === 'net') return `${typeLabels.net}, per ${bucket}`;
  const what = `${typeLabels[type]} by ${groupingLabels[by].toLowerCase()}`;
  return view === 'matrix' ? `${what}, per ${bucket}` : what;
}

/** The first and last day a report covers. */
export const datesOf = ({ range: { from, to }, ...report }: Pick<Report, 'range' | 'today'>) =>
  `${from ? formatDate(from) : 'the first line'} to ${formatDate(to ?? dayOf(report))}`;

/** What a report is narrowed to besides its dates, for paper, where the filter bar is not. */
export function describeFilter(
  filter: Filter,
  reference: Reference | undefined,
  isHidden: boolean,
): string {
  const chips = filterChips(withoutFilter(filter, 'date'), reference, isHidden);
  return chips.length > 0 ? chips.map(({ label }) => label).join('. ') : 'No filters';
}

/**
 * Whether the groups are shares of a whole. By tag they overlap. A group below zero, with more money
 * back than spent, has no share, and without it the others would add up to more than the total.
 */
export const canBeDonut = ({ by, currencies }: Report) =>
  by !== 'tag' && currencies.every(({ groups }) => groups.every(({ amount }) => amount >= 0));

/** "Mar 2026", "Q1 2026" or "2026" */
export function periodLabel(key: string): string {
  const [year, part] = key.split('-');
  if (!part) return key;
  if (part.startsWith('Q')) return `${part} ${year}`;
  return formatMonth(key).replace(/^(\w{3})\w*/, '$1');
}

/** One period, or the first and last of several: "Jan 2026 to Mar 2026". */
export function spanLabel(period: string): string {
  const [first, last] = periodEnds(period);
  return first === last ? periodLabel(first) : `${periodLabel(first)} to ${periodLabel(last)}`;
}

export const currencyNames: Record<Currency, string> = {
  CAD: 'Canadian dollars',
  USD: 'US dollars',
};
export const typeLabels = { spending: 'Spending', income: 'Income', net: 'Net income' } as const;
export const partLabels = { spending: 'Spending', income: 'Income', refunds: 'Refunds' } as const;
export const groupingLabels = {
  category: 'Category',
  payee: 'Payee',
  tag: 'Tag',
  account: 'Account',
} as const;

/** The group with a key, wherever it is in the tree. */
export function findGroup(groups: readonly ReportGroup[], key: string): ReportGroup | undefined {
  for (const group of groups) {
    const found = group.key === key ? group : findGroup(group.children, key);
    if (found) return found;
  }
  return undefined;
}

/** What the open figure is of. Until the report is there, only the type is known. */
export function drillTitle(
  { currency, group, part }: Drill,
  report: Report | undefined,
  type: string,
) {
  const what = part ? partLabels[part] : type;
  if (!group) return what;
  if (group.except) return `${what}: everything else`;
  const section: CurrencyReport | undefined = report?.currencies.find(
    (other) => other.currency === currency,
  );
  const names = group.keys.map((key) => findGroup(section?.groups ?? [], key)?.name);
  const known = names.filter((name) => name !== undefined);
  return known.length > 0 ? `${what}: ${known.join(', ')}` : what;
}
