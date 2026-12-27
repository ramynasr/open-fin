import Papa from 'papaparse';
import { readCsvText } from '../../../shared/csv.ts';
import { isoDate } from '../../../shared/dates.ts';
import { idSchema } from '../../../shared/ids.ts';
import { maxOwnFileRows } from '../../../shared/imports.ts';
import { transactionFlags } from '../../../shared/lists.ts';
import { longestPayeeName } from '../../../shared/payees.ts';
import { exportColumns } from '../transactions/export.ts';
import { hasManyColumns, refuseHuge } from './csv.ts';
import { refuseFile } from './decode.ts';
import { hideNumber, keyShower } from './keys.ts';
import { splitNames } from './names.ts';
import type { OwnDetails, ParsedRow, ParsedSource } from './parsed.ts';

/*
 * The app's own export, which docs/transaction-export.md describes. Its ids name one transaction for
 * ever and all its columns are known, so nothing is guessed and nothing is asked.
 */

/** Whose ids the rows have, in `transaction_external_ids`. */
export const ownSource = 'open-fin';

/**
 * The ids that an earlier transaction of the same purchase had here, before it was gone for good and added
 * again. They are apart, because an id of `ownSource` says that this very row came from an export.
 */
export const formerSource = 'open-fin:was';

const names = exportColumns.map(([name]) => name);
/** The columns that every export has. Later ones come after these. */
const header = names.slice(0, names.indexOf('Transfer ID') + 1).join(',');

export const isOwnExport = (text: string) =>
  text.startsWith(header) && [undefined, ',', '\r', '\n'].includes(text[header.length]);

/** Names that no bank uses for its columns. */
const ownNames = ['In plan', 'In reports', 'Split ID', 'Account ID', 'Transfer ID'];

/**
 * An export that a spreadsheet saved with other separators or columns. Read as the file of a bank,
 * each part of a split would be a transaction, and those that are here would come in once more.
 */
export function refuseChangedExport(text: string) {
  const first =
    text
      .trimStart()
      .slice(0, 5000)
      .split(/[\r\n]/, 1)[0] ?? '';
  const cells = new Set(first.split(/[,;\t|]/).map((cell) => cell.replaceAll('"', '').trim()));
  if (ownNames.filter((name) => cells.has(name)).length < 3) return;
  refuseFile(
    'This is an export of Open Fin that another program has saved in another way. Export it again, and do not open it before you import it.',
  );
}

/** Lines that can be empty, besides those that count. */
const spareLines = 1000;

export function parseOwn(text: string): ParsedSource {
  refuseHuge(text, maxOwnFileRows);
  if (hasManyColumns(text, ',')) refuseFile('This file has too many columns');
  // A line end inside a cell is part of its text, so all have to stay as they are.
  const newline = (/\r\n|\r|\n/.exec(text)?.[0] ?? '\r\n') as '\r\n' | '\r' | '\n';
  // It stops there, so that a file with too many lines never is in memory as a whole.
  const preview = maxOwnFileRows + spareLines;
  const { data, errors } = Papa.parse<string[]>(text, { delimiter: ',', newline, preview });
  const wrong = errors.find(({ type }) => type === 'Quotes');
  if (wrong) refuseFile(`A quote in row ${(wrong.row ?? 0) + 1} is not where it belongs`);
  const [columns = [], ...body] = data;
  if (data.length >= preview) refuseLong();
  const keyOf = keyShower();
  const lines = body.flatMap((cells, index): Line[] => {
    if (cells.every((cell) => cell.trim() === '')) return [];
    if (cells.length !== columns.length) {
      refuseFile(`Row ${index + 2} of this export is not complete. Export it again.`);
    }
    return [readLine(cells, index + 2, keyOf)];
  });
  if (lines.length > maxOwnFileRows) refuseLong();
  const once = withoutRepeats(lines, (line) => data[line - 1] ?? []);
  const groups = Map.groupBy(once, ({ line, splitId }) => splitId ?? line);
  return {
    rows: [...groups.values()].map(join),
    ...{ balances: [], periods: [], linesLeftOut: 0 },
    ...{ hasInvestments: false, balanceDisagrees: false },
  };
}

/**
 * Each line once, as two exports that were put together can both have it. When they do not say the
 * same of a transaction, nothing tells which of them is right, so the file is refused.
 */
function withoutRepeats(lines: Line[], cellsOf: (line: number) => string[]): Line[] {
  const contentOf = ({ line }: Line) => JSON.stringify(cellsOf(line).map((cell) => cell.trim()));
  const once: Line[] = [];
  const unclear: Line[][] = [];
  for (const [id, same] of Map.groupBy(lines, ({ id, line }) => id ?? line)) {
    const [first, ...others] = same as [Line, ...Line[]];
    once.push(...(typeof id === 'string' ? [first] : same));
    if (others.length > 0 && new Set(same.map(contentOf)).size > 1) unclear.push(same);
  }
  const placeOf = new Map(once.map((line, place) => [line, place]));
  const known = new Set(unclear.flat());
  for (const [id, own] of Map.groupBy(once, ({ externalId }) => externalId)) {
    if (id === null || own.length === 1 || own.some((line) => known.has(line))) continue;
    if (!isOneSplit(own, placeOf)) unclear.push(own);
  }
  if (unclear.length > 0) refuseUnclear(unclear);
  return once;
}

