import Papa from 'papaparse';
import {
  type CsvMapping,
  type Delimiter,
  dateOrders,
  type FileAccount,
  type ImportRoute,
  maxFileRows,
} from '../../../shared/imports.ts';
import { foldText } from '../../../shared/names.ts';
import { refuseFile } from './decode.ts';
import { hideNumber, keyShower } from './keys.ts';
import { mainCurrencies, type ParsedBalance, type ParsedRow, type ParsedSource } from './parsed.ts';
import { currenciesIn, isMoneyText, parseAmount, parseDate, readsAsNumber } from './values.ts';

type Cells = string[];

/** A mapping has room for 200 columns. */
const maxColumns = 5000;

/** Files that would take a lot of time or memory before anybody could tell what is in them. */
export function refuseHuge(text: string, maxRows = maxFileRows) {
  let lines = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    // A carriage return ends a line too, unless a line feed follows.
    if (code === 10 || (code === 13 && text.charCodeAt(i + 1) !== 10)) lines++;
  }
  if (lines > 10 * maxRows) refuseFile('This file has too many lines');
}

/** Whether a line has more cells than any bank writes. What is in quotes is one cell. */
export function hasManyColumns(text: string, delimiter: Delimiter): boolean {
  const [mark, quote] = [delimiter.charCodeAt(0), 34];
  let [columns, isStart, isQuoted] = [0, true, false];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (isQuoted) {
      if (code !== quote) continue;
      // Two of them are one that is part of the text.
      if (text.charCodeAt(i + 1) === quote) i++;
      else isQuoted = false;
    } else if (code === quote && isStart) [isQuoted, isStart] = [true, false];
    else if (code === 10 || code === 13) [columns, isStart] = [0, true];
    else if (code === mark) {
      isStart = true;
      if (++columns > maxColumns) return true;
    } else isStart = false;
  }
  return false;
}

/** The cells of each line. `preview` reads that many lines only. */
export function readTable(text: string, delimiter: Delimiter, preview = 0): Cells[] {
  refuseHuge(text);
  if (hasManyColumns(text, delimiter)) refuseFile('This file has too many columns');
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
  // There can be titles, totals and empty lines among the rows, which are counted when they are read.
  if (data.length > maxFileRows + 1000) refuseLong();
  return data;
}

const refuseLong = () =>
  refuseFile(`This file has more than ${maxFileRows.toLocaleString('en-CA')} lines. Split it up.`);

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

export const pendingWords = /pend|en attente|authori[sz]|\bhold\b|en cours/;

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
  /** A cell without the whole number of an account, whatever its column is read as. */
  hide: (text: string, column: number) => string;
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
  /**
   * Rows of another account stand between its own, and its balances go down with money in when those
   * are passed over. It only ever goes against the signs: one balance that several accounts share can
   * look the same by chance, so nothing else goes by this.
   */
  isAgainst?: true;
}

/** Finds where the rows of an account in the file go, once those are read. */
export type FindRoutes = (
  rows: ParsedRow[],
) => (account: FileAccount) => Pick<ImportRoute, 'currency' | 'accountId'> | undefined;

/** Until somebody says so, marks at amounts are no sign of another account. */
const undivided: FindRoutes = (rows) => {
  const main = mainCurrencies(rows);
  return ({ accountKey }) => ({ currency: main.get(accountKey) ?? null });
};

