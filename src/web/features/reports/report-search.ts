import { type DateRangeSpec, periodOf, resolveRange, today } from '@/shared/dates';
import { type Filter, filterFromParams, filterSearch } from '@/shared/filters';
import { currencies } from '@/shared/money';
import {
  type CurrencyReport,
  type Drill,
  drillQuery,
  type Report,
  type ReportConfig,
  type ReportGroup,
  refundPolicies,
  reportBuckets,
  reportGroupings,
  reportParts,
  reportQuery,
  reportTypes,
} from '@/shared/reports';
import { formatMonth } from '@/web/lib/date-text';
import { ownSearch } from '@/web/lib/search-params';

export const chartKinds = ['bars', 'donut', 'time'] as const;
export type ChartKind = (typeof chartKinds)[number];

const { level } = reportQuery.shape;
const { period, group } = drillQuery.shape;
const ownParams = ownSearch({
  type: reportTypes,
  by: reportGroupings,
  level: (text) => level.safeParse(text).success,
  bucket: reportBuckets,
  refunds: refundPolicies,
  chart: chartKinds,
  // The figure whose lines are open beside the report.
  currency: currencies,
  period: (text) => period.safeParse(text).success,
  part: reportParts,
  group: (text) => group.safeParse(text).success,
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
};

const defaultDates: Record<ReportConfig['type'], DateRangeSpec> = {
  spending: { kind: 'last-full', count: 1, unit: 'month' },
  income: { kind: 'last-full', count: 1, unit: 'month' },
  net: { kind: 'recent', count: 12, unit: 'month' },
};

/** What the search params ask for, with the defaults filled in. */
export function readSearch(search: ReportSearch) {
  const config = reportQuery.parse(search);
  const filter: Filter & { dates: DateRangeSpec } = {
    dates: defaultDates[config.type],
    ...filterFromParams(search),
  };
  const { from, to } = resolveRange(filter.dates, today());
  const isOneMonth = from !== null && periodOf(from, 'month') === periodOf(to, 'month');
  const charts = chartKinds.filter(
    // Tags overlap, so they are no shares of a whole.
    (kind) => (kind !== 'donut' || config.by !== 'tag') && (kind !== 'time' || !isOneMonth),
  );
  const chart =
    charts.find((kind) => kind === search.chart) ?? (isOneMonth ? 'bars' : ('time' as ChartKind));
  const drill = search.currency ? drillQuery.parse(search) : null;
  return { config, filter, charts, chart, drill, isOneMonth };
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
