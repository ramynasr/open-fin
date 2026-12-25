import { type CsvCell, toCsv } from './csv.ts';
import { periodOf, periodRange } from './dates.ts';
import type { CurrencyReport, Figure, Report, ReportGroup } from './reports.ts';

/** The periods an average is taken over. */
export interface PeriodSpan {
  /** For the `period` of a drill-down that opens the lines in all of them. */
  key: string;
  count: number;
}

/**
 * The periods of a report that are over by the day `on` and that its dates cover from the first day
 * to the last. Averages are taken over these: one that has only just begun, or that the dates cut
 * short, would pull them down. Null when there are none.
 */
export function fullPeriods(
  { periods, range: { from, to }, bucket }: Pick<Report, 'periods' | 'range' | 'bucket'>,
  on: string,
): PeriodSpan | null {
  const current = periodOf(on, bucket);
  const full = periods.filter((key) => {
    if (key >= current) return false;
    const whole = periodRange(key);
    return (!from || from <= whole.from) && (!to || to >= whole.to);
  });
  const [first, last] = [full[0], full.at(-1)];
  if (!first || !last) return null;
  return { key: first === last ? first : `${first}..${last}`, count: full.length };
}

/** An amount shared out over periods, to the nearest cent, halves away from zero. */
export function perPeriod(amount: number, count: number): number {
  const size = Math.abs(amount);
  const rest = size % count;
  const rounded = (size - rest) / count + (rest * 2 >= count ? 1 : 0);
  return amount < 0 && rounded > 0 ? -rounded : rounded;
}

/**
 * The average of a row per full period, and how many lines are behind it. A period without lines
 * counts as zero.
 */
export function averageOfRow(
  figures: readonly (Figure | null)[],
  periods: readonly string[],
  span: PeriodSpan,
  amountOf: (figure: Figure) => number = ({ amount }) => amount,
): { amount: number; count: number } {
  const start = periods.indexOf(span.key.split('..')[0] ?? '');
  const inSpan = figures.slice(start, start + span.count).filter((figure) => figure !== null);
  const sum = inSpan.reduce((total, figure) => total + amountOf(figure), 0);
  return {
    amount: perPeriod(sum, span.count),
    count: inSpan.reduce((total, { count }) => total + count, 0),
  };
}

export const exportLayouts = ['flat', 'nested'] as const;
export type ExportLayout = (typeof exportLayouts)[number];

/** A row of the whole table, as the file and the printed page have it. */
export interface ReportRow {
  kind: 'Group' | 'Total';
  level: number;
  name: string;
  parent: string | null;
  total: Figure;
  periods: readonly (Figure | null)[];
  amountOf: (figure: Figure) => number;
  /** Whether `count` is the number of lines behind this very amount. */
  hasCount: boolean;
}

const amountIn = ({ amount }: Figure) => amount;

function* groupRows(groups: readonly ReportGroup[], level = 1, parent = ''): Generator<ReportRow> {
  for (const group of groups) {
    const { name, periods } = group;
    const look = { kind: 'Group', amountOf: amountIn, hasCount: true } as const;
    yield { ...look, level, name, parent: parent || null, total: group, periods };
    yield* groupRows(group.children, level + 1, name);
  }
}

/** What the table on screen has: the groups and their total, or for net income the sides of it. */
export function reportRows({ type, by, refunds }: Report, section: CurrencyReport): ReportRow[] {
  const { total, periods, groups } = section;
  const row = { level: 1, parent: null, total, periods };
  if (type !== 'net') {
    const name = by === 'tag' ? 'Total, each line once' : 'Total';
    const last = { ...row, kind: 'Total', name, amountOf: amountIn, hasCount: true } as const;
    return [...groupRows(groups), last];
  }
  const side = (name: string, key: 'income' | 'spending' | 'refunds') =>
    ({ ...row, kind: 'Group', name, amountOf: (f: Figure) => f[key], hasCount: false }) as const;
  return [
    side('Income', 'income'),
    side('Spending', 'spending'),
    ...(refunds === 'separate' ? [side('Refunds', 'refunds')] : []),
    { ...row, kind: 'Total', name: 'Net income', amountOf: amountIn, hasCount: true },
  ];
}

/**
 * A report as a CSV file, with the same figures as on screen. `flat` has a row per group and period,
 * for a pivot table. `nested` has a row per group with its sub-categories under it, and a column per
 * period. Both name the currency in each row and mark the rows that are a total.
 */
export function reportCsv(report: Report, layout: ExportLayout, on: string): string {
  const isApart = report.type === 'spending' && report.refunds === 'separate';
  const isShowingAll = report.excluded === 'show';
  const span = fullPeriods(report, on);
  const extraHeads = [
    ...(isApart ? ['Refunds'] : []),
    'Lines',
    ...(isShowingAll ? ['Lines normally left out'] : []),
  ];
  const extras = (figure: Figure | null, { hasCount }: ReportRow): CsvCell[] => [
    ...(isApart ? [{ amount: figure?.refunds ?? 0 }] : []),
    hasCount ? (figure?.count ?? 0) : null,
    ...(isShowingAll ? [hasCount ? (figure?.leftOut ?? 0) : null] : []),
  ];
  const sections = report.currencies.flatMap((section) =>
    reportRows(report, section).map((row) => ({ currency: section.currency, row })),
  );

  if (layout === 'flat') {
    return toCsv([
      ['Currency', 'Row', 'Group', 'Period', 'Amount', ...extraHeads],
      ...sections
        .filter(({ row }) => row.level === 1)
        .flatMap(({ currency, row }) =>
          report.periods.map((period, index) => {
            const figure = row.periods[index] ?? null;
            const amount = figure ? row.amountOf(figure) : 0;
            return [currency, row.kind, row.name, period, { amount }, ...extras(figure, row)];
          }),
        ),
    ]);
  }
  const heads = ['Currency', 'Row', 'Level', 'Group', 'Parent', 'Total', ...extraHeads];
  return toCsv([
    [...heads, `Average per full ${report.bucket}`, ...report.periods],
    ...sections.map(({ currency, row }) => {
      const { kind, level, name, parent, total, periods, amountOf } = row;
      return [
        ...[currency, kind, level, name, parent, { amount: amountOf(total) }],
        ...extras(total, row),
        span && { amount: averageOfRow(periods, report.periods, span, amountOf).amount },
        ...periods.map((figure) => figure && { amount: amountOf(figure) }),
      ];
    }),
  ]);
}

/** A name for the file, for example `spending-by-category-2026-01-01-to-2026-03-31.csv`. */
export function reportFileName({ type, by, range: { from, to } }: Report): string {
  const what = type === 'net' ? 'net-income' : `${type}-by-${by}`;
  const dates = [from ? `${from}-to` : 'until', to ?? 'today'].join('-');
  return `${what}-${dates}.csv`;
}
