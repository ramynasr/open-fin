import { type Change, changeFrom } from './comparison.ts';
import { type CsvCell, toCsv } from './csv.ts';
import { periodOf, periodRange } from './dates.ts';
import {
  type CurrencyReport,
  type Figure,
  ownPrefix,
  type Report,
  type ReportGroup,
  type ReportRecords,
} from './reports.ts';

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
  /** `Refunds` are those shown apart: they are in no group and not in the total. */
  kind: 'Group' | 'Refunds' | 'Total';
  level: number;
  /** The key of its group. */
  key: string | null;
  name: string;
  total: Figure;
  periods: readonly (Figure | null)[];
  /** The same figure in the dates compared with, when the report has any. */
  other?: Figure;
  amountOf: (figure: Figure) => number;
  /** Whether `count` is the number of lines behind this very amount. */
  hasCount: boolean;
}

const amountIn = ({ amount }: Figure) => amount;

function* groupRows(groups: readonly ReportGroup[], level = 1): Generator<ReportRow> {
  for (const group of groups) {
    const { key, name, periods } = group;
    const look = { kind: 'Group', amountOf: amountIn, hasCount: true } as const;
    yield { ...look, level, key, name, total: group, periods, other: group.other };
    yield* groupRows(group.children, level + 1);
  }
}

/**
 * What the table on screen has: the groups, the refunds when they are apart, and the total. For net
 * income it is the sides of it.
 */
export function reportRows({ type, by, refunds }: Report, section: CurrencyReport): ReportRow[] {
  const { total, periods, groups, other } = section;
  const row = { level: 1, key: null, total, periods, other };
  const refundsRow: ReportRow = {
    ...{ ...row, kind: 'Refunds', name: 'Refunds' },
    ...{ amountOf: ({ refunds }) => refunds, hasCount: false },
  };
  if (type !== 'net') {
    const name = by === 'tag' ? 'Total, each line once' : 'Total';
    const last = { ...row, kind: 'Total', name, amountOf: amountIn, hasCount: true } as const;
    const isApart = type === 'spending' && refunds === 'separate';
    return [...groupRows(groups), ...(isApart ? [refundsRow] : []), last];
  }
  const side = (name: string, key: 'income' | 'spending') =>
    ({ ...row, kind: 'Group', name, amountOf: (f: Figure) => f[key], hasCount: false }) as const;
  return [
    side('Income', 'income'),
    side('Spending', 'spending'),
    ...(refunds === 'separate' ? [refundsRow] : []),
    { ...row, kind: 'Total', name: 'Net income', amountOf: amountIn, hasCount: true },
  ];
}

/** How a row differs from the same one in the dates compared with. Null when the report has none. */
export const changeOfRow = (
  { total, other, amountOf }: Pick<ReportRow, 'total' | 'other' | 'amountOf'>,
  { comparison }: Pick<Report, 'comparison'>,
): Change | null =>
  changeFrom(amountOf(total), other ? amountOf(other) : null, {
    isPartly: Boolean(comparison?.partlySince),
  });

/** The name of the category above a group. In a report by sub-category the groups do not have it. */
function parentNamer({ by }: Report, categories: ReportRecords['categories']) {
  const byId = new Map(categories.map((category) => [category.id, category]));
  return (key: string | null): string | null => {
    if (by !== 'category' || !key) return null;
    const above = key.startsWith(ownPrefix) ? key.slice(ownPrefix.length) : byId.get(key)?.parentId;
    return byId.get(above ?? '')?.name ?? null;
  };
}

/**
 * A report as a CSV file, with the same figures as on screen. `flat` has a row per group and period,
 * for a pivot table, with refunds as a column. `nested` has a row per group with its sub-categories
 * under it, and a column per period. Both name the currency in each row and mark the rows that are a
 * total. Categories are only unique under the one above them, so each group has that one and its key
 * beside its name.
 *
 * With dates to compare with, the two ranges take the place of the periods: `flat` has a row per group
 * and range, and `nested` has both amounts in one row with their difference. Where the records begin
 * inside a range, its name says when, and there is no percentage.
 */
