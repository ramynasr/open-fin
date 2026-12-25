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
  if (preview) return data;
  const open = errors.find(({ code }) => code === 'MissingQuotes');
  if (open) refuseFile(`The quote that opens in line ${(open.row ?? 0) + 1} never closes`);
  // A quote in the wrong place makes one cell of several lines, and their rows would be lost.
  const wrong = new Set(errors.flatMap(({ code, row }) => (code === 'InvalidQuotes' ? row : [])));
  const swallowed = data.findIndex((cells, index) =>
    cells.some((cell) => /[\r\n]/.test(cell) && (wrong.has(index) || holdsRow(cell, delimiter))),
  );
  if (swallowed >= 0) refuseFile(`A quote in line ${swallowed + 1} is not where it belongs`);
  if (data.length > maxFileRows + 1000) {
    refuseFile(
      `This file has more than ${maxFileRows.toLocaleString('en-CA')} lines. Split it up.`,
    );
  }
  return data;
}

/** Whether a line within a cell looks like a row of its own. */
const holdsRow = (cell: string, delimiter: Delimiter) =>
  cell
    .split(/[\r\n]+/)
    .slice(1)
    .some((line) => line.includes(delimiter) && /\d[-/.]\d{1,2}[-/.]\d|\d{8}/.test(line));

export const isBlank = (cells: Cells) => cells.every((cell) => cell.trim() === '');

const pendingWords = /pend|en attente|authori[sz]|\bhold\b|en cours/;

export const parseCsv = (table: Cells[], mapping: CsvMapping): ParsedSource =>
  readCsv(table, mapping).source;

/** What the file says, and how sure its amounts are. See `detectSign`. */
export interface CsvReading {
  source: ParsedSource;
  /** For each account with a balance column, the ways that the balance goes with the amounts. */
  directions: Direction[][];
  /** A column of sizes has some with a minus and some without. */
  hasMixedSigns: boolean;
}

export function readCsv(table: Cells[], mapping: CsvMapping): CsvReading {
  const { amount, currency, status, category, tags, notes, externalId, checkNumber } = mapping;
  const rows: ParsedRow[] = [];
  const running: (number | null)[] = [];
  let linesLeftOut = 0;
  const first = mapping.skipRows + (mapping.hasHeader ? 1 : 0);
  const usual = usualSigns(table.slice(first), mapping);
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
    const read = readAmount(cells, amount, mapping.decimal, usual);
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
  const accounts = mapping.balance === null ? [] : runningBalances(rows, running);
  return {
    source: {
      rows,
      balances: accounts.flatMap(({ closing }) => closing ?? []),
      periods: [],
      linesLeftOut,
      hasInvestments: false,
      balanceDisagrees: accounts.some(({ directions }) => directions.length === 0),
    },
    directions: accounts.map(({ directions }) => directions),
    hasMixedSigns: usual.isMixed,
  };
}

/** Never minus zero, which is not equal to zero everywhere. */
const negative = (value: number) => (value === 0 ? 0 : -value);

/** Null when there is nothing, which some files write as a dash. */
const textOf = (cells: Cells, column: number) => {
  const text = (cells[column] ?? '').trim();
  return /^[-\u2012-\u2015]*$/.test(text) ? null : text;
};

/** Which way the word in the type column goes. */
const wayOf = (cells: Cells, { type, ...words }: { type: number; out: string[]; in: string[] }) => {
  const word = foldText((cells[type] ?? '').trim());
  return (['out', 'in'] as const).find((way) => words[way].some((one) => foldText(one) === word));
};

interface UsualSigns {
  /** 1, or -1 where the sizes for this way are written with a minus. */
  out: number;
  in: number;
  isMixed: boolean;
}

/** The sign that most sizes for money out carry, and most of those for money in. */
function usualSigns(body: Cells[], { amount, date, decimal }: CsvMapping): UsualSigns {
  const negatives = { out: 0, in: 0 };
  const positives = { out: 0, in: 0 };
  const count = (way: 'out' | 'in' | undefined, size: number | null) => {
    if (way && size) (size < 0 ? negatives : positives)[way]++;
  };
  if (amount?.kind === 'debitCredit' || amount?.kind === 'typed') {
    for (const cells of body) {
      if (!/\d/.test(cells[date ?? -1] ?? '')) continue;
      const read = (column: number) => parseAmount(cells[column] ?? '', decimal);
      if (amount.kind === 'typed') count(wayOf(cells, amount), read(amount.column));
      else {
        count('out', read(amount.debit));
        count('in', read(amount.credit));
      }
    }
  }
  const usual = (way: 'out' | 'in') => (negatives[way] > positives[way] ? -1 : 1);
  return {
    out: usual('out'),
    in: usual('in'),
    isMixed: (['out', 'in'] as const).some((way) => negatives[way] > 0 && positives[way] > 0),
  };
}

