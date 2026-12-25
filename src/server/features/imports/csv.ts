import Papa from 'papaparse';
import {
  type CsvMapping,
  type Delimiter,
  dateOrders,
  delimiters,
  type FileAccount,
  maxFileRows,
} from '../../../shared/imports.ts';
import { foldText } from '../../../shared/names.ts';
import { refuseFile } from './decode.ts';
import { keyShower } from './keys.ts';
import type { ParsedBalance, ParsedRow, ParsedSource } from './parsed.ts';
import { parseAmount, parseDate } from './values.ts';

type Cells = string[];

/** A mapping has room for 200 columns, and a file with a cell of text can have more commas. */
const maxMarksInLine = 5000;

/** Files that would take a lot of time or memory before anybody could tell what is in them. */
function refuseHuge(text: string) {
  const [end, ...marks] = ['\n', ...delimiters].map((one) => one.charCodeAt(0));
  let [lines, count] = [0, 0];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === end) [lines, count] = [lines + 1, 0];
    else if (marks.includes(code)) count++;
    if (count > maxMarksInLine) refuseFile('This file has too many columns');
  }
  if (lines > 10 * maxFileRows) refuseFile('This file has too many lines');
}

/** The cells of each line. `preview` reads that many lines only. */
export function readTable(text: string, delimiter: Delimiter, preview = 0): Cells[] {
  refuseHuge(text);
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

/** Whether a cell of several lines has the end of a row in it, or the start of another. */
function holdsRow(cell: string, delimiter: Delimiter): boolean {
  const [first = [], ...others] = cell
    .split(/\n+/)
    .map((line) => line.split(delimiter).map((text) => text.replaceAll('"', '').trim()));
  const isNumber = (text: string) => /\d/.test(text) && parseAmount(text, '.') !== null;
  const isDay = (text: string) => dateOrders.some((order) => parseDate(text, order));
  return (
    others.length > 0 &&
    (first.slice(1).some(isNumber) ||
      others.some(
        (cells) => cells.length > 1 && cells.some((text) => isDay(text) || isNumber(text)),
      ))
  );
}

export const isBlank = (cells: Cells) => cells.every((cell) => cell.trim() === '');

const pendingWords = /pend|en attente|authori[sz]|\bhold\b|en cours/;

export const parseCsv = (table: Cells[], mapping: CsvMapping): ParsedSource =>
  readCsv(table, mapping).source;

/** What the file says, with what `examine` needs to tell whether that is proven. */
export interface CsvReading {
  source: ParsedSource;
  /** One for each row. */
  traces: Trace[];
  accounts: AccountReading[];
  /** The lines that are no rows, because they have no day or stand above the first row. */
  leftOut: number[];
}

type Way = 'out' | 'in';

/** Where the amount of a row and its direction come from. */
export interface Trace {
  /** The column that holds the amount. Null when it cannot be read. */
  column: number | null;
  /** What its column or its word means in the mapping. Null when only the sign says it. */
  way: Way | null;
  /** The size with the sign it is written with. */
  written: number;
  /**
   * `wide`: more cells than the columns, so none of them can be trusted. `uneven`: more or fewer
   * than the other rows, but nothing beyond the columns.
   */
  shape: 'wide' | 'uneven' | null;
}

/** The rows of one account in the file, and how its balance runs. */
export interface AccountReading extends FileAccount {
  /** By their place in the list, also those that are pending. */
  places: number[];
  /** Null without a column for the balance. */
  run: Run | null;
}

export function readCsv(table: Cells[], mapping: CsvMapping): CsvReading {
  const { currency, status, category, tags, notes, externalId, checkNumber } = mapping;
  const rows: ParsedRow[] = [];
  const traces: Trace[] = [];
  const running: (number | null)[] = [];
  const leftOut: number[] = [];
  const first = mapping.skipRows + (mapping.hasHeader ? 1 : 0);
  const body = table.slice(first).filter((cells) => !isBlank(cells));
  const shapeOf = findShapes(mapping.hasHeader ? (table[first - 1] ?? []) : null, body);
  const usual = usualSigns(body, mapping);
  const keyOf = keyShower();
  for (const [index, cells] of table.entries()) {
    if (isBlank(cells)) continue;
    const cell = (column: number | null) =>
      column === null ? null : (cells[column] ?? '').trim() || null;
    const texts = (columns: number[]) => columns.flatMap((column) => cell(column) ?? []);
    const day = cell(mapping.date) ?? '';
    // Totals and remarks have words or nothing where the date should be.
    if (index < first || !/\d/.test(day)) {
      // The names of the columns and the titles above them are no rows either.
      if (index >= first || couldBeRow(cells)) leftOut.push(index + 1);
      continue;
    }
    const bankText = [...new Set([...texts(mapping.payee), ...texts(mapping.memo)])];
    const names = mapping.memoAsPayee
      ? [...texts(mapping.memo), ...bankText]
      : texts(mapping.payee);
    const keys = texts(mapping.accountKey);
    // Several cards are the same number then, and their rows would go to one account.
    if (keys.some((key) => /^\d(?:[.,]\d+)?E\+?\d+$/i.test(key))) {
      refuseFile(
        'A spreadsheet has shortened the account numbers in this file. Download it from your bank again, and do not open it before you import it.',
      );
    }
    const shape = shapeOf(cells);
    const read = shape === 'wide' ? null : readAmount(cells, mapping, usual);
    rows.push({
      line: index + 1,
      accountKey: keyOf(keys.join(' ')),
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
    traces.push({ ...(read?.trace ?? { column: null, way: null, written: 0 }), shape });
    const balance = shape === 'wide' ? null : cell(mapping.balance);
    running.push(parseAmount(balance ?? '', mapping.decimal));
  }
  const followed = followAccounts(rows, running, mapping);
  return {
    source: {
      rows,
      balances: followed.flatMap(({ closing }) => closing ?? []),
      periods: [],
      linesLeftOut: leftOut.length,
      hasInvestments: false,
      balanceDisagrees: followed.some(({ run }) => run && run.compared > 0 && !run.fits.length),
    },
    ...{ traces, leftOut },
    accounts: followed.map(({ closing: _, ...account }) => account),
  };
}

/** Whether a line has a date and a number, in cells of their own. */
export const looksLikeRow = (cells: Cells) => {
  const date = cells.findIndex((text) => dateOrders.some((order) => parseDate(text, order)));
  return (
    date >= 0 &&
    cells.some(
      (text, i) => i !== date && (parseAmount(text, '.') ?? parseAmount(text, ',')) !== null,
    )
  );
};

/** The same, also with a day that does not exist or is still to come, and a number that is torn. */
const couldBeRow = (cells: Cells) => {
  const isDay = (text: string) =>
    /^(?:\d{8}|\d{1,4}([-/. ])[^\s\d]*\d*\1\d{1,4})$/.test(text.trim());
  const day = cells.findIndex((text) => isDay(text) || pendingWords.test(foldText(text)));
  return day >= 0 && cells.some((text, i) => i !== day && /\d/.test(text) && !isDay(text));
};

/**
 * A mark that belongs in quotes and has none moves all that follows one column on. Rows are as wide
 * as the names above them, or as most of them are.
 */
export function findShapes(header: Cells | null, body: Cells[]): (cells: Cells) => Trace['shape'] {
  const width = header?.length ?? usualWidth(body).width;
  return (cells) => {
    if (cells.slice(width).some((text) => text.trim() !== '')) return 'wide';
    return cells.length === width ? null : 'uneven';
  };
}

/** The number of cells that most lines have. */
export function usualWidth(table: Cells[]) {
  const widths = [...Map.groupBy(table, (cells) => cells.length)];
  const [usual] = widths.sort(([a, x], [b, y]) => y.length - x.length || b - a);
  return { width: usual?.[0] ?? 0, count: usual?.[1].length ?? 0 };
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
      // A mark says the direction, and nothing about the other amounts.
      const read = (column: number) =>
        markOf(cells[column] ?? '') ? null : parseAmount(cells[column] ?? '', decimal);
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
): { amount: number; currency?: string; trace: Omit<Trace, 'shape'> } | null {
  const read = (column: number) => parseAmount(cells[column] ?? '', decimal);
  const plain = (column: number, currency?: string) => {
    const written = read(column);
    if (written === null) return null;
    const isTurned = negate && !markOf(cells[column] ?? '');
    return {
      ...{ amount: isTurned ? negative(written) : written, ...(currency && { currency }) },
      trace: { column, way: null, written },
    };
  };
  const sized = (placed: Way, column: number) => {
    const written = read(column);
    if (written === null) return null;
    if (markOf(cells[column] ?? '')) {
      const way: Way = written < 0 ? 'out' : 'in';
      return { amount: written, trace: { column, way, written } };
    }
    const way: Way = negate ? (placed === 'out' ? 'in' : 'out') : placed;
    const size = usual[placed] * written;
    return { amount: way === 'out' ? negative(size) : size, trace: { column, way, written } };
  };
  switch (source?.kind) {
    case undefined:
      return null;
    case 'signed':
      return plain(source.column);
    case 'debitCredit': {
      const found = (['out', 'in'] as const).flatMap((way) => {
        const column = way === 'out' ? source.debit : source.credit;
        return textOf(cells, column) === null ? [] : [{ way, column, size: read(column) }];
      });
      // Next to a zero, what cannot be read is still an amount that is missing.
      if (found.some(({ size }) => size === null)) return null;
      const [only, ...others] = found.length > 1 ? found.filter(({ size }) => size) : found;
      if (others.length > 0) return null;
      const one = only ?? found[0];
      return one ? sized(one.way, one.column) : null;
    }
    case 'typed': {
      const way = wayOf(cells, source);
      return way ? sized(way, source.column) : null;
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
  /** The rows whose amount is all that a balance moved by, by their place in the list. */
  followed: number[];
  /** Those of which it also proves the direction. */
  checked: number[];
  /** The rows where it does not go with them, when it never does all along. */
  failed: number[];
}

interface Step {
  amount: number | null;
  balance: number | null;
  date: string | null;
}

/**
 * Follows a balance from the oldest row to the newest: `sign` is 1 when it goes up with money in,
 * and -1 when it goes down. The days say which end is the oldest, unless they are all the same or go
 * up and down.
 * Nothing comes before the oldest row, so that one is never proven. Neither is one of several rows
 * under one balance, nor a row after one that cannot be read and has no balance.
 */
export function followBalance(rows: Step[]): Run {
  const days = rows.flatMap(({ date }) => date ?? []);
  const rises = days.some((day, i) => day > (days[i - 1] ?? day));
  const falls = days.some((day, i) => day < (days[i - 1] ?? day));
  const walks = (['last', 'first'] as const).flatMap((newest) =>
    (newest === 'last' ? falls && !rises : rises && !falls)
      ? []
      : ([1, -1] as const).map((sign) => ({ sign, newest, ...walk(rows, sign, newest) })),
  );
  const compared = Math.max(...walks.map((walk) => walk.compared));
  const fits = walks.filter(({ failed }) => compared > 0 && failed.length === 0);
  const [first] = fits;
  const [nearest] = walks.toSorted((a, b) => a.failed.length - b.failed.length);
  return {
    ...{ fits: fits.map(({ sign, newest }) => ({ sign, newest })), compared },
    followed: first?.followed ?? [],
    checked: rises === falls ? [] : (first?.checked ?? []),
    failed: fits.length > 0 ? [] : (nearest?.failed ?? []),
  };
}

/**
 * One way to go through the rows. A row counts as checked in an unbroken run of balances that spans
 * at least two days: within one day, rows can be in any order. The run may not be one of balances
 * *before* each row either, which goes the other way when equal amounts take turns.
 */
function walk(rows: Step[], sign: 1 | -1, newest: 'first' | 'last') {
  const places = rows.map((_, index) => index);
  const found = { compared: 0, followed: [] as number[], checked: [] as number[] };
  const failed: number[] = [];
  let before: Step | null = null;
  let since: number[] = [];
  let sum: number | null = 0;
  let run = { checked: [] as number[], isDated: false, isEarlier: true };
  const close = () => {
    if (run.isDated && !run.isEarlier) found.checked.push(...run.checked);
    run = { checked: [], isDated: false, isEarlier: true };
  };
  for (const place of newest === 'last' ? places : places.toReversed()) {
    const row = rows[place] as Step;
    since.push(place);
    sum = sum === null || row.amount === null ? null : sum + row.amount;
    if (row.balance === null) continue;
    if (sum === null) close();
    else if (before !== null && before.balance !== null) {
      const moved = row.balance - before.balance;
      if (sum !== 0 || moved !== 0) found.compared++;
      if (moved !== sign * sum) failed.push(...since);
      else if (since.length === 1) {
        found.followed.push(place);
        run.checked.push(place);
      }
      if (before.date !== null && row.date !== null && before.date !== row.date) run.isDated = true;
      const earlier = before.amount !== null && sum - (row.amount ?? 0) + before.amount;
      if (earlier !== false && moved !== -sign * earlier) run.isEarlier = false;
    }
    [before, since, sum] = [row, [], 0];
  }
  close();
  return { ...found, failed };
}

/** The rows of each account, how its balance runs, and the latest one where that is certain. */
function followAccounts(
  rows: ParsedRow[],
  running: (number | null)[],
  { amount, balance }: CsvMapping,
): (AccountReading & { closing: ParsedBalance | undefined })[] {
  const currencies = amount?.kind === 'perCurrency' ? Object.keys(amount.columns) : [];
  const accounts = new Map<string, FileAccount & { places: number[]; posted: number[] }>();
  for (const [place, { accountKey, currency: own, pending }] of rows.entries()) {
    // An amount that cannot be read has no currency here, and could be in any of the columns.
    const isStray = own === null && currencies.length > 0;
    for (const currency of isStray ? currencies : [own]) {
      const key = JSON.stringify([accountKey, currency]);
      const account = accounts.get(key) ?? { accountKey, currency, places: [], posted: [] };
      accounts.set(key, account);
      account.places.push(place);
      if (!pending) account.posted.push(place);
    }
  }
  return [...accounts.values()].map(({ posted, ...account }) => {
    if (balance === null) return { ...account, run: null, closing: undefined };
    const own = posted.map((place) => ({
      ...(rows[place] as ParsedRow),
      balance: running[place] ?? null,
    }));
    const run = followBalance(own);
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
    const inFile = (some: number[]) => some.map((place) => posted[place] as number);
    const { followed, checked, failed } = run;
    return {
      ...account,
      run: {
        ...{ ...run, followed: inFile(followed) },
        ...{ checked: inFile(checked), failed: inFile(failed) },
      },
      closing: (isCertain && closing) || undefined,
    };
  });
}
