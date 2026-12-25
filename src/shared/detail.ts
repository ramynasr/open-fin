import { z } from 'zod';
import { addPeriods, type DateRange, periodOf, periodRange, periodsIn } from './dates.ts';
import { none, ownPrefix } from './filters.ts';
import { idSchema } from './ids.ts';
import type { LedgerLine } from './ledger.ts';
import type { CategoryKind } from './lists.ts';
import { type Currency, leadingFirst } from './money.ts';
import { averageOfRow, fullPeriods, type PeriodSpan } from './report-table.ts';
import {
  buildReport,
  type Figure,
  ownPart,
  periodsShown,
  type Report,
  type ReportConfig,
  type ReportGroup,
  type ReportRecords,
  reportLines,
  sumLines,
} from './reports.ts';

export const detailGroupings = ['category', 'payee', 'tag'] as const;
export type DetailGrouping = (typeof detailGroupings)[number];
export const detailTypes = ['spending', 'income'] as const;
export type DetailType = (typeof detailTypes)[number];

/**
 * Whether a text can be the key of a category, payee or tag in a report: the id of the record, `none`
 * for the lines without one, or `own_<id>` for those directly in a category.
 */
export const isDetailKey = (by: DetailGrouping, key: string): boolean =>
  key === none ||
  idSchema.safeParse(
    by === 'category' && key.startsWith(ownPrefix) ? key.slice(ownPrefix.length) : key,
  ).success;

/** `GET /api/reports/detail`, together with the shared filter, whose dates are those to look at. */
export const detailQuery = z
  .object({
    by: z.enum(detailGroupings),
    key: z.string(),
    /** Only counts where the category does not say which of the two it is. */
    type: z.enum(detailTypes).optional(),
    /** `show` also counts what the owner left out of reports, transfers included. */
    excluded: z.literal('show').optional(),
  })
  .refine(({ by, key }) => isDetailKey(by, key), { message: 'Expected a key', path: ['key'] });
export type DetailQuery = z.infer<typeof detailQuery>;

/** One currency of a detail. Amounts are in minor units, positive for money spent and for income. */
export interface DetailSection {
  currency: Currency;
  /** All of it within the dates. */
  total: Figure;
  /** Hundredths of a percent of everything of its type in the dates. Null without a whole. */
  share: number | null;
  /** One for each of the detail's months. Null for a month without lines. */
  months: (Figure | null)[];
  /** Per month, over the months of `span`, with the number of lines behind it. */
  average: { amount: number; count: number } | null;
  /** The sub-categories within the dates, largest first, as shares of this category. No periods. */
  parts: ReportGroup[];
  /** The payees in a category, or the categories of a payee or tag, within the dates. */
  inside: ReportGroup[];
  /** The largest lines within the dates, refunds not among them. */
  largest: LedgerLine[];
}

export interface Detail {
  /** The key that was asked for, or that of the whole category when it has nothing under it. */
  key: string;
  /** Asks the reports for the same figures, for example for their lines. */
  config: ReportConfig;
  /** What `inside` is grouped by. */
  insideBy: 'payee' | 'category';
  /** The dates of everything but the months. */
  range: Report['range'];
  /** At least twelve that are over, up to the last of the dates. */
  months: string[];
  /** The dates of the bars. The lines behind one are those of its month within these. */
  bars: DateRange;
  /** The months behind the averages: those that are over, and that the records cover in full. */
  span: PeriodSpan | null;
  /** The day the records begin. Null without any. */
  since: string | null;
  /** The day it is to the server. */
  today: string;
  /** Only currencies with lines of it in these months. Those with a figure in the dates come first. */
  currencies: DetailSection[];
}

/** The names behind the ids, and which kind each category is. A `Reference` fits. */
export interface DetailRecords extends Omit<ReportRecords, 'categories'> {
  categories: readonly (ReportRecords['categories'][number] & { kind: CategoryKind })[];
}

/** A `ReportRange` that ends, as every rule for dates gives it. */
type Dates = Pick<DateRange, 'to'> & { from: string | null };

const fullMonths = 12;
const largestShown = 5;
const nothing: Figure = { amount: 0, income: 0, spending: 0, refunds: 0, count: 0 };

const firstDay = (date: string) => periodRange(periodOf(date, 'month')).from;
const earliestOf = (...dates: (string | null | undefined)[]) =>
  dates.filter((date) => date != null).sort()[0] as string;

/** The first day of the twelve months that are over, by the last of the dates or by today. */
function twelveBack(to: string, on: string): string {
  const [last, current] = [periodOf(to, 'month'), periodOf(on, 'month')];
  return periodRange(
    last < current ? addPeriods(last, 1 - fullMonths) : addPeriods(current, -fullMonths),
  ).from;
}

/**
 * The one read of the ledger that `buildDetail` needs: every month that the dates touch, whole, and
 * as many before that there are twelve that are over. A month in progress comes on top of those, and
 * stops today or at the end of the dates.
 */