/** Whether lines with different ids are parts of the same split, as it was at one time. */
function isOneSplit(lines: Line[], placeOf: Map<Line, number>): boolean {
  const [{ splitId, accountKey, currency, splitAmount }] = lines as [Line];
  const isAlike = lines.every(
    (line) =>
      line.splitId === splitId &&
      line.accountKey === accountKey &&
      line.currency === currency &&
      line.splitAmount === splitAmount,
  );
  if (!splitId || !isAlike) return false;
  // Such a split cannot be read anyway, and says so.
  if (lines.some(({ amount }) => amount === null)) return true;
  let sum = 0;
  const sums = lines.map(({ amount }) => (sum += amount ?? 0));
  if (sum === splitAmount) return true;
  // A filter leaves some parts, one after another. More of them after the whole amount, or in
  // another place, are those of a time when it was split in another way.
  const [start = 0] = lines.map((line) => placeOf.get(line) ?? 0);
  const isTogether = lines.every((line, index) => placeOf.get(line) === start + index);
  return isTogether && (splitAmount === null || !sums.includes(splitAmount));
}

function refuseUnclear(unclear: Line[][]): never {
  const most = 5;
  const rows = unclear
    .map((lines) => lines.map(({ line }) => line).sort((a, b) => a - b))
    .sort(([a = 0], [b = 0]) => a - b)
    .slice(0, most)
    .map((lines) => `rows ${lines.slice(0, -1).join(', ')} and ${lines.at(-1)}`);
  const more = unclear.length > most ? `; and ${unclear.length - most} more` : '';
  return refuseFile(
    `This export has a transaction more than once, and not the same each time: ${rows.join('; ')}${more}. Remove the rows that are out of date, or export those days again.`,
  );
}

function refuseLong(): never {
  const most = maxOwnFileRows.toLocaleString('en-CA');
  return refuseFile(`This export has more than ${most} lines. Export fewer days at a time.`);
}

interface Line extends Omit<ParsedRow, 'own'>, Omit<OwnDetails, 'parts' | 'isPartial'> {
  /** Of the line itself, which can be a part. */
  id: string | null;
  splitId: string | null;
  /** Of the whole split. Null in an export from before it was there. */
  splitAmount: number | null;
  /** Of the whole split. */
  splitNotes: string | null;
}

function readLine(cells: string[], line: number, keyOf: (key: string) => string): Line {
  const raw = (name: string) => cells[names.indexOf(name)] ?? '';
  const text = (name: string) => readCsvText(raw(name)) || null;
  const is = (name: string, word: string) => raw(name).trim().toLowerCase() === word;
  // A spreadsheet can have written the days and the amounts another way. Those are not guessed at.
  const date = raw('Date').trim();
  // Never minus zero.
  const amountIn = (name: string) =>
    /^-?\d{1,13}(?:\.\d{1,2})?$/.test(raw(name).trim())
      ? Math.round(Number(raw(name)) * 100) || 0
      : null;
  const splitId = text('Split ID');
  const accountId = text('Account ID') ?? '';
  const accountName = text('Account');
  const transferId = idSchema.safeParse(text('Transfer ID'));
  return {
    line,
    id: text('ID'),
    splitId,
    splitAmount: amountIn('Split amount'),
    // The app writes an id there. Anything else can be the number of an account.
    accountKey: idSchema.safeParse(accountId).success ? accountId : keyOf(accountId),
    accountName: accountName && hideNumber(accountName, false),
    currency: text('Currency')?.trim().toUpperCase() ?? null,
    // The years that a bank writes are guessed at, and here there is nothing to guess.
    date: isoDate.safeParse(date).data ?? null,
    amount: amountIn('Amount'),
    description: text('Bank text'),
    name: text('Payee')?.slice(0, longestPayeeName).toWellFormed() ?? null,
    externalId: splitId ?? text('ID'),
    checkNumber: text('Check number'),
    pending: is('Status', 'pending'),
    category: pathOf(text('Category')),
    tags: splitNames(text('Tags') ?? '', ';'),
    notes: text('Notes'),
    splitNotes: text('Split notes'),
    reviewed: is('Reviewed', 'yes'),
    flag: transactionFlags.find((flag) => is('Flag', flag)) ?? null,
    transferId: transferId.success ? transferId.data : null,
    inPlan: !is('In plan', 'no'),
    inReports: !is('In reports', 'no'),
  };
}

/** Outside quotation marks, a colon or a slash would part the name of one level in two. */
const pathOf = (cell: string | null) =>
  cell && !/>|^"/.test(cell) && /:| \/ /.test(cell) ? `"${cell}"` : cell;

/** The transaction of one line, or of all the lines of a split. */
function join(lines: Line[]): ParsedRow {
  const [first] = lines as [Line];
  const {
    id: _,
    splitId,
    splitAmount,
    splitNotes,
    reviewed,
    flag,
    transferId,
    inPlan,
    inReports,
    ...row
  } = first;
  const own = { reviewed, flag, inPlan, inReports };
  if (lines.length === 1) {
    // A filter can leave one part of a split, which is a transaction like any other here.
    const notes = [row.notes, splitNotes].filter(Boolean).join('\n') || null;
    return { ...row, notes, own: { ...own, transferId, parts: [], isPartial: splitId !== null } };
  }
  const parts = lines.flatMap(({ amount, category, tags, notes, transferId, inPlan, inReports }) =>
    amount === null ? [] : [{ amount, category, tags, notes, transferId, inPlan, inReports }],
  );
  const isRead = parts.length === lines.length;
  const amount = parts.reduce((sum, { amount }) => sum + amount, 0);
  return {
    ...{ ...row, category: null, tags: [], notes: splitNotes },
    amount: isRead ? amount : null,
    // All parts have the day of the split, unless somebody changed some of them in the file.
    date: lines.every(({ date }) => date === row.date) ? row.date : null,
    own: {
      ...own,
      transferId: null,
      parts,
      isPartial: splitAmount !== null && splitAmount !== amount,
    },
  };
}
