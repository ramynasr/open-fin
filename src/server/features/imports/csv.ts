import Papa from 'papaparse';
import { type CsvMapping, type Delimiter, maxFileRows } from '../../../shared/imports.ts';
import { foldText } from '../../../shared/names.ts';
import { refuseFile } from './decode.ts';
import type { ParsedBalance, ParsedRow, ParsedSource } from './parsed.ts';
import { parseAmount, parseDate } from './values.ts';

type Cells = string[];

/** The cells of each line. `preview` reads that many lines only. */
export function readTable(text: string, delimiter: Delimiter, preview = 0): Cells[] {
  const { data, errors } = Papa.parse<Cells>(text, { delimiter, preview });
  const open = errors.find(({ code }) => code === 'MissingQuotes');
  if (open && !preview)
    refuseFile(`The quote that opens in line ${(open.row ?? 0) + 1} never closes`);
  if (data.length > maxFileRows + 1000) {
    refuseFile(
      `This file has more than ${maxFileRows.toLocaleString('en-CA')} lines. Split it up.`,
    );
  }
  return data;
}

export const isBlank = (cells: Cells) => cells.every((cell) => cell.trim() === '');

const pendingWords = /pend|en attente|authori[sz]|\bhold\b|en cours/;

export function parseCsv(table: Cells[], mapping: CsvMapping): ParsedSource {
  const { amount, currency, status, category, tags, notes, externalId, checkNumber } = mapping;
  const rows: ParsedRow[] = [];
  const running: (number | null)[] = [];
  let linesLeftOut = 0;
  const first = mapping.skipRows + (mapping.hasHeader ? 1 : 0);
  for (const [index, cells] of table.entries()) {
    if (index < first || isBlank(cells)) continue;
    const cell = (column: number | null) =>
      column === null ? null : (cells[column] ?? '').trim() || null;
    const texts = (columns: number[]) => columns.flatMap((column) => cell(column) ?? []);
    const day = cell(mapping.date) ?? '';
    // Totals and remarks have words or nothing where the date should be.
    if (!/\d/.test(day)) {
      linesLeftOut++;
      continue;
    }
    const bankText = [...new Set([...texts(mapping.payee), ...texts(mapping.memo)])];
    const names = mapping.memoAsPayee
      ? [...texts(mapping.memo), ...bankText]
      : texts(mapping.payee);
    const read = readAmount(cells, amount, mapping.decimal);
    rows.push({
      line: index + 1,
      accountKey: texts(mapping.accountKey).join(' '),
      currency: read?.currency ?? cell(currency)?.toUpperCase() ?? null,
      date: parseDate(day, mapping.dateOrder),
      amount: read && (mapping.negate ? negative(read.amount) : read.amount),
      description: bankText.join(' ') || null,
      name: names[0] ?? null,
      externalId: cell(externalId),
      checkNumber: cell(checkNumber),
      pending: pendingWords.test(foldText(cell(status) ?? '')),
      category: cell(category),
      tags: (cell(tags) ?? '').split(/[,;]/).flatMap((tag) => tag.trim() || []),
      notes: cell(notes),
    });
    running.push(parseAmount(cell(mapping.balance) ?? '', mapping.decimal));
  }
  const balances = mapping.balance === null ? [] : closingBalances(rows, running, mapping.negate);
  return {
    rows,
    balances: balances.filter((balance) => balance !== null),
    periods: [],
    linesLeftOut,
    hasInvestments: false,
    balanceDisagrees: balances.includes(null),
  };
}

/** Never minus zero, which is not equal to zero everywhere. */
const negative = (value: number) => (value === 0 ? 0 : -value);

function readAmount(
  cells: Cells,
  source: CsvMapping['amount'],
  decimal: '.' | ',',
): { amount: number; currency?: string } | null {
  const read = (column: number | undefined) =>
    column === undefined ? null : parseAmount(cells[column] ?? '', decimal);
  const plain = (amount: number | null) => (amount === null ? null : { amount });
  switch (source?.kind) {
    case undefined:
      return null;
    case 'signed':
      return plain(read(source.column));
    case 'debitCredit': {
      const [debit, credit] = [read(source.debit), read(source.credit)];
      if (debit && credit) return null;
      if (debit) return { amount: -Math.abs(debit) };
      return plain(credit === null ? debit : Math.abs(credit));
    }
    case 'typed': {
      const size = read(source.column);
      const type = foldText((cells[source.type] ?? '').trim());
      const isOut = source.out.some((word) => foldText(word) === type);
      return plain(size === null ? null : isOut ? negative(Math.abs(size)) : Math.abs(size));
    }
    case 'perCurrency': {
      const found = Object.entries(source.columns).flatMap(([currency, column]) => {
        const amount = read(column);
        return amount === null ? [] : [{ amount, currency }];
      });
      const [only, ...others] = found.length > 1 ? found.filter(({ amount }) => amount) : found;
      return only && others.length === 0 ? only : null;
    }
  }
}

/**
 * How a balance column goes with the amounts: read downwards or upwards, and with money in making it
 * go up (1) or down (-1). Null when it does neither all the way.
 */
export function runningDirection(amounts: number[], balances: number[]) {
  if (amounts.length < 2) return null;
  for (const sign of [1, -1] as const) {
    const follows = (from: number, to: number) =>
      (balances[to] as number) === (balances[from] as number) + sign * (amounts[to] as number);
    const pairs = amounts.slice(1).map((_, index) => index);
    if (pairs.every((index) => follows(index, index + 1))) return { sign, newest: 'last' as const };
    if (pairs.every((index) => follows(index + 1, index)))
      return { sign, newest: 'first' as const };
  }
  return null;
}

/** The latest balance of each account, or null where the column does not agree with the amounts. */
function closingBalances(rows: ParsedRow[], running: (number | null)[], isNegated: boolean) {
  const known = rows.flatMap((row, index) => {
    const balance = running[index] ?? null;
    if (row.pending || row.amount === null || row.date === null || balance === null) return [];
    return [{ ...row, amount: row.amount, date: row.date, balance }];
  });
  const accounts = Map.groupBy(known, (row) => `${row.accountKey}|${row.currency}`);
  return [...accounts.values()].flatMap((own): (ParsedBalance | null)[] => {
    const newest = own.at(-1);
    if (own.length < 2 || !newest) return [];
    const found = runningDirection(
      own.map(({ amount }) => amount),
      own.map(({ balance }) => balance),
    );
    if (!found) return [null];
    const row = found.newest === 'last' ? newest : (own[0] as typeof newest);
    const { accountKey, currency, date } = row;
    // With the amounts turned round, a balance that still goes the other way says what is owed.
    const isOwed = isNegated && found.sign === -1;
    const balance = isOwed ? negative(row.balance) : row.balance;
    return [{ accountKey, currency, date, balance }];
  });
}
