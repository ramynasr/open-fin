import { z } from 'zod';
import { emptyFigure } from './aligned-groups.ts';
import { compareReports } from './compared-report.ts';
import { comparePeriod, currentSpan, type PeriodComparison } from './comparison.ts';
import { addPeriods, type DateRange, periodOf, periodRange, periodUnit } from './dates.ts';
import { largestOf } from './detail.ts';
import type { LedgerLine } from './ledger.ts';
import type { Currency } from './money.ts';
import {
  buildReport,
  type CurrencyReport,
  type Figure,
  type Report,
  type ReportComparison,
  type ReportConfig,
  type ReportGroup,
  type ReportRange,
  type ReportRecords,
  reportLines,
} from './reports.ts';
import { shareOf } from './rounding.ts';
import { compareGroups, incomeConfig, spendingConfig } from './spending.ts';

export const summaryUnits = ['month', 'year'] as const;
export type SummaryUnit = (typeof summaryUnits)[number];

/** `GET /api/reports/summary` */
export const summaryQuery = z.object({
  /** A month or a year. Not before 1900, because the periods before it are looked at too. */
  period: z
    .string()
    .regex(/^(19|2\d)\d{2}(-(0[1-9]|1[0-2]))?$/, 'Expected a month or a year')
    .optional(),
  /** Without a `period`: whether to give the usual month or the usual year. */
  per: z.enum(summaryUnits).optional(),
});
export type SummaryQuery = z.infer<typeof summaryQuery>;

/**
 * The period that a query is about on the day `on`. Without one that is the last month that is over, or
 * the year so far. In place of one that has not begun it is the current one.
 */
export function summaryPeriod({ period, per = 'month' }: SummaryQuery, on: string): string {
  if (!period) return per === 'year' ? periodOf(on, 'year') : addPeriods(periodOf(on, 'month'), -1);
  const current = periodOf(on, periodUnit(period));
  return period < current ? period : current;
}

/** A category that differs from what it is compared with. Amounts are spending in minor units. */
export interface ChangedGroup extends Pick<ReportGroup, 'key' | 'name' | 'amount'> {
  compared: number;
}

/** The categories that differ most, those with the largest difference first. */
export interface BiggestChanges {
  more: ChangedGroup[];
  less: ChangedGroup[];
}

/**
 * One currency of a summary. Each figure of the period has the same one of the period before in `other`,
 * where there is anything to compare with.
 */
export interface SummarySection {
  currency: Currency;
  /** Income, spending and what was left. A year has a figure for each of its months in `periods`. */
  net: CurrencyReport;
  /** By top category. */
  spending: CurrencyReport;
  /** The sources of income, as the spending page has them. See `incomeConfig`. */
  income: CurrencyReport;
  /** The payees with the most spending. */
  payees: ReportGroup[];
  /** Against the period before and the average. Null when there is nothing to compare with. */
  changes: { prior: BiggestChanges | null; average: BiggestChanges | null };
  /** The largest lines of spending. */
  largest: LedgerLine[];
}

/** A report whose figures are in the sections of the summary. */
type SummaryReport = Omit<Report, 'currencies'>;

export interface Summary {
  /** The one that was asked for, or that `summaryPeriod` chose. */
  period: string;
  /** The day it is to the server. */
  today: string;
  /** The day the records begin. Null without any. */
  since: string | null;
  net: SummaryReport;
  spending: SummaryReport;
  income: SummaryReport;
  /** The months behind the average of the twelve before. Null for a year, which has none. */
  average: PeriodComparison | null;
  /** Only currencies with lines in any of these periods. Those with only an average come last. */
  currencies: SummarySection[];
}

export const topShown = 5;
const changesShown = 3;

/**
 * How a summary asks for its reports, in the same groups as the spending page. By month also in a year,
 * which is shown month by month.
 */
export function summaryConfigs(
  period: string,
): Record<'net' | 'spending' | 'income', ReportConfig> {
  const query = { period, by: 'category' } as const;
  const spending: ReportConfig = { ...spendingConfig(query), bucket: 'month' };
  return {
    net: { ...spending, type: 'net' },
    spending,
    income: { ...incomeConfig(query), bucket: 'month' },
  };
}

/** What part of the income was not spent, as `shareOf` gives it. Null without income. */
export const savingsRate = ({ income, amount }: Pick<Figure, 'income' | 'amount'>) =>
  income > 0 ? shareOf(amount, income) : null;

