import Papa from 'papaparse';
import { type CsvMapping, type Delimiter, maxFileRows } from '../../../shared/imports.ts';
import { foldText } from '../../../shared/names.ts';
import { refuseFile } from './decode.ts';
import type { ParsedBalance, ParsedRow, ParsedSource } from './parsed.ts';
import { parseAmount, parseDate } from './values.ts';

type Cells = string[];

/** The cells of each line. `preview` reads that many lines only. */
export function readTable(text: string, delimiter: Delimiter, preview = 0): Cells[] {
  // Papa Parse expects the same line end everywhere, also after a last cell in quotes.
  const { data, errors } = Papa.parse<Cells>(text.replaceAll(/\r\n?/g, '\n'), {
    ...{ delimiter, preview, newline: '\n' },
  });
  if (preview) return data;
  const open = errors.find(({ code }) => code === 'MissingQuotes');
  if (open) refuseFile(`The quote that opens in line ${(open.row ?? 0) + 1} never closes`);
  // A quote in the wrong place makes one cell of several lines, and their rows would be lost.
  const wrong = new Set(errors.flatMap(({ code, row }) => (code === 'InvalidQuotes' ? row : [])));
  const swallowed = data.findIndex((cells, index) =>
    cells.some((cell) => cell.includes('\n') && (wrong.has(index) || holdsRow(cell, delimiter))),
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
    .split(/\n+/)
    .slice(1)
    .some((line) => line.includes(delimiter) && /\d[-/.]\d{1,2}[-/.]\d|\d{8}/.test(line));

export const isBlank = (cells: Cells) => cells.every((cell) => cell.trim() === '');

const pendingWords = /pend|en attente|authori[sz]|\bhold\b|en cours/;

export const parseCsv = (table: Cells[], mapping: CsvMapping): ParsedSource =>
  readCsv(table, mapping).source;

/** What the file says, with what `examine` needs to tell whether that is proven. */
export interface CsvReading {
  source: ParsedSource;
  /** One for each row. */
  traces: Trace[];
  /** How the balance column runs in each account. None without such a column. */
  runs: Run[];
}

type Way = 'out' | 'in';

/** Where the direction of an amount comes from. */
export interface Trace {
  /** What its column or its word means in the mapping. Null when only the sign says it. */
  way: Way | null;
  /** The size with the sign it is written with. */
  written: number;
  /** Rows that say the direction in the same way. Null when only the sign does. */
  notation: string | null;
}

export function readCsv(table: Cells[], mapping: CsvMapping): CsvReading {
  const { amount, currency, status, category, tags, notes, externalId, checkNumber } = mapping;
  const rows: ParsedRow[] = [];
  const traces: Trace[] = [];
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
    const read = readAmount(cells, mapping, usual);
    const keys = texts(mapping.accountKey);
    // Several cards are the same number then, and their rows would go to one account.
    if (keys.some((key) => /^\d(?:[.,]\d+)?E\+?\d+$/i.test(key))) {
      refuseFile(
        'A spreadsheet has shortened the account numbers in this file. Download it from your bank again, and do not open it before you import it.',
      );
    }
    rows.push({
      line: index + 1,
      accountKey: keys.join(' '),
      accountName: cell(mapping.accountName),
      currency: read?.currency ?? cell(currency)?.toUpperCase() ?? null,
      date: parseDate(day, mapping.dateOrder),
      amount: read?.amount ?? null,
      description: bankText.join(' ') || null,
      name: names[0] ?? null,
      externalId: cell(externalId),
      checkNumber: cell(checkNumber),
      pending: pendingWords.test(foldText(cell(status) ?? '')),
      category: cell(category),
      tags: (cell(tags) ?? '').split(/[,;]/).flatMap((tag) => tag.trim() || []),
      notes: cell(notes),
    });
    traces.push(read?.trace ?? { way: null, written: 0, notation: null });
    running.push(parseAmount(cell(mapping.balance) ?? '', mapping.decimal));
  }
  const accounts = mapping.balance === null ? [] : followAccounts(rows, running, amount);
  return {
    source: {
      rows,
      balances: accounts.flatMap(({ closing }) => closing ?? []),
      periods: [],
      linesLeftOut,
      hasInvestments: false,
      balanceDisagrees: accounts.some(({ run }) => run.compared > 0 && run.fits.length === 0),
    },
    traces,
    runs: accounts.map(({ run }) => run),
  };
}

/** Never minus zero, which is not equal to zero everywhere. */
const negative = (value: number) => (value === 0 ? 0 : -value);

/** Null when there is nothing, which some files write as a dash. */
export const textOf = (cells: Cells, column: number): string | null => {
  const text = (cells[column] ?? '').trim();
  return /^[-\u2012-\u2015]*$/.test(text) ? null : text;
};

/** Which way the word in the type column goes. */
const wayOf = (cells: Cells, { type, ...words }: { type: number; out: string[]; in: string[] }) => {
  const word = foldText((cells[type] ?? '').trim());
  return (['out', 'in'] as const).find((way) => words[way].some((one) => foldText(one) === word));
};

/** The sign that most sizes for money out carry, and most of those for money in. */
function usualSigns(body: Cells[], { amount, date, decimal }: CsvMapping): Record<Way, 1 | -1> {
  const balance = { out: 0, in: 0 };
  const count = (way: Way | undefined, size: number | null) => {
    if (way && size) balance[way] += Math.sign(size);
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
  return { out: balance.out < 0 ? -1 : 1, in: balance.in < 0 ? -1 : 1 };
}

/** "CR" and "DR" say the direction themselves, so such an amount is never turned round. */
export const markOf = (text: string) => /\d\W*(cr|dr)\W*$/i.exec(text)?.[1]?.toLowerCase();

function readAmount(
  cells: Cells,
  { amount: source, decimal, negate }: CsvMapping,
  usual: Record<Way, 1 | -1>,
): { amount: number; currency?: string; trace: Trace } | null {
  const read = (column: number) => parseAmount(cells[column] ?? '', decimal);
  const plain = (column: number, currency?: string) => {
    const written = read(column);
    if (written === null) return null;
    const isTurned = negate && !markOf(cells[column] ?? '');
    return {
      ...{ amount: isTurned ? negative(written) : written, ...(currency && { currency }) },
      trace: { way: null, written, notation: null },
    };
  };
  const sized = (placed: Way, written: number | null, name: string = placed) => {
    if (written === null) return null;
    const way: Way = negate ? (placed === 'out' ? 'in' : 'out') : placed;
    const size = usual[placed] * written;
    return {
      amount: way === 'out' ? negative(size) : size,
      trace: { way, written, notation: `${name}|${Math.sign(written)}` },
    };
  };
  switch (source?.kind) {
    case undefined:
      return null;
    case 'signed':
      return plain(source.column);
    case 'debitCredit': {
      const found = (['out', 'in'] as const).flatMap((way) => {
        const column = way === 'out' ? source.debit : source.credit;
        return textOf(cells, column) === null ? [] : [{ way, size: read(column) }];
      });
      // Next to a zero, what cannot be read is still an amount that is missing.
      if (found.some(({ size }) => size === null)) return null;
      const [only, ...others] = found.length > 1 ? found.filter(({ size }) => size) : found;
      if (others.length > 0) return null;
      const one = only ?? found[0];
      return one ? sized(one.way, one.size) : null;
    }
    case 'typed': {
      const way = wayOf(cells, source);
      return way ? sized(way, read(source.column), foldText(cells[source.type] ?? '')) : null;
    }
    case 'perCurrency': {
      const found = Object.entries(source.columns).flatMap(([currency, column]) =>
        textOf(cells, column) === null ? [] : [plain(column, currency)],
      );
      if (found.some((one) => one === null)) return null;
      const [only, ...others] = found.length > 1 ? found.filter((one) => one?.amount) : found;
      return only && others.length === 0 ? only : null;
    }
  }
}

/** How a balance column goes with the amounts of one account. */
export interface Run {
  /** The ways in which it does all along. None when it does not. Equal amounts can fit several. */
  fits: { sign: 1 | -1; newest: 'first' | 'last' }[];
  /** How many times money moved between two balances. */
  compared: number;
  /** The rows that it proves in every one of those ways, by their place in the list. */
  checked: number[];
  /** The rows where it does not go with them, when it never does all along. */
  failed: number[];
}

/**
 * Follows a balance from the oldest row to the newest: `sign` is 1 when it goes up with money in,
 * and -1 when it goes down. The days of the file say which end is the oldest, unless they are all the
 * same.
 * Nothing comes before the oldest row, so that one is never proven. Neither is one of several rows
 * under one balance, nor a row after one that cannot be read and has no balance.
 */
export function followBalance(
  rows: { amount: number | null; balance: number | null; date: string | null }[],
  days: string[] = rows.flatMap(({ date }) => date ?? []),
): Run {
  const rises = days.some((day, i) => day > (days[i - 1] ?? day));
  const falls = days.some((day, i) => day < (days[i - 1] ?? day));
  const places = rows.map((_, index) => index);
  const walks = (['last', 'first'] as const).flatMap((newest) => {
    if (newest === 'last' ? falls && !rises : rises && !falls) return [];
    const inOrder = newest === 'last' ? places : places.toReversed();
    return ([1, -1] as const).map((sign) => {
      const walk = { sign, newest, compared: 0, checked: [] as number[], failed: [] as number[] };
      let before: number | null = null;
      let since: number[] = [];
      let sum: number | null = 0;
      for (const place of inOrder) {
        const { amount, balance } = rows[place] as (typeof rows)[number];
        since.push(place);
        sum = sum === null || amount === null ? null : sum + amount;
        if (balance === null) continue;
        if (before !== null && sum !== null) {
          if (sum !== 0 || balance !== before) walk.compared++;
          if (balance !== before + sign * sum) walk.failed.push(...since);
          else if (since.length === 1) walk.checked.push(place);
        }
        [before, since, sum] = [balance, [], 0];
      }
      return walk;
    });
  });
  const compared = Math.max(...walks.map((walk) => walk.compared));
  const fits = walks.filter(({ failed }) => compared > 0 && failed.length === 0);
  const [first, ...others] = fits.map(({ checked }) => new Set(checked));
  const [nearest] = walks.toSorted((a, b) => a.failed.length - b.failed.length);
  return {
    ...{ fits: fits.map(({ sign, newest }) => ({ sign, newest })), compared },
    checked: [...(first ?? [])].filter((place) => others.every((other) => other.has(place))),
    failed: fits.length > 0 ? [] : (nearest?.failed ?? []),
  };
}

/** How the balance of each account runs, with the latest one where that is certain. */
function followAccounts(
  rows: ParsedRow[],
  running: (number | null)[],
  amount: CsvMapping['amount'],
): { run: Run; closing: ParsedBalance | undefined }[] {
  const currencies = amount?.kind === 'perCurrency' ? Object.keys(amount.columns) : [];
  const accounts = new Map<string, number[]>();
  for (const [place, row] of rows.entries()) {
    if (row.pending) continue;
    // An amount that cannot be read has no currency here, and could be in any of the columns.
    const isStray = row.currency === null && currencies.length > 0;
    for (const currency of isStray ? currencies : [row.currency]) {
      const key = `${row.accountKey}|${currency}`;
      const own = accounts.get(key);
      if (own) own.push(place);
      else accounts.set(key, [place]);
    }
  }
  const days = rows.flatMap(({ date }) => date ?? []);
  return [...accounts.values()].map((places) => {
    const own = places.map((place) => ({
      ...(rows[place] as ParsedRow),
      balance: running[place] ?? null,
    }));
    const run = followBalance(own, days);
    const closings = run.fits.map(({ sign, newest }): ParsedBalance | null => {
      const row = newest === 'last' ? own.at(-1) : own[0];
      // The balance of an older row is not the latest one when the newest row cannot be read.
      if (!row || row.date === null || row.amount === null || row.balance === null) return null;
      const { accountKey, currency, date } = row;
      // A balance that goes down with money in says what is owed.
      return { accountKey, currency, date, balance: sign === 1 ? row.balance : -row.balance || 0 };
    });
    const [closing] = closings;
    const isCertain = closings.every(
      (one) => one && one.date === closing?.date && one.balance === closing.balance,
    );
    const inFile = (some: number[]) => some.map((place) => places[place] as number);
    return {
      run: { ...run, checked: inFile(run.checked), failed: inFile(run.failed) },
      closing: (isCertain && closing) || undefined,
    };
  });
}
