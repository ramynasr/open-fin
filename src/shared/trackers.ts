import { z } from 'zod';
import { averageOf, comparePeriod, currentSpan, type PeriodComparison } from './comparison.ts';
import { type DateRange, daysInRange, periodOf, periodRange } from './dates.ts';
import type { Filter } from './filters.ts';
import { idSchema } from './ids.ts';
import type { LedgerLine } from './ledger.ts';
import { type Currency, currencySchema } from './money.ts';
import { recordName } from './records.ts';
import { buildReport, type ReportConfig, type ReportRecords } from './reports.ts';
import {
  buildSpending,
  type Spending,
  type SpendingQuery,
  type SpendingSection,
  spendingConfig,
  spendingRange,
} from './spending.ts';

export const trackerKinds = ['category', 'payee', 'tag'] as const;
export type TrackerKind = (typeof trackerKinds)[number];
/** How many finished months an average can be of. */
export const averageMonths = [3, 6, 12] as const;
export type AverageMonths = (typeof averageMonths)[number];

/** What a tracker can be of, at most. Few enough to fit in a URL. */
export const mostItems = 100;
/** The same id twice is once. */
const ids = z.array(idSchema).overwrite((list) => [...new Set(list)]);
const itemIds = ids.min(1, 'Choose at least one');

/** What the owner sets. */
export const trackerSettings = z.strictObject({
  name: recordName,
  kind: z.enum(trackerKinds),
  /** A category stands for everything under it as well. */
  itemIds: itemIds.max(mostItems, `Choose at most ${mostItems}`),
  /** Null for every account. */
  accountIds: ids.min(1).max(200).nullable(),
  /** The one currency it counts in. Nothing is converted. */
  currency: currencySchema,
  /** For a month, in minor units. */
  monthlyTarget: z
    .int()
    .min(1, 'A target is more than zero')
    .max(1_000_000_000_000, 'Enter at most 10,000,000,000')
    .nullable(),
  averageMonths: z.literal(averageMonths),
});
export type TrackerSettings = z.infer<typeof trackerSettings>;

/**
 * What is stored, checked when it is read. It can be of more items than the owner can choose: the
 * parts of a deleted category take its place.
 */
export const storedTrackerSettings = trackerSettings.extend({
  itemIds,
  accountIds: ids.min(1).nullable(),
});

export const trackerCreate = trackerSettings.partial({
  accountIds: true,
  currency: true,
  monthlyTarget: true,
  averageMonths: true,
});
export type TrackerCreate = z.input<typeof trackerCreate>;
/** Send only what changes. Another kind needs other items. */
export const trackerUpdate = trackerSettings
  .partial()
  .refine(({ kind, itemIds }) => !kind || itemIds, 'Choose the items of the new kind as well');
export type TrackerUpdate = z.input<typeof trackerUpdate>;
/** Changes places with the tracker before or after it. */
export const trackerMove = z.strictObject({ to: z.enum(['earlier', 'later']) });

/** How a month stands against its target. */
export type TrackerState = 'under' | 'near' | 'over';

/**
 * The state of a tracker, or null without a target:
 *
 * - `over` once more is spent than the target. Exactly the target is not over.
 * - `near` from `nearPercent` of the target on, or as soon as the month is on its way over it.
 * - `under` otherwise, also when more money came back than was spent.
 */
export function trackerState({
  spent,
  projected,
  target,
  nearPercent = 80,
}: {
  spent: number;
  projected: number;
  target: number | null;
  nearPercent?: number;
}): TrackerState | null {
  if (target === null || target <= 0) return null;
  if (spent > target) return 'over';
  return spent * 100 >= target * nearPercent || projected > target ? 'near' : 'under';
}

export interface Projection {
  /** What the whole month is likely to come to, in minor units. */
  amount: number;
  /**
   * What says how it goes on: the months before, the pace of this one so far, or that pace since the
   * records begin when that is within the month. `complete` on its last day, when nothing is left.
   */
  basis: 'history' | 'pace' | 'pace-of-records' | 'complete';
}

/** What was spent in the days of an earlier month that this one still has ahead. */
export interface RestOfMonth {
  amount: number;
  days: number;
}

/**
 * Where a month is heading: what is spent so far, plus the days that are left at the daily average of
 * the same days in the months before.
 *
 * On June 10, with 200.00 spent, 20 days are left. In May the days from the 11th on came to 420.00 in
 * 21 days and in April to 180.00 in 20 days, so 600.00 in 41 days. That gives 200.00 + 20 × 14.63 =
 * 492.68. A large bill on the 1st is thus counted once, and not as if it came every day.
 *
 * - On the last day nothing is left, so it is what was spent.
 * - Without earlier months to go by, the month goes on as it began: 200.00 in 10 days is 600.00 in 30.
 *   Days before the records begin are not days without spending. If the records begin on June 8, those
 *   200.00 are of 3 days, and the 20 days left bring 1,333.33 more.
 * - More money back than spent, in this month or in the days before, is not expected to go on.
 */