/** `accountColumns` are known to hold numbers of accounts, also when the mapping says otherwise. */
export function readCsv(
  table: Cells[],
  mapping: CsvMapping,
  accountColumns: number[] = [],
  findRoutes: FindRoutes = undivided,
): CsvReading {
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
  const hide = (text: string, column: number) => hideNumber(text, accountColumns.includes(column));
  const { width } = usualWidth(body);
  /** What stands above the rows and looks like them, though its day or its amount is damaged. */
  const isLikeRows = (cells: Cells, index: number) => {
    // No column is called a number, and without names a title does not have an amount.
    if (mapping.hasHeader && index === first - 1 && cells.some(readsAsNumber)) return true;
    const hasMoney = cells.some(isMoneyText);
    if (hasMoney && !mapping.hasHeader) return true;
    const filled = cells.filter((text) => text.trim() !== '');
    const words = filled.filter((text) => !isDay(text));
    // Without names there is no title either whose day stands where those of the rows do.
    const isInPlace = isDay(cells[mapping.date ?? -1] ?? '');
    if (!mapping.hasHeader && isInPlace && words.length > 0) return true;
    // A title can give the first and the last day of a period.
    const isDated = filled.length - words.length === 1;
    const isWide = cells.length === width && (hasMoney || words.length < filled.length);
    return words.length > 1 && (isDated || isWide);
  };
  for (const [index, cells] of table.entries()) {
    if (isBlank(cells)) continue;
    const cell = (column: number | null) =>
      column === null ? null : (cells[column] ?? '').trim() || null;
    const shown = (column: number | null) => {
      const text = cell(column);
      return text === null || column === null ? null : hide(text, column);
    };
    const texts = (columns: number[]) => columns.flatMap((column) => shown(column) ?? []);
    // The ids of a bank can be as long as the number of a card.
    const isAccount = externalId !== null && accountColumns.includes(externalId);
    const day = cell(mapping.date) ?? '';
    // Totals and remarks have words or nothing where the date should be.
    if (index < first || !/\d/.test(day)) {
      // The names of the columns and the titles above them are no rows either.
      if (index >= first || couldBeRow(cells) || isLikeRows(cells, index)) leftOut.push(index + 1);
      continue;
    }
    const bankText = [...new Set([...texts(mapping.payee), ...texts(mapping.memo)])];
    const names = mapping.memoAsPayee
      ? [...texts(mapping.memo), ...bankText]
      : texts(mapping.payee);
    const keys = mapping.accountKey.flatMap((column) => cell(column) ?? []);
    // Several cards are the same number then, and their rows would go to one account.
    if (keys.some((key) => /^\d(?:[.,]\d+)?E\+?\d+$/i.test(key))) {
      refuseFile(
        'A spreadsheet has shortened the account numbers in this file. Download it from your bank again, and do not open it before you import it.',
      );
    }
    const shape = shapeOf(cells);
    const found = shape === 'wide' ? null : readAmount(cells, mapping, usual);
    const balance = (shape === 'wide' ? null : cell(mapping.balance)) ?? '';
    const money = compareCurrencies(
      found?.currency ?? shown(currency)?.toUpperCase() ?? null,
      `${cells[found?.trace.column ?? -1] ?? ''} ${balance}`,
    );
    const read = money.isClear ? found : null;
    rows.push({
      line: index + 1,
      accountKey: keyOf(keys.join(' ')),
      accountName: shown(mapping.accountName),
      currency: money.currency,
      ...(money.isMarked && { isMarked: true as const }),
      date: parseDate(day, mapping.dateOrder),
      amount: read?.amount ?? null,
      description: bankText.join(' ') || null,
      name: names[0] ?? null,
      externalId: isAccount ? null : cell(externalId),
      checkNumber: shown(checkNumber),
      pending: pendingWords.test(foldText(cell(status) ?? '')),
      category: shown(category),
      tags: (shown(tags) ?? '').split(/[,;]/).flatMap((tag) => tag.trim() || []),
      notes: shown(notes),
    });
    traces.push({ ...(read?.trace ?? { column: null, way: null, written: 0 }), shape });
    running.push(money.isClear ? parseAmount(balance, mapping.decimal) : null);
  }
  if (rows.length > maxFileRows) refuseLong();
  const name = mapping.hasHeader ? (table[mapping.skipRows]?.[mapping.balance ?? -1] ?? '') : '';
  const followed = followAccounts(rows, running, mapping, isAvailable(name), findRoutes);
  return {
    source: {
      rows,
      balances: followed.flatMap(({ closing }) => closing ?? []),
      periods: [],
      linesLeftOut: leftOut.length,
      hasInvestments: false,
      balanceDisagrees: followed.some(({ run }) => run && run.compared > 0 && !run.fits.length),
    },
    ...{ traces, leftOut, hide },
    accounts: followed.map(({ closing: _, ...account }) => account),
  };
}

/**
 * The currency of a row: the one that its cell or column for that gives, or else the one that the texts
 * of its amount and its balance name (`isMarked`). When these name two, nothing says which of them the
 * money is in.
 */
function compareCurrencies(given: string | null, texts: string) {
  const marked = currenciesIn(texts);
  // The cell can have a currency that the app does not have.
  const own = given === null ? [] : [currenciesIn(given).values().next().value ?? given];
  const [first = null, ...others] = new Set([...own, ...marked]);
  const isClear = others.length === 0;
  const isMarked = given === null && isClear && first !== null;
  return { currency: isMarked ? first : given, isMarked, isClear };
}

/** A name of what can be spent, which leaves out what is on hold or adds a credit limit. */
const isAvailable = (name: string) => /available|disponible/i.test(name);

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

const readsAsDay = (text: string) => dateOrders.some((order) => parseDate(text, order));