/** The period before, in the shape in which a report says what it is compared with. */
function priorOf(period: string, on: string, since: string | null): ReportComparison {
  const { spans, partlySince, missing } = comparePeriod(period, 'prior', on, since);
  const { to } = periodRange(period);
  const [span] = spans;
  return {
    compare: 'prior',
    cutFrom: currentSpan(period, on).to < to ? to : null,
    other: span ? { from: span.from, to: span.to } : null,
    // Only an average can be missing for being the first of its year.
    missing: missing === 'first-of-year' ? null : missing,
    partlySince,
  };
}
const averageOver = (period: string, on: string, since: string | null) =>
  periodUnit(period) === 'month' ? comparePeriod(period, 'average-12', on, since) : null;

/** The dates of all the lines that `buildSummary` needs, so that one read is enough. */
export function summaryRange(query: SummaryQuery, on: string, since: string | null): DateRange {
  const period = summaryPeriod(query, on);
  const range = currentSpan(period, on);
  const others = [priorOf(period, on, since).other, averageOver(period, on, since)?.spans.at(-1)];
  const [from = range.from] = [range, ...others].flatMap((dates) => dates?.from ?? []).sort();
  return { from, to: range.to };
}

function biggestChanges(groups: readonly ChangedGroup[]): BiggestChanges {
  const changes = groups
    .map(({ key, name, amount, compared }) => ({ key, name, amount, compared }))
    .sort((a, b) => Math.abs(b.amount - b.compared) - Math.abs(a.amount - a.compared));
  return {
    more: changes.filter(({ amount, compared }) => amount > compared).slice(0, changesShown),
    less: changes.filter(({ amount, compared }) => amount < compared).slice(0, changesShown),
  };
}

/**
 * How a month or a year went, from one read of `summaryRange` with scope `reports`. `on` is today, and
 * `since` the day the records begin.
 */
export function buildSummary(
  lines: readonly LedgerLine[],
  query: SummaryQuery,
  records: ReportRecords,
  { on, since }: { on: string; since: string | null },
): Summary {
  const period = summaryPeriod(query, on);
  const range = currentSpan(period, on);
  const comparison = priorOf(period, on, since);
  const average = averageOver(period, on, since);
  const configs = summaryConfigs(period);

  const build = (config: ReportConfig, dates: ReportRange) =>
    buildReport(lines, config, records, dates);
  const compared = (config: ReportConfig): Report => {
    const now = build(config, range);
    return comparison.other
      ? compareReports(now, build(config, comparison.other), comparison, records.defaultCurrency)
      : { ...now, comparison };
  };
  const net = compared(configs.net);
  const spending = compared(configs.spending);
  const payees = compared({ ...configs.spending, by: 'payee' });
  const income = build(configs.income, range);
  const months = average?.spans.map((span) => build(configs.spending, span)) ?? [];

  const sectionOf = (report: Report, currency: Currency): CurrencyReport =>
    report.currencies.find((section) => section.currency === currency) ?? {
      ...{ currency, total: emptyFigure(), groups: [] },
      periods: report.periods.map(() => emptyFigure()),
      ...(report.comparison?.other && { other: emptyFigure() }),
    };
  const present = new Set(
    [net, ...months].flatMap(({ currencies }) => currencies.map(({ currency }) => currency)),
  );

  return {
    ...{ period, today: on, since, average },
    net: withoutFigures(net),
    spending: withoutFigures(spending),
    income: withoutFigures(income),
    currencies: [...present].map((currency) => {
      const { groups, ...rest } = sectionOf(spending, currency);
      const before = months.map((month) => sectionOf(month, currency).groups);
      const now = groups.filter(({ count }) => count > 0);
      return {
        currency,
        net: sectionOf(net, currency),
        spending: { groups, ...rest },
        income: sectionOf(income, currency),
        payees: sectionOf(payees, currency)
          .groups.filter(({ amount }) => amount > 0)
          .slice(0, topShown),
        changes: {
          prior: comparison.other
            ? biggestChanges(
                groups.map((group) => ({ ...group, compared: group.other?.amount ?? 0 })),
              )
            : null,
          average:
            before.length > 0
              ? biggestChanges(
                  compareGroups(now, before).map((group) => ({
                    ...group,
                    compared: group.compared ?? 0,
                  })),
                )
              : null,
        },
        largest: largestOf(
          reportLines(lines, configs.spending, records, { currency }, range),
          configs.spending,
        ),
      };
    }),
  };
}

const withoutFigures = ({ currencies, ...report }: Report): SummaryReport => report;

/** One of the reports of a summary with the figures of all its currencies, as its own page has it. */
export const reportIn = (summary: Summary, name: 'net' | 'spending' | 'income'): Report => ({
  ...summary[name],
  currencies: summary.currencies.map((section) => section[name]),
});