export function projectMonth({
  spent,
  day,
  days,
  covered = day,
  before,
}: {
  spent: number;
  /** The day of the month reached, and how many it has. */
  day: number;
  days: number;
  /** How many of the days so far the records cover. */
  covered?: number;
  before: readonly RestOfMonth[];
}): Projection {
  const left = days - day;
  if (left === 0) return { amount: spent, basis: 'complete' };
  const goOn = (amount: number, of: number) =>
    spent + Math.round((Math.max(amount, 0) * left) / of);
  const daysBefore = before.reduce((sum, rest) => sum + rest.days, 0);
  if (daysBefore === 0) {
    return { amount: goOn(spent, covered), basis: covered < day ? 'pace-of-records' : 'pace' };
  }
  const amountBefore = before.reduce((sum, rest) => sum + rest.amount, 0);
  return { amount: goOn(amountBefore, daysBefore), basis: 'history' };
}

/** Spending in a currency that the tracker does not count. */
export interface OtherCurrency {
  currency: Currency;
  amount: number;
  count: number;
}

export interface TrackerFigures {
  /** This month up to today, the same figure as on `/spending`. */
  spent: number;
  count: number;
  projection: Projection;
  /** A whole month on average, and the first days of one, as many as this month has had. */
  average: number | null;
  averageSoFar: number | null;
  /** The months the averages are of, latest first, or why there are none. */
  comparison: PeriodComparison;
  state: TrackerState | null;
  /** This month in other currencies, and the last twelve months. */
  others: { month: OtherCurrency[]; year: OtherCurrency[] };
  /** The last twelve months, this one last. Null for months before the records begin. */
  months: { month: string; amount: number | null }[];
}

/** Why a tracker shows no figures until the owner changes it. */
export type TrackerProblem = 'unreadable' | 'no_items' | 'no_accounts';

export interface Tracker {
  id: string;
  name: string;
  /** Null when what is stored can no longer be read. */
  settings: TrackerSettings | null;
  problem: TrackerProblem | null;
  /** How many of its items and accounts were deleted since. */
  gone: { items: number; accounts: number };
  /** Null with a problem. */
  figures: TrackerFigures | null;
}

export interface TrackerList {
  /** This month up to today, and the day the records begin. */
  month: string;
  range: DateRange;
  since: string | null;
  trackers: Tracker[];
}

/** What one item of a tracker comes to. */
export interface TrackerItem {
  id: string;
  spent: number;
  count: number;
  averageSoFar: number | null;
  /** The tracked category above it, whose figure has this one in it. */
  within: string | null;
}

export interface TrackerDetail extends Omit<TrackerList, 'trackers'> {
  tracker: Tracker;
  /** What was spent up to and including each day of the month, and on average before. */
  running: SpendingSection['running'] | null;
  /** Largest first. A line with two of the tags is in both of them, and once in the total. */
  items: TrackerItem[];
}

/** The spending page, as it would be set to show what a tracker counts. */
export const trackerQuery = (
  { kind, averageMonths }: Pick<TrackerSettings, 'kind' | 'averageMonths'>,
  on: string,
): SpendingQuery => ({
  period: periodOf(on, 'month'),
  by: kind,
  compare: `average-${averageMonths}`,
});

export const trackerConfig = (kind: TrackerKind): ReportConfig =>
  spendingConfig({ period: '2000-01', by: kind });

const idsKey = { category: 'categoryIds', payee: 'payeeIds', tag: 'tagIds' } as const;
/** The filter that finds what a tracker counts, for the pages and APIs that take one. */
export const trackerFilter = ({
  kind,
  itemIds,
  accountIds,
}: Pick<TrackerSettings, 'kind' | 'itemIds' | 'accountIds'>): Filter => ({
  [idsKey[kind]]: itemIds,
  ...(accountIds && { accountIds }),
});

/** The dates of all the lines that the trackers need, so that one read serves all of them. */
export function trackersRange(on: string, since: string | null): DateRange {
  const longest = Math.max(...averageMonths) as AverageMonths;
  const query = trackerQuery({ kind: 'category', averageMonths: longest }, on);
  return spendingRange(query, on, since);
}

interface Reading {
  on: string;
  since: string | null;
}
/** Only totals are used here. Without the names and the tree of the groups they take half the time. */
const noRecords: ReportRecords = { accounts: [], categories: [], tags: [] };

/** Those of the lines in any of these items. The reports sort out which of them count. */
function linesOf(lines: readonly LedgerLine[], kind: TrackerKind, ids: string[]): LedgerLine[] {
  const wanted = new Set(ids);
  const isWanted = (id: string) => wanted.has(id);
  if (kind === 'category') return lines.filter(({ categoryPath }) => categoryPath.some(isWanted));
  if (kind === 'tag') return lines.filter(({ tagIds }) => tagIds.some(isWanted));
  return lines.filter(({ payeeId }) => payeeId !== null && wanted.has(payeeId));
}