/** Whether it looks like a day, also when that does not exist, such as "Feb 30, 2024". */
export const isDay = (text: string) =>
  readsAsDay(text) ||
  readsAsDay(text.replace(/(?<!\d)(?:29|3[01])(?!\d)/, '28')) ||
  /^(?=(?:\D*\d){4})(?:\d{8}|\d{1,4}([-/. ])[^\s\d]*\d*\1\d{1,4})$/.test(text.trim());

/** The same, also with a day that does not exist or is still to come, and a number that is torn. */
const couldBeRow = (cells: Cells) => {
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
  /** Those after the last balance, when there is one that goes with the amounts. */
  after: number[];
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
    after: first?.after ?? [],
    failed: fits.length > 0 ? [] : (nearest?.failed ?? []),
  };
}

/**
 * Whether a balance clearly goes down with money in. A single step can do so by chance, and one that
 * could as well be the balance before each row says nothing.
 */
const goesDown = ({ fits, compared, checked }: Run) =>
  compared > 1 && checked.length > 0 && fits[0]?.sign === -1;

/** Among more amounts than this, some always add up. */
const maxAdded = 12;

/** Whether amounts can add up to a total when each of them can go either way. */
function canReach(amounts: (number | null)[], total: number): boolean {
  if (amounts.length > maxAdded || amounts.includes(null)) return true;
  let sums = new Set([0]);
  for (const amount of amounts) {
    if (amount) sums = new Set([...sums].flatMap((sum) => [sum + amount, sum - amount]));
  }
  return sums.has(total);
}

/**
 * What else a balance can be than the one after its row: the one before it, or that of the start or
 * the end of the day. A run of balances proves nothing while one of these explains all of it with
 * some signs, whatever the signs in the file are.
 */
interface Meanings {
  isEarlier: boolean;
  isOpening: boolean;
  isClosing: boolean;
}

interface Checking {
  /** Those are free that can go the other way when it is the balance of the end of the day. */
  checked: { place: number; isFree: boolean }[];
  isDated: boolean;
  could: Meanings;
}

/**
 * One way to go through the rows. A row counts as checked in an unbroken run of balances that spans
 * at least two days: within one day, rows can be in any order.
 */
function walk(rows: Step[], sign: 1 | -1, newest: 'first' | 'last') {
  const places = rows.map((_, index) => index);
  if (newest === 'first') places.reverse();
  const steps = places.map((place) => rows[place] as Step);
  const amountsOf = (from: number, to: number) => {
    // More are too many in any case, and the days can be long.
    const end = Math.min(to, from + maxAdded + 1);
    const amounts = steps.slice(from, end).map(({ amount }) => amount);
    // A row without a day, among them or at either end, can belong to any day around it.
    const isLost = steps.slice(Math.max(0, from - 1), end + 1).some(({ date }) => date === null);
    return isLost ? [...amounts, null] : amounts;
  };
  // Where the day of each row starts and ends.
  const [starts, ends]: [number[], number[]] = [[], []];
  for (const [i, { date }] of steps.entries()) {
    starts.push(i > 0 && date === steps[i - 1]?.date ? (starts[i - 1] as number) : i);
  }
  for (let i = steps.length - 1; i >= 0; i--) {
    ends[i] = i + 1 < steps.length && starts[i + 1] !== i + 1 ? (ends[i + 1] as number) : i + 1;
  }

  const found = { compared: 0, followed: [] as number[], checked: [] as number[] };
  const failed: number[] = [];
  let before: number | null = null;
  let sum: number | null = 0;
  const startRun = (): Checking => ({
    ...{ checked: [], isDated: false },
    could: { isEarlier: true, isOpening: true, isClosing: true },
  });
  let run = startRun();
  const close = () => {
    const { isEarlier, isOpening, isClosing } = run.could;
    if (run.isDated && !isEarlier && !isOpening) {
      const proven = run.checked.filter(({ isFree }) => !(isClosing && isFree));
      found.checked.push(...proven.map(({ place }) => place));
    }
    run = startRun();
  };
  for (const [i, row] of steps.entries()) {
    sum = sum === null || row.amount === null ? null : sum + row.amount;
    if (row.balance === null) continue;
    const from = before === null ? null : (steps[before] as Step);
    if (sum === null) close();
    else if (before !== null && from !== null && from.balance !== null) {
      const moved = row.balance - from.balance;
      const { could } = run;
      // The day of one row, and the first row of the day after the one before.
      const [start, next] = [starts[i] as number, ends[before] as number];
      if (could.isEarlier) could.isEarlier = canReach(amountsOf(before, i), moved);
      if (could.isOpening) {
        could.isOpening = canReach(amountsOf(starts[before] as number, start), moved);
      }
      const isSameDay = next > i;
      const end = isSameDay ? next : (ends[i] as number);
      if (could.isClosing) could.isClosing = canReach(amountsOf(next, end), moved);
      if (sum !== 0 || moved !== 0) found.compared++;
      if (moved !== sign * sum) failed.push(...places.slice(before + 1, i + 1));
      else if (before === i - 1) {
        const place = places[i] as number;
        found.followed.push(place);
        // The others of its day can make up for one that goes the other way.
        const others = isSameDay ? [] : [...amountsOf(next, i), ...amountsOf(i + 1, end)];
        run.checked.push({ place, isFree: isSameDay || canReach(others, 2 * moved) });
      }
      if (from.date !== null && row.date !== null && from.date !== row.date) run.isDated = true;
    }
    [before, sum] = [i, 0];
  }
  close();
  return { ...found, failed, after: places.slice((before ?? -1) + 1) };
}