export function reportCsv(
  report: Report,
  layout: ExportLayout,
  on: string,
  categories: ReportRecords['categories'],
): string {
  const parentOf = parentNamer(report, categories);
  const isApart = report.type === 'spending' && report.refunds === 'separate';
  const isShowingAll = report.excluded === 'show';
  const span = fullPeriods(report, on);
  const extraHeads = [
    ...(isApart ? ['Refunds'] : []),
    'Lines',
    ...(isShowingAll ? ['Lines normally left out'] : []),
    ...(isShowingAll && isApart ? ['Refunds normally left out'] : []),
  ];
  const extras = (figure: Figure | null, { hasCount }: ReportRow): CsvCell[] => {
    const cells: CsvCell[] = [
      ...(isApart ? [{ amount: figure?.refunds ?? 0 }] : []),
      figure?.count ?? 0,
      ...(isShowingAll ? [figure?.leftOut ?? 0] : []),
      ...(isShowingAll && isApart ? [figure?.leftOutRefunds ?? 0] : []),
    ];
    return hasCount ? cells : cells.map(() => null);
  };
  const sections = report.currencies.flatMap((section) =>
    reportRows(report, section).map((row) => ({ currency: section.currency, row })),
  );

  // Refunds shown apart are a column in a flat file, and a side of net income a row.
  const isFlat = ({ row }: { row: ReportRow }) =>
    row.level === 1 && !(isApart && row.kind === 'Refunds');

  const other = report.comparison?.other;
  if (other) {
    const since = report.comparison?.partlySince;
    const ranges = [report.range, other].map(
      (range) =>
        rangeText(range) +
        (since && range.from && since > range.from ? `, records from ${since}` : ''),
    );
    const [now = '', before = ''] = ranges;
    if (layout === 'flat') {
      return toCsv([
        ['Currency', 'Row', 'Group', 'Parent', 'Group id', 'Dates', 'Amount', ...extraHeads],
        ...sections
          .filter(isFlat)
          .flatMap(({ currency, row }) =>
            [row.total, row.other ?? null].map((figure, index) => [
              ...[currency, row.kind, row.name, parentOf(row.key), row.key, ranges[index] ?? ''],
              ...[{ amount: figure ? row.amountOf(figure) : 0 }, ...extras(figure, row)],
            ]),
          ),
      ]);
    }
    return toCsv([
      [
        ...['Currency', 'Row', 'Level', 'Group', 'Parent', 'Group id'],
        ...[
          `This period, ${now}`,
          `Other period, ${before}`,
          'Difference',
          'Difference in percent',
        ],
        ...extraHeads.flatMap((head) => [head, `${head}, other period`]),
      ],
      ...sections.map(({ currency, row }) => {
        const change = changeOfRow(row, report);
        const others = extras(row.other ?? null, row);
        return [
          ...[currency, row.kind, row.level, row.name, parentOf(row.key), row.key],
          { amount: row.amountOf(row.total) },
          { amount: row.other ? row.amountOf(row.other) : 0 },
          change && { amount: change.amount },
          change?.share == null ? null : change.share / 100,
          ...extras(row.total, row).flatMap((cell, index) => [cell, others[index] ?? null]),
        ];
      }),
    ]);
  }

  if (layout === 'flat') {
    return toCsv([
      ['Currency', 'Row', 'Group', 'Parent', 'Group id', 'Period', 'Amount', ...extraHeads],
      ...sections.filter(isFlat).flatMap(({ currency, row }) =>
        report.periods.map((period, index) => {
          const figure = row.periods[index] ?? null;
          const amount = figure ? row.amountOf(figure) : 0;
          return [
            ...[currency, row.kind, row.name, parentOf(row.key), row.key],
            ...[period, { amount }, ...extras(figure, row)],
          ];
        }),
      ),
    ]);
  }
  const heads = ['Currency', 'Row', 'Level', 'Group', 'Parent', 'Group id', 'Total', ...extraHeads];
  return toCsv([
    [...heads, `Average per full ${report.bucket}`, ...report.periods],
    ...sections.map(({ currency, row }) => {
      const { kind, level, key, name, total, periods, amountOf } = row;
      return [
        ...[currency, kind, level, name, parentOf(key), key, { amount: amountOf(total) }],
        ...extras(total, row),
        span && { amount: averageOfRow(periods, report.periods, span, amountOf).amount },
        ...periods.map((figure) => figure && { amount: amountOf(figure) }),
      ];
    }),
  ]);
}

const rangeText = ({ from, to }: Report['range']) =>
  `${from ? `${from} to` : 'until'} ${to ?? 'today'}`;

/**
 * A name for the file, for example `spending-by-category-2026-01-01-to-2026-03-31.csv`, with
 * `-against-` and the other dates when there are any.
 */
export function reportFileName({ type, by, range, comparison }: Report): string {
  const what = type === 'net' ? 'net-income' : `${type}-by-${by}`;
  const dates = [range, ...(comparison?.other ? [comparison.other] : [])].map((dates) =>
    rangeText(dates).replaceAll(' ', '-'),
  );
  return `${what}-${dates.join('-against-')}.csv`;
}
