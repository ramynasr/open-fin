import Papa from 'papaparse';
import { readCsvText } from '../../../shared/csv.ts';
import { idSchema } from '../../../shared/ids.ts';
import { maxOwnFileRows } from '../../../shared/imports.ts';
import { transactionFlags } from '../../../shared/lists.ts';
import { exportColumns } from '../transactions/export.ts';
import { hasManyColumns, refuseHuge } from './csv.ts';
import { refuseFile } from './decode.ts';
import { hideNumber, keyShower } from './keys.ts';
import { splitNames } from './names.ts';
import type { OwnDetails, ParsedRow, ParsedSource } from './parsed.ts';
import { parseDate } from './values.ts';

/*
 * The app's own export, which docs/transaction-export.md describes. Its ids name one transaction for
 * ever and all its columns are known, so nothing is guessed and nothing is asked.
 */

/** Whose ids the rows have, in `transaction_external_ids`. */
export const ownSource = 'open-fin';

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
  // Parts that somebody gave another account or currency in the file are no longer of one split.
  const groups = Map.groupBy(lines, ({ line, splitId, accountKey, currency }) =>
    splitId ? JSON.stringify([splitId, accountKey, currency]) : line,
  );
  return {
    rows: [...groups.values()].map(join),
    ...{ balances: [], periods: [], linesLeftOut: 0 },
    ...{ hasInvestments: false, balanceDisagrees: false },
  };
}

function refuseLong(): never {
  const most = maxOwnFileRows.toLocaleString('en-CA');
  return refuseFile(`This export has more than ${most} lines. Export fewer days at a time.`);
}

interface Line extends Omit<ParsedRow, 'own'>, Omit<OwnDetails, 'parts' | 'isPartial'> {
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
  return {
    line,
    splitId,
    splitAmount: amountIn('Split amount'),
    // The app writes an id there. Anything else can be the number of an account.
    accountKey: idSchema.safeParse(accountId).success ? accountId : keyOf(accountId),
    accountName: accountName && hideNumber(accountName, false),
    currency: text('Currency')?.trim().toUpperCase() ?? null,
    date: /^\d{4}-\d\d-\d\d$/.test(date) ? parseDate(date, 'YMD') : null,
    amount: amountIn('Amount'),
    description: text('Bank text'),
    name: text('Payee'),
    externalId: splitId ?? text('ID'),
    checkNumber: text('Check number'),
    pending: is('Status', 'pending'),
    category: pathOf(text('Category')),
    tags: splitNames(text('Tags') ?? '', ';'),
    notes: text('Notes'),
    splitNotes: text('Split notes'),
    reviewed: is('Reviewed', 'yes'),
    flag: transactionFlags.find((flag) => is('Flag', flag)) ?? null,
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
  const { splitId, splitAmount, splitNotes, reviewed, flag, inPlan, inReports, ...row } = first;
  const own = { reviewed, flag, inPlan, inReports };
  if (lines.length === 1) {
    // A filter can leave one part of a split, which is a transaction like any other here.
    const notes = [row.notes, splitNotes].filter(Boolean).join('\n') || null;
    return { ...row, notes, own: { ...own, parts: [], isPartial: splitId !== null } };
  }
  const parts = lines.flatMap(({ amount, category, tags, notes, inPlan, inReports }) =>
    amount === null ? [] : [{ amount, category, tags, notes, inPlan, inReports }],
  );
  const isRead = parts.length === lines.length;
  const amount = parts.reduce((sum, { amount }) => sum + amount, 0);
  return {
    ...{ ...row, category: null, tags: [], notes: splitNotes },
    amount: isRead ? amount : null,
    // All parts have the day of the split, unless somebody changed some of them in the file.
    date: lines.every(({ date }) => date === row.date) ? row.date : null,
    own: { ...own, parts, isPartial: splitAmount !== null && splitAmount !== amount },
  };
}