/** The rows of each account, how its balance runs, and the latest one where that is certain. */
function followAccounts(
  rows: ParsedRow[],
  running: (number | null)[],
  { amount, balance, currency: currencyColumn }: CsvMapping,
  isAvailable: boolean,
  findRoutes: FindRoutes,
): (AccountReading & { closing: ParsedBalance | undefined })[] {
  const currencies = amount?.kind === 'perCurrency' ? Object.keys(amount.columns) : [];
  // Where only marks name a currency, one balance runs through all rows of a number. Those that go to
  // the same account as the rows without a mark are read as one with them.
  const isMixed =
    currencyColumn === null && currencies.length === 0 && rows.some(({ isMarked }) => isMarked);
  const routeOf = isMixed ? findRoutes(rows) : null;
  const currencyOf = ({ accountKey, currency }: ParsedRow) => {
    const main = routeOf?.({ accountKey, currency: null });
    const isMain = main && routeOf?.({ accountKey, currency })?.accountId === main.accountId;
    return isMain ? main.currency : currency;
  };
  const accounts = new Map<string, FileAccount & { places: number[]; posted: number[] }>();
  for (const [place, row] of rows.entries()) {
    const { accountKey, pending } = row;
    const own = currencyOf(row);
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
  // A row of another account stands among those that the balance runs through. It counts there as one
  // that cannot be read, or the step over it would look wrong.
  const all = isMixed
    ? Map.groupBy(
        rows.flatMap(({ pending }, place) => (pending ? [] : place)),
        (place) => rows[place]?.accountKey,
      )
    : null;
  return [...accounts.values()].map(({ posted, ...account }) => {
    if (balance === null) return { ...account, run: null, closing: undefined };
    const steps = all?.get(account.accountKey) ?? posted;
    const isOwn = new Set(posted);
    const read = (place: number) => ({
      ...(rows[place] as ParsedRow),
      balance: running[place] ?? null,
    });
    const own = posted.map(read);
    const run = followBalance(
      steps.map((place) =>
        isOwn.has(place) ? read(place) : { ...read(place), amount: null, balance: null },
      ),
    );
    // Nothing is compared across a row of another account, so there `run` cannot go against anything.
    const isAgainst = own.length < steps.length && goesDown(followBalance(own));
    // The balance after the newest row has all of them, whatever day that row itself is of.
    const lastDay = own
      .flatMap(({ date }) => date ?? [])
      .sort()
      .at(-1);
    const closings = run.fits.map(({ sign, newest }): ParsedBalance | null => {
      const row = newest === 'last' ? own.at(-1) : own[0];
      // The balance of an older row is not the latest one when the newest row cannot be read.
      if (!row?.date || !lastDay || row.amount === null || row.balance === null) return null;
      const { accountKey, currency } = account;
      // A balance that goes down with money in says what is owed.
      const closing = sign === 1 ? row.balance : -row.balance || 0;
      const found = { accountKey, currency, date: lastDay, balance: closing };
      return isAvailable ? { ...found, isAvailable } : found;
    });
    const [closing] = closings;
    const isCertain = closings.every(
      (one) => one && one.date === closing?.date && one.balance === closing.balance,
    );
    const inFile = (some: number[]) =>
      some.map((place) => steps[place] as number).filter((place) => isOwn.has(place));
    const { followed, checked, after, failed } = run;
    return {
      ...account,
      ...(isAgainst && { isAgainst }),
      run: {
        ...{ ...run, followed: inFile(followed), after: inFile(after) },
        ...{ checked: inFile(checked), failed: inFile(failed) },
      },
      closing: (isCertain && closing) || undefined,
    };
  });
}