export function historyRange({ from, to }: Dates, on: string): Dates {
  const end = periodRange(periodOf(to, 'month')).to;
  const stop = end < on ? end : on;
  return {
    from: from && earliestOf(firstDay(from), twelveBack(to, on)),
    to: to > stop ? to : stop,
  };
}

/**
 * The dates of the bars. Mostly those of `historyRange`. Without a first day, or with more months than
 * anyone has records of, they begin with the records and end with the month of today or of the last
 * line, so that a month without lines counts in the average as it does for dates that are written out.
 */
function barsOf(range: Dates, lines: readonly LedgerLine[], on: string, since: string | null) {
  const { from, to } = historyRange(range, on);
  const shown = periodsShown(lines, 'month', { from, to }, { on, since });
  const [first, last] = [shown[0], shown.at(-1)];
  return {
    from: earliestOf(first && periodRange(first).from, twelveBack(range.to, on)),
    to: earliestOf(to, last ? periodRange(last).to : on),
  };
}

/** What a category of this kind can only be, whatever was asked for. Transfers can be either. */
export const fixedType = (kind: CategoryKind | undefined): DetailType | undefined =>
  kind === 'income' ? 'income' : kind === 'expense' ? 'spending' : undefined;

/** The group with a key, wherever it is in the tree. */
function groupWith(groups: readonly ReportGroup[], key: string): ReportGroup | undefined {
  for (const group of groups) {
    if (group.key === key) return group;
    // A report gives no parts to a category in which all lines are its own.
    if (ownPrefix + group.key === key && group.children.length === 0) return ownPart(group);
    const found = groupWith(group.children, key);
    if (found) return found;
  }
  return undefined;
}

/** The largest first, and the newest of equal ones. `lines` are oldest first. */
export const largestOf = (lines: readonly LedgerLine[], config: ReportConfig) =>
  lines
    .toReversed()
    .map((line) => ({ line, size: sumLines([line], config) }))
    .filter(({ size }) => size > 0)
    .sort((a, b) => b.size - a.size)
    .slice(0, largestShown)
    .map(({ line }) => line);

/**
 * All about one category, payee or tag in the dates `range`, and how it went month by month. Give it
 * the lines of `historyRange`, read like those of a report. `on` is today and `since` the day the
 * records begin. Refunds always come off, so a category has what it really cost.
 */
export function buildDetail(
  lines: readonly LedgerLine[],
  { by, key: asked, type: askedType, excluded }: DetailQuery,
  records: DetailRecords,
  { range, on, since }: { range: Dates; on: string; since: string | null },
): Detail {
  const categoryId = asked.replace(ownPrefix, '');
  const hasParts = records.categories.some(({ parentId }) => parentId === categoryId);
  const key = hasParts ? asked : categoryId;
  const category =
    by === 'category' ? records.categories.find(({ id }) => id === categoryId) : undefined;
  const config: ReportConfig = {
    type: fixedType(category?.kind) ?? askedType ?? 'spending',
    ...{ by, level: 1, bucket: 'month', refunds: 'net', excluded },
  };

  const bars = barsOf(range, lines, on, since);
  const months = periodsIn(bars, 'month');
  const history = buildReport(lines, config, records, bars, months);
  const now = buildReport(lines, config, records, range, []);
  const span = fullPeriods({ ...history, range: bars }, on, since);
  const insideBy = by === 'category' ? 'payee' : 'category';
  /** The groups of a report about only these lines, so that they are shares of nothing else. */
  const groupsOf = (own: readonly LedgerLine[], groupedBy: DetailGrouping) =>
    buildReport(own, { ...config, by: groupedBy }, records, range, []).currencies[0]?.groups ?? [];

  const sections = history.currencies.flatMap(({ currency, groups }): DetailSection[] => {
    const past = groupWith(groups, key);
    if (!past) return [];
    const section = now.currencies.find((other) => other.currency === currency);
    const group = groupWith(section?.groups ?? [], key);
    const drill = { currency, group: { keys: [key] } };
    const own = reportLines(lines, config, records, drill, range);
    return [
      {
        currency,
        total: group ? figureOf(group) : nothing,
        share: group?.share ?? null,
        months: past.periods,
        average: span && averageOfRow(past.periods, months, span),
        parts: by === 'category' ? (groupWith(groupsOf(own, by), key)?.children ?? []) : [],
        inside: groupsOf(own, insideBy),
        largest: largestOf(own, config),
      },
    ];
  });
  const order = leadingFirst(
    (currency) =>
      sections.some(({ currency: other, total }) => other === currency && total.amount !== 0),
    records.defaultCurrency,
  );
  return {
    ...{ key, config, insideBy, range, months, bars, span, since, today: on },
    currencies: sections.sort((a, b) => order.indexOf(a.currency) - order.indexOf(b.currency)),
  };
}

const figureOf = ({ key, name, colour, share, periods, children, ...figure }: ReportGroup) =>
  figure satisfies Figure;