/**
 * The lines a tracker is about, out of those of `trackersRange` read with scope `reports`: what the
 * ledger finds with `trackerFilter`, so that one read is enough for all trackers. A line is there
 * once, however many of the items it has.
 */
export function trackerLines(
  lines: readonly LedgerLine[],
  { kind, itemIds, accountIds }: Pick<TrackerSettings, 'kind' | 'itemIds' | 'accountIds'>,
): LedgerLine[] {
  const own = linesOf(lines, kind, itemIds);
  const accounts = accountIds && new Set(accountIds);
  return accounts ? own.filter(({ accountId }) => accounts.has(accountId)) : own;
}

const sectionOf = <Section extends { currency: Currency }>(
  { currencies }: { currencies: Section[] },
  currency: Currency,
) => currencies.find((section) => section.currency === currency);

/**
 * What a tracker's own lines of exactly these days come to in its currency. Without any that is
 * nothing. What was spent this month is this for `currentSpan`, wherever it is shown or told.
 */
export function trackerTotal(
  own: readonly LedgerLine[],
  { kind, currency }: Pick<TrackerSettings, 'kind' | 'currency'>,
  dates: DateRange,
): { amount: number; count: number } {
  const report = buildReport(own, trackerConfig(kind), noRecords, dates);
  return sectionOf(report, currency)?.total ?? { amount: 0, count: 0 };
}

/** What the tracker's own lines come to. They are those of `trackerLines`. */
export function trackerFigures(
  own: readonly LedgerLine[],
  settings: TrackerSettings,
  nearPercent: number,
  { on, since }: Reading,
): { figures: TrackerFigures; spending: Spending } {
  const { currency, monthlyTarget } = settings;
  const query = trackerQuery(settings, on);
  const spending = buildSpending(own, query, noRecords, { on, since });
  const { current, history, comparison, range } = spending;
  const { amount: spent, count } = trackerTotal(own, settings, range);

  const before = comparison.spans.map((span) => {
    const month = periodRange(span.period);
    return {
      whole: trackerTotal(own, settings, month).amount,
      soFar: trackerTotal(own, settings, span).amount,
      days: daysInRange(month) - daysInRange(span),
    };
  });
  const day = daysInRange(range);
  const projection = projectMonth({
    spent,
    day,
    days: daysInRange(periodRange(query.period)),
    covered:
      since !== null && since > range.from
        ? Math.max(daysInRange({ from: since, to: range.to }), 1)
        : day,
    before: before.map(({ whole, soFar, days }) => ({ amount: whole - soFar, days })),
  });

  // Without a section there is no line in any of the twelve months.
  const past = sectionOf(history, currency)?.periods;
  const others = ({ currencies }: Pick<Spending['history'], 'currencies'>): OtherCurrency[] =>
    currencies.flatMap(({ currency: other, total }) =>
      other === currency || total.count === 0
        ? []
        : [{ currency: other, amount: total.amount, count: total.count }],
    );
  return {
    spending,
    figures: {
      spent,
      count,
      projection,
      average: averageOf(before.map(({ whole }) => whole)),
      averageSoFar: averageOf(before.map(({ soFar }) => soFar)),
      comparison,
      state: trackerState({
        spent,
        projected: projection.amount,
        target: monthlyTarget,
        nearPercent,
      }),
      others: { month: others(current), year: others(history) },
      months: history.periods.map((month, index) => ({
        month,
        amount:
          since === null || periodRange(month).to < since ? null : (past?.[index]?.amount ?? 0),
      })),
    },
  };
}

/** What each item comes to, largest first. */
export function trackerItems(
  own: readonly LedgerLine[],
  { kind, itemIds, averageMonths, currency }: TrackerSettings,
  { categories, on, since }: Reading & Pick<ReportRecords, 'categories'>,
): TrackerItem[] {
  const parentOf = new Map(categories.map(({ id, parentId }) => [id, parentId]));
  const trackedAbove = (id: string): string | null => {
    const parent = parentOf.get(id) ?? null;
    return parent === null || itemIds.includes(parent) ? parent : trackedAbove(parent);
  };
  const { period, compare } = trackerQuery({ kind, averageMonths }, on);
  const range = currentSpan(period, on);
  const { spans } = comparePeriod(period, compare, on, since);
  return itemIds
    .map((id): TrackerItem => {
      const lines = linesOf(own, kind, [id]);
      const within = (dates: DateRange) => trackerTotal(lines, { kind, currency }, dates);
      const { amount: spent, count } = within(range);
      return {
        id,
        spent,
        count,
        averageSoFar: averageOf(spans.map((span) => within(span).amount)),
        within: kind === 'category' ? trackedAbove(id) : null,
      };
    })
    .sort((a, b) => b.spent - a.spent);
}
