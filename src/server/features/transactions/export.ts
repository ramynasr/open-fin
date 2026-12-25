import type { Db } from '../../../db/client.ts';
import { accounts, categories, tags, transactions } from '../../../db/schema/index.ts';
import { type CsvCell, csvLine, csvStart } from '../../../shared/csv.ts';
import type { BulkTarget } from '../../../shared/transactions.ts';
import { inIds } from '../../lib/in-ids.ts';
import { type LedgerFilter, type LedgerLine, ledgerLines } from '../../lib/ledger.ts';
import { readTransfers } from './links.ts';
import { ledgerFilterOf } from './read.ts';

interface Whole {
  amount: number;
  notes: string | null;
  checkNumber: string | null;
}

/** What a cell can need besides the line itself. */
interface Names {
  account: Map<string, string>;
  category: Map<string, string>;
  tag: Map<string, string>;
  /** The transaction behind a line, which for a part is the whole split. */
  whole: Map<string, Whole>;
  /** By the id of a line, its link to the other side of a transfer. */
  transfer: Map<string, { id: string }>;
}

/**
 * Several names in one cell. One that holds the separator, or a quotation mark, is in quotation
 * marks with those inside it doubled, as CSV itself does it. So it never reads as two.
 */
const joinNames = (names: (string | undefined)[], separator: ';' | '>'): string | null =>
  names
    .map((name = '') =>
      name.includes(separator) || name.includes('"') ? `"${name.replaceAll('"', '""')}"` : name,
    )
    .join(separator === ';' ? '; ' : ' > ') || null;

const yesOrNo = (value: boolean) => (value ? 'yes' : 'no');

/** The columns of the file, which docs/transaction-export.md describes. Add new ones at the end. */
export const exportColumns: [name: string, cell: (line: LedgerLine, names: Names) => CsvCell][] = [
  ['Date', (line) => line.date],
  ['Payee', (line) => line.payeeName],
  [
    'Category',
    (line, { category }) =>
      joinNames(
        line.categoryPath.map((id) => category.get(id)),
        '>',
      ),
  ],
  ['Amount', (line) => ({ amount: line.amount })],
  ['Currency', (line) => line.currency],
  ['Account', (line, { account }) => account.get(line.accountId) ?? null],
  ['Tags', (line, { tag }) => joinNames(line.tagIds.map((id) => tag.get(id) ?? '').sort(), ';')],
  ['Notes', (line) => line.notes],
  ['Split notes', (line, { whole }) => (line.parentId && whole.get(line.parentId)?.notes) || null],
  ['Status', (line) => line.status],
  ['Reviewed', (line) => yesOrNo(line.reviewed)],
  ['Flag', (line) => line.flag],
  ['In plan', (line) => yesOrNo(line.inPlan)],
  ['In reports', (line) => yesOrNo(line.inReports)],
  ['Bank text', (line) => line.originalDescription],
  ['Check number', (line, { whole }) => whole.get(line.transactionId)?.checkNumber ?? null],
  ['ID', (line) => line.id],
  ['Split ID', (line) => line.parentId],
  ['Account ID', (line) => line.accountId],
  ['Transfer ID', (line, { transfer }) => transfer.get(line.id)?.id ?? null],
  [
    'Split amount',
    (line, { whole }) => {
      const split = line.parentId && whole.get(line.parentId);
      return split ? { amount: split.amount } : null;
    },
  ],
];

const rowsAtOnce = 1000;

/**
 * The lines a filter finds as a CSV file, oldest first, with the parts of a split together. All of
 * them are read before the first is sent, so that a change made meanwhile cannot leave half of
 * itself in the file; the text is only made as fast as it is taken.
 */
export const exportTransactions = (db: Db, filter: LedgerFilter): ReadableStream<Uint8Array> =>
  writeLines(db, ledgerLines(db, filter));

/** The same for selected rows. What was deleted since is left out. */
export function exportTarget(db: Db, target: BulkTarget): ReadableStream<Uint8Array> {
  // The id of a part finds that part alone, as for the other actions on a selection.
  if (target.kind === 'rows') {
    return exportTransactions(db, { scope: 'all', transactionIds: target.ids });
  }
  const { filter, view, except } = target;
  const left = new Set(except);
  const lines = ledgerLines(db, ledgerFilterOf({ ...filter, view }));
  return writeLines(
    db,
    lines.filter((line) => !left.has(line.transactionId)),
  );
}

function writeLines(db: Db, found: LedgerLine[]): ReadableStream<Uint8Array> {
  const lines = found.sort(
    (a, b) =>
      compare(a.date, b.date) || compare(a.transactionId, b.transactionId) || compare(a.id, b.id),
  );
  const names = readNames(db, lines);
  const encoder = new TextEncoder();
  let next = 0;
  return new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(csvStart + csvLine(exportColumns.map(([name]) => name))));
    },
    pull(controller) {
      const rows = lines.slice(next, next + rowsAtOnce);
      next += rowsAtOnce;
      const write = (line: LedgerLine) =>
        csvLine(exportColumns.map(([, cell]) => cell(line, names)));
      if (rows.length > 0) controller.enqueue(encoder.encode(rows.map(write).join('')));
      if (next >= lines.length) controller.close();
    },
  });
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function readNames(db: Db, lines: LedgerLine[]): Names {
  const byId = (table: typeof accounts | typeof categories | typeof tags) =>
    new Map(
      db
        .select({ id: table.id, name: table.name })
        .from(table)
        .all()
        .map(({ id, name }) => [id, name]),
    );
  const { id, amount, notes, checkNumber } = transactions;
  const behind = [...new Set(lines.map((line) => line.transactionId))];
  const whole = db
    .select({ id, amount, notes, checkNumber })
    .from(transactions)
    .where(inIds(id, behind));
  return {
    account: byId(accounts),
    category: byId(categories),
    tag: byId(tags),
    whole: new Map(whole.all().map((row) => [row.id, row])),
    transfer: readTransfers(
      db,
      lines.map((line) => line.id),
    ),
  };
}
