import type { Db } from '../../../db/client.ts';
import { tags } from '../../../db/schema/index.ts';
import { compareReports } from '../../../shared/compared-report.ts';
import { compareRange, type RangeComparison } from '../../../shared/comparison.ts';
import { resolveRange, today } from '../../../shared/dates.ts';
import {
  buildDetail,
  type Detail,
  type DetailQuery,
  historyRange,
} from '../../../shared/detail.ts';
import { type Filter, toLedgerFilter } from '../../../shared/filters.ts';
import type { LedgerLine } from '../../../shared/ledger.ts';
import { type ExportLayout, reportCsv, reportFileName } from '../../../shared/report-table.ts';
import {
  buildReport,
  type Drill,
  figureFilter,
  periodsShown,
  type Report,
  type ReportConfig,
  type ReportLinesPage,
  type ReportRange,
  signed,
} from '../../../shared/reports.ts';
import {
  buildSummary,
  type Summary,
  type SummaryQuery,
  summaryRange,
} from '../../../shared/summary.ts';
import {
  type LedgerSum,
  latestLines,
  ledgerLines,
  recordsBegin,
  sumLedger,
} from '../../lib/ledger.ts';
import { whileSame } from '../../lib/while-same.ts';
import { readCategories, readReference } from '../reference/service.ts';

/** The accounts whose lines a report counts. Its records begin with the first line of these. */
const scopeOf = ({ excluded }: Pick<ReportConfig, 'excluded'>) =>
  excluded === 'show' ? 'all' : 'reports';

/** One read: every line of the dates that counts, whatever the report is about. */
function readLines(db: Db, config: ReportConfig, filter: Filter) {
  const ledgerFilter = toLedgerFilter(filter, scopeOf(config), today());
  const { from = null, to = null } = ledgerFilter;
  return { lines: ledgerLines(db, ledgerFilter), range: { from, to } };
}

/** A report, with the one it is compared with beside it. Each of them is one read of the ledger. */
export function readReport(
  db: Db,
  config: ReportConfig,
  filter: Filter,
  compare?: RangeComparison,
  reference = readReference(db, true),
): Report {
  const on = today();
  const since = recordsBegin(db, scopeOf(config));
  const build = (dates?: ReportRange) => {
    const { lines, range } = readLines(db, config, filter);
    const periods = periodsShown(lines, config.bucket, dates ?? range, { on, since });
    const report = buildReport(lines, config, reference, dates ?? range, periods);
    return { ...report, since, today: on };
  };
  if (!compare) return build();

  const { range, ...found } = compareRange(filter.dates ?? { kind: 'all' }, compare, on, since);
  const comparison = { compare, ...found };
  const now = build(range);
  if (!found.other) return { ...now, comparison };
  const { lines } = readLines(db, config, { ...filter, dates: { kind: 'fixed', ...found.other } });
  const before = buildReport(lines, config, reference, found.other);
  return compareReports(now, before, comparison, reference.defaultCurrency);
}

/** All about one category, payee or tag, from one read of its months. */
export function readDetail(db: Db, query: DetailQuery, { dates, ...filter }: Filter): Detail {
  const on = today();
  const range = resolveRange(dates ?? { kind: 'all' }, on);
  const scope = scopeOf(query);
  const since = recordsBegin(db, scope);
  const lines = ledgerLines(db, {
    ...toLedgerFilter(filter, scope, on),
    ...historyRange(range, on),
  });
  return buildDetail(lines, query, readReference(db, true), { range, on, since });
}

/** How a month or a year went, from one read of it and of all that it is compared with. */
export function readSummary(db: Db, query: SummaryQuery): Summary {
  const on = today();
  const since = recordsBegin(db);
  const lines = ledgerLines(db, { scope: 'reports', ...summaryRange(query, on, since) });
  return buildSummary(lines, query, readReference(db, true), { on, since });
}

/** A report as a file, with the name to save it under. */
export function exportReport(
  db: Db,
  config: ReportConfig,
  filter: Filter,
  layout: ExportLayout,
  compare?: RangeComparison,
): { name: string; text: string } {
  const reference = readReference(db, true);
  const report = readReport(db, config, filter, compare, reference);
  const text = reportCsv(report, layout, today(), reference.categories);
  return { name: reportFileName(report), text };
}

const cursorOf = ({ date, id }: LedgerLine) => `${date}_${id}`;
/** By value and not by position, so that a line that is gone since does not lose the place. */
function placeOf(cursor: string) {
  const [date = '', ...id] = cursor.split('_');
  return { date, id: id.join('_') };
}

const noLines: LedgerSum = { count: 0, amount: 0, kinds: [] };

/**
 * One page of the lines behind a figure. The ledger picks them, so that no page builds the whole report.
 * What all of them come to is worked out once for all pages.
 */
export function readReportLines(
  db: Db,
  config: ReportConfig,
  filter: Filter,
  drill: Drill,
  { cursor, limit }: { cursor?: string; limit: number },
): ReportLinesPage {
  const within = toLedgerFilter(filter, scopeOf(config), today());
  const { from = null, to = null } = within;
  const categories = readCategories(db);
  const figure = figureFilter(config, { categories, tags: db.select().from(tags).all() }, drill);
  const wanted = figure && { ...figure, within };
  const { count, amount, kinds } = wanted
    ? whileSame(db, JSON.stringify(wanted), () => sumLedger(db, wanted))
    : noLines;
  const after = cursor ? placeOf(cursor) : undefined;
  const found = wanted && count > 0 ? latestLines(db, wanted, { after, limit: limit + 1 }) : [];
  const items = found.slice(0, limit);
  const last = items.at(-1);
  return {
    items,
    nextCursor: last && found.length > limit ? cursorOf(last) : null,
    total: { amount: signed(amount, config, drill.part), count },
    kinds,
    range: { from, to },
  };
}
