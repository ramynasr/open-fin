import type { Db } from '../../../db/client.ts';
import { resolveRange, today } from '../../../shared/dates.ts';
import {
  buildDetail,
  type Detail,
  type DetailQuery,
  historyRange,
} from '../../../shared/detail.ts';
import { type Filter, toLedgerFilter } from '../../../shared/filters.ts';
import type { LedgerLine } from '../../../shared/ledger.ts';
import { categoryKinds } from '../../../shared/lists.ts';
import { type ExportLayout, reportCsv, reportFileName } from '../../../shared/report-table.ts';
import {
  buildReport,
  type Drill,
  periodsShown,
  type Report,
  type ReportConfig,
  type ReportLinesPage,
  reportLines,
  sumLines,
} from '../../../shared/reports.ts';
import { ledgerLines, recordsBegin } from '../../lib/ledger.ts';
import { readReference } from '../reference/service.ts';

/** The one read of a request: every line that counts, whatever the report is about. */
function readLines(db: Db, { excluded }: ReportConfig, filter: Filter) {
  const ledgerFilter = toLedgerFilter(filter, excluded === 'show' ? 'all' : 'reports', today());
  const { from = null, to = null } = ledgerFilter;
  return { lines: ledgerLines(db, ledgerFilter), range: { from, to } };
}

export function readReport(
  db: Db,
  config: ReportConfig,
  filter: Filter,
  reference = readReference(db, true),
): Report {
  const { lines, range } = readLines(db, config, filter);
  const since = recordsBegin(db);
  const periods = periodsShown(lines, config.bucket, range, { on: today(), since });
  return { ...buildReport(lines, config, reference, range, periods), since };
}

/** All about one category, payee or tag, from one read of its months. */
export function readDetail(db: Db, query: DetailQuery, { dates, ...filter }: Filter): Detail {
  const on = today();
  const range = resolveRange(dates ?? { kind: 'all' }, on);
  const scope = query.excluded === 'show' ? 'all' : 'reports';
  const lines = ledgerLines(db, {
    ...toLedgerFilter(filter, scope, on),
    ...historyRange(range, on),
  });
  return buildDetail(lines, query, readReference(db, true), { range, on, since: recordsBegin(db) });
}

/** A report as a file, with the name to save it under. */
export function exportReport(
  db: Db,
  config: ReportConfig,
  filter: Filter,
  layout: ExportLayout,
): { name: string; text: string } {
  const reference = readReference(db, true);
  const report = readReport(db, config, filter, reference);
  const text = reportCsv(report, layout, today(), reference.categories);
  return { name: reportFileName(report), text };
}

const cursorOf = ({ date, id }: LedgerLine) => `${date}_${id}`;

export function readReportLines(
  db: Db,
  config: ReportConfig,
  filter: Filter,
  drill: Drill,
  { cursor, limit }: { cursor?: string; limit: number },
): ReportLinesPage {
  const { lines, range } = readLines(db, config, filter);
  const found = reportLines(lines, config, readReference(db, true), drill).reverse();
  // By value and not by position, so that a line that is gone since does not lose the place.
  const rest = cursor ? found.filter((line) => cursorOf(line) < cursor) : found;
  const items = rest.slice(0, limit);
  const last = items.at(-1);
  return {
    items,
    nextCursor: last && rest.length > limit ? cursorOf(last) : null,
    total: { amount: sumLines(found, config, drill.part), count: found.length },
    kinds: categoryKinds.filter((kind) => found.some((line) => line.kind === kind)),
    range,
  };
}