function readAmount(
  cells: Cells,
  source: CsvMapping['amount'],
  decimal: '.' | ',',
  usual: UsualSigns,
): { amount: number; currency?: string } | null {
  const read = (column: number) => parseAmount(cells[column] ?? '', decimal);
  const plain = (amount: number | null) => (amount === null ? null : { amount });
  const sized = (way: 'out' | 'in', size: number | null) =>
    plain(size && (way === 'out' ? -usual.out : usual.in) * size);
  switch (source?.kind) {
    case undefined:
      return null;
    case 'signed':
      return plain(read(source.column));
    case 'debitCredit': {
      const found = (['out', 'in'] as const).flatMap((way) => {
        const column = way === 'out' ? source.debit : source.credit;
        return textOf(cells, column) === null ? [] : [{ way, size: read(column) }];
      });
      // Next to a zero, what cannot be read is still an amount that is missing.
      if (found.some(({ size }) => size === null)) return null;
      const [only, ...others] = found.filter(({ size }) => size);
      if (others.length > 0) return null;
      return only ? sized(only.way, only.size) : plain(found[0]?.size ?? null);
    }
    case 'typed': {
      const way = wayOf(cells, source);
      return way ? sized(way, read(source.column)) : null;
    }
    case 'perCurrency': {
      const found = Object.entries(source.columns).flatMap(([currency, column]) =>
        textOf(cells, column) === null ? [] : [{ amount: read(column), currency }],
      );
      if (found.some(({ amount }) => amount === null)) return null;
      const [only, ...others] = found.length > 1 ? found.filter(({ amount }) => amount) : found;
      return only && others.length === 0 ? { ...only, amount: only.amount as number } : null;
    }
  }
}

/** Whether money in makes a balance go up (1) or down (-1), and which end of the file is newest. */
export interface Direction {
  sign: 1 | -1;
  newest: 'first' | 'last';
}

/**
 * The ways in which a balance column goes with the amounts all along. None when it does not. Equal
 * amounts fit more than one way, and then the dates decide, unless they are all the same.
 */
export function runningDirections(
  rows: { amount: number; balance: number; date: string }[],
): Direction[] {
  if (rows.length < 2) return [];
  type Row = (typeof rows)[number];
  const pairs = rows.slice(1).map((row, index) => [rows[index] as Row, row] as const);
  const rises = pairs.some(([a, b]) => a.date < b.date);
  const falls = pairs.some(([a, b]) => a.date > b.date);
  return (['last', 'first'] as const).flatMap((newest) => {
    if (newest === 'last' ? falls && !rises : rises && !falls) return [];
    return ([1, -1] as const).flatMap((sign) => {
      const follows = pairs.every(([upper, lower]) => {
        const [from, to] = newest === 'last' ? [upper, lower] : [lower, upper];
        return to.balance === from.balance + sign * to.amount;
      });
      return follows ? [{ sign, newest }] : [];
    });
  });
}

/** How the balance of each account runs, with the latest one where that is certain. */
function runningBalances(rows: ParsedRow[], running: (number | null)[]) {
  const known = rows.flatMap((row, index) => {
    const balance = running[index] ?? null;
    if (row.pending || row.amount === null || row.date === null || balance === null) return [];
    return [{ ...row, amount: row.amount, date: row.date, balance }];
  });
  const accounts = Map.groupBy(known, (row) => `${row.accountKey}|${row.currency}`);
  return [...accounts.values()].flatMap((own) => {
    if (own.length < 2) return [];
    const directions = runningDirections(own);
    const closings = directions.flatMap(({ sign, newest }): ParsedBalance[] => {
      const row = newest === 'last' ? own.at(-1) : own[0];
      if (!row) return [];
      const { accountKey, currency, date } = row;
      // A balance that goes down with money in says what is owed.
      return [
        { accountKey, currency, date, balance: sign === 1 ? row.balance : -row.balance || 0 },
      ];
    });
    const [closing] = closings;
    const isCertain = closings.every(
      ({ date, balance }) => date === closing?.date && balance === closing.balance,
    );
    return [{ directions, closing: isCertain ? closing : undefined }];
  });
}
