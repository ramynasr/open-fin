import { createHash } from 'node:crypto';
import type { AccountKind } from '../../../shared/accounts.ts';
import {
  type CsvMapping,
  type Delimiter,
  delimiters,
  type ImportColumn,
  type ImportQuestion,
} from '../../../shared/imports.ts';
import { foldText } from '../../../shared/names.ts';
import { isBlank, readCsv, readTable, runningDirections } from './csv.ts';
import { refuseFile } from './decode.ts';
import { detectDateOrder, detectDecimal, parseAmount, parseDate } from './values.ts';

export interface Detection {
  mapping: CsvMapping;
  /** What is only a guess, and what is missing. */
  questions: ImportQuestion[];
  columns: ImportColumn[];
  /** The same for files with the same layout, to find the mapping that was saved for it. */
  signature: string;
}

/** Lines that are enough to tell what a column holds. The dates and amounts are then all read. */
const sampleSize = 300;

const outWords =
  /^(?:d|dr|db|out|sale|debit|debits|withdrawal|purchase|expense|retrait|achat|sortie)$/;
const inWords =
  /^(?:c|cr|in|credit|credits|deposit|income|refund|return|depot|entree|remboursement)$/;

interface Column {
  index: number;
  /** In small letters, without accents and marks. */
  header: string;
  /** The cells of the sample that are not empty. */
  filled: string[];
  isDate: boolean;
  isNumber: boolean;
  /** At least half are numbers, which is enough for a column with a telling name. */
  hasNumbers: boolean;
  /** Most have cents, unlike numbers of accounts and cheques. */
  isMoney: boolean;
}

export function detectCsv(text: string, today: string, kind?: AccountKind): Detection {
  const delimiter = detectDelimiter(text);
  const table = readTable(text, delimiter);
  const { skipRows, hasHeader } = findStart(table, today);
  const header = hasHeader ? (table[skipRows] ?? []) : [];
  const body = table.slice(skipRows + (hasHeader ? 1 : 0)).filter((cells) => !isBlank(cells));
  const columns = readColumns(header, body.slice(0, sampleSize), today);

  const { isNamed, isUnclear, ...roles } = findRoles(columns, body.slice(0, sampleSize), today);
  const cellsOf = (index: number | null) =>
    index === null ? [] : body.flatMap((cells) => cells[index]?.trim() || []);
  const dates = detectDateOrder(
    cellsOf(roles.date).filter((cell) => /\d/.test(cell)),
    today,
  );
  const decimal = detectDecimal(amountColumns(roles.amount).flatMap(cellsOf));
  const direction = findDirection(columns, body, roles.amount, decimal);
  let mapping: CsvMapping = {
    ...{ format: 'csv', delimiter, skipRows, hasHeader, ...roles, decimal },
    amount: direction?.amount ?? roles.amount,
    dateOrder: dates?.order ?? 'YMD',
    ...{ negate: direction?.negate ?? false, idsUnstable: false, memoAsPayee: false },
  };
  const questions: ImportQuestion[] = [];
  if (mapping.date === null) questions.push('date');
  else if (dates && !dates.sure) questions.push('dateOrder');
  if (!mapping.amount) questions.push('amount');
  else {
    const known = direction ? direction.sure : isNamed || null;
    const sign = detectSign(table, mapping, kind, known, isUnclear);
    mapping = sign.mapping;
    if (!sign.sure) questions.push('sign');
  }
  return {
    mapping,
    questions,
    columns: columns.map(({ index, filled }) => ({
      index,
      name: header[index]?.trim() || null,
      samples: [...new Set(filled)].slice(0, 5).map((sample) => sample.slice(0, 200)),
    })),
    signature: signatureOf(delimiter, columns, hasHeader),
  };
}

/** The mark that gives most lines the same number of cells, and then the most cells. */
function detectDelimiter(text: string): Delimiter {
  const scores = delimiters.map((delimiter) => {
    const lines = readTable(text, delimiter, 60).filter((cells) => !isBlank(cells));
    const { width, count } = usualWidth(lines);
    return { delimiter, width, count: width > 1 ? count : 0 };
  });
  scores.sort((a, b) => b.count - a.count || b.width - a.width);
  return scores[0]?.delimiter ?? ',';
}

function usualWidth(table: string[][]) {
  const widths = [...Map.groupBy(table, (cells) => cells.length)];
  const [usual] = widths.sort(([a, x], [b, y]) => y.length - x.length || b - a);
  return { width: usual?.[0] ?? 0, count: usual?.[1].length ?? 0 };
}

const readsAsNumber = (text: string) =>
  parseAmount(text, '.') !== null || parseAmount(text, ',') !== null;
const readsAsDate = (text: string, today: string) => detectDateOrder([text], today) !== null;

/**
 * Where the rows start, and the names above them. The first rows may be unreadable, so what lies
 * between the names and the first readable row belongs to the rows. A line with a date never holds
 * the names.
 */
function findStart(table: string[][], today: string) {
  const isDate = (cell: string) => cell.trim() !== '' && readsAsDate(cell, today);
  const top = table.slice(0, 1000);
  const first = top.findIndex((cells) => {
    const date = cells.findIndex(isDate);
    return date >= 0 && cells.some((cell, index) => index !== date && readsAsNumber(cell));
  });
  if (first < 0) refuseFile('There are no transactions in this file');
  const width = table[first]?.length ?? 0;
  const dateColumn = table[first]?.findIndex(isDate) ?? 0;
  const above = top.slice(0, first).map((cells, index) => ({ cells, index }));
  const names = above.filter(
    ({ cells }) =>
      cells.filter((cell) => cell.trim() !== '').length > 1 &&
      cells.length >= width - 1 &&
      !cells.some((cell) => isDate(cell) || readsAsNumber(cell)),
  );
  const header =
    names.findLast(({ cells }) => /date|jour|day/.test(clean(cells[dateColumn] ?? ''))) ??
    names.at(-1);
  if (header) return { skipRows: header.index, hasHeader: true };
  // Without names, only lines like the rows count, and not a remark above them.
  const isLike = ({ cells }: { cells: string[] }) =>
    cells.length === width && /\d/.test(cells[dateColumn] ?? '');
  const started = above.findLastIndex((line) => !isLike(line)) + 1;
  return { skipRows: started, hasHeader: false };
}

const clean = (header: string) =>
  foldText(header)
    .replaceAll(/[^a-z\d]+/g, ' ')
    .trim();

function readColumns(header: string[], sample: string[][], today: string): Column[] {
  const width = Math.min(200, Math.max(header.length, usualWidth(sample).width));
  return Array.from({ length: width }, (_, index) => {
    const filled = sample.flatMap((cells) => cells[index]?.trim() || []);
    const share = (test: (text: string) => boolean) =>
      filled.filter(test).length / Math.max(1, filled.length);
    // A line with a total has a word here.
    const days = filled.filter((text) => /\d/.test(text));
    const isDate = days.length * 2 >= filled.length && detectDateOrder(days, today) !== null;
    const numbers = isDate ? 0 : share(readsAsNumber);
    const isNumber = numbers >= 0.9;
    return {
      ...{ index, filled, isDate, isNumber, header: clean(header[index] ?? '') },
      hasNumbers: numbers >= 0.5,
      isMoney: numbers >= 0.5 && share((text) => /\d[.,]\d{1,2}\D*$/.test(text)) >= 0.5,
    };
  });
}

type Roles = Omit<
  CsvMapping,
  | 'format'
  | 'delimiter'
  | 'skipRows'
  | 'hasHeader'
  | 'dateOrder'
  | 'decimal'
  | 'negate'
  | 'idsUnstable'
  | 'memoAsPayee'
>;

function findRoles(
  columns: Column[],
  sample: string[][],
  today: string,
): Roles & { isNamed: boolean; isUnclear: boolean } {
  const taken = new Set<number>();
  /** The first free column whose name fits, and that passes the test. */
  const take = (pattern: RegExp, test: (column: Column) => boolean = () => true) => {
    const found = columns.find(
      (column) => !taken.has(column.index) && pattern.test(column.header) && test(column),
    );
    if (found) taken.add(found.index);
    return found?.index ?? null;
  };
  const isDate = ({ isDate }: Column) => isDate;
  /** An empty column can still be the one for deposits. */
  const isAmount = ({ filled, hasNumbers }: Column) => hasNumbers || filled.length === 0;
  const isDistinct = ({ filled }: Column) =>
    filled.length >= sample.length * 0.9 && new Set(filled).size === filled.length;

  const date = take(/post|inscription|comptab/, isDate) ?? take(/date|jour|day/, isDate);
  const anyDate = date ?? take(/(?:)/, isDate);
  const balance = take(/balance|solde/, isAmount);
  const named = findAmount(take, isAmount);
  const guess =
    named || columns.some(({ header }) => header !== '')
      ? { amount: named ?? guessAmount(columns, sample).amount, balance: null }
      : guessAmount(columns, sample, { date: anyDate, today });
  const amount = named ?? guess.amount;
  for (const index of amountColumns(amount)) taken.add(index);
  const runs = balance ?? guess.balance;
  if (runs !== null) taken.add(runs);

  const accountKey = take(
    /^(?:account|compte)$|(?:account|card|acct) (?:number|no|id)$|^card$|(?:numero|no) (?:du |de )?(?:compte|carte)/,
  );
  const roles = {
    currency: take(/currency|devise/),
    checkNumber: take(/cheque|check/),
    externalId: take(/transaction (?:id|number)|reference|^id$|fitid/, isDistinct),
    category: take(/categor/),
    tags: take(/^(?:tags?|labels?|etiquettes?)$/),
    status: take(/^(?:status|state|statut|etat)$/),
    notes: take(/^notes?$|comment/),
  };
  const isText = ({ filled, isDate, isNumber }: Column) =>
    filled.length > 0 && !isDate && !isNumber;
  const payee =
    take(/payee|merchant|beneficiaire|marchand/, isText) ??
    take(/description|libelle|details?|^name$|^nom$|text/, isText) ??
    longestText(columns.filter((column) => !taken.has(column.index) && isText(column)));
  if (payee !== null) taken.add(payee);
  const memo = columns.flatMap(({ index, header }) =>
    !taken.has(index) && /memo|description|details?|libelle/.test(header) ? [index] : [],
  );
  return {
    ...{ date: anyDate, amount, balance: runs, memo, ...roles },
    payee: payee === null ? [] : [payee],
    accountKey: accountKey === null ? [] : [accountKey],
    // Names such as "Debit" and "Credit" say which way the money went.
    isNamed: named?.kind === 'debitCredit',
    /** Another column could be the amount, or the balance that would settle it. */
    isUnclear: !named && columns.some(({ index, isMoney }) => isMoney && !taken.has(index)),
  };
}

const amountColumns = (amount: CsvMapping['amount']): number[] => {
  if (!amount) return [];
  if (amount.kind === 'debitCredit') return [amount.debit, amount.credit];
  if (amount.kind === 'perCurrency') return Object.values(amount.columns);
  return [amount.column];
};

function findAmount(
  take: (pattern: RegExp, test?: (column: Column) => boolean) => number | null,
  isAmount: (column: Column) => boolean,
): CsvMapping['amount'] {
  const [CAD, USD] = [take(/^cad$|\bcad$/, isAmount), take(/^usd?$|\busd$/, isAmount)];
  if (CAD !== null && USD !== null) return { kind: 'perCurrency', columns: { CAD, USD } };
  const debit = take(/debit|withdraw|retrait|(?:paid|money|funds) out/, isAmount);
  const credit = take(/credit|deposit|depot|(?:paid|money|funds) in/, isAmount);
  if (debit !== null && credit !== null) return { kind: 'debitCredit', debit, credit };
  const named =
    take(/amount|montant|^amt$|^value$|^sum$/, isAmount) ?? CAD ?? USD ?? debit ?? credit;
  return named === null ? null : { kind: 'signed', column: named };
}

/**
 * Without names: two columns of which each row fills one, or the first that holds money. Given the
 * dates, it also finds the balance, a column that adds up from row to row.
 */
function guessAmount(
  columns: Column[],
  sample: string[][],
  dates?: { date: number | null; today: string },
): { amount: CsvMapping['amount']; balance: number | null } {
  const money = columns.filter(({ isMoney }) => isMoney).slice(0, 8);
  const decimal = detectDecimal(money.flatMap(({ filled }) => filled));
  const read = (cells: string[], { index }: Column) => parseAmount(cells[index] ?? '', decimal);
  /** Never both. A row with neither cannot be read, and there are few of those. */
  const isEither = (a: Column, b: Column) => {
    const filled = sample.map((cells) => [a, b].filter((column) => read(cells, column)).length);
    const empty = filled.filter((count) => count === 0).length;
    return !filled.includes(2) && empty <= Math.max(1, sample.length * 0.1);
  };
  const pairs = money.flatMap((a, i) => money.slice(i + 1).map((b) => [a, b] as const));
  const pair = pairs.find(([a, b]) => isEither(a, b));

  const order = dates && detectDateOrder(cellsIn(sample, dates.date), dates.today)?.order;
  const runs = (balance: Column, amountOf: (cells: string[]) => number | null) => {
    const rows = sample.flatMap((cells) => {
      const date = parseDate(cells[dates?.date ?? -1]?.trim() ?? '', order ?? 'YMD');
      const [amount, after] = [amountOf(cells), read(cells, balance)];
      return date === null || amount === null || after === null
        ? []
        : [{ date, amount, balance: after }];
    });
    return runningDirections(rows).length > 0;
  };
  if (pair) {
    const [debit, credit] = pair;
    const amountOf = (cells: string[]) => (read(cells, credit) ?? 0) - (read(cells, debit) ?? 0);
    const balance = money.find((column) => !pair.includes(column) && runs(column, amountOf));
    return {
      amount: { kind: 'debitCredit', debit: debit.index, credit: credit.index },
      balance: (dates && balance?.index) ?? null,
    };
  }
  if (dates) {
    for (const amount of money) {
      const balance = money.find(
        (column) => column !== amount && runs(column, (cells) => read(cells, amount)),
      );
      if (balance) {
        return { amount: { kind: 'signed', column: amount.index }, balance: balance.index };
      }
    }
  }
  const [first] = money;
  return { amount: first ? { kind: 'signed', column: first.index } : null, balance: null };
}

const cellsIn = (rows: string[][], index: number | null) =>
  index === null ? [] : rows.flatMap((cells) => cells[index]?.trim() || []);

function longestText(columns: Column[]): number | null {
  const variety = ({ filled }: Column) => [...new Set(filled)].join('').length;
  return columns.toSorted((a, b) => variety(b) - variety(a))[0]?.index ?? null;
}

/**
 * A column next to a single amount with words such as "Debit" and "Credit", over the whole file.
 * Signs that go with the words are used as they are, which also gives a sign to words that are not
 * known. Signs that do not are read as reversals, and are a question.
 */
function findDirection(
  columns: Column[],
  body: string[][],
  amount: CsvMapping['amount'],
  decimal: '.' | ',',
): { amount: NonNullable<CsvMapping['amount']>; negate: boolean; sure: boolean } | null {
  if (amount?.kind !== 'signed') return null;
  for (const { index: type, isDate, isNumber } of columns) {
    if (type === amount.column || isDate || isNumber) continue;
    const words = Map.groupBy(
      body.filter((cells) => (cells[type] ?? '').trim() !== ''),
      (cells) => (cells[type] ?? '').trim(),
    );
    const list = [...words.keys()];
    if (list.length === 0 || list.length > 50 || list.some((word) => word.length > 80)) continue;
    const waysOf = {
      out: list.filter((word) => outWords.test(foldText(word))),
      in: list.filter((word) => inWords.test(foldText(word))),
    };
    const known = [...waysOf.out, ...waysOf.in];
    const rowsOf = (some: string[]) => some.flatMap((word) => words.get(word) ?? []);
    if (rowsOf(known).length < rowsOf(list).length * 0.8) continue;

    const signs = (rows: string[][]) =>
      new Set(
        rows.flatMap((cells) => Math.sign(readNumber(cells, amount.column, decimal) ?? 0) || []),
      );
    const [out, into, all] = [signs(rowsOf(waysOf.out)), signs(rowsOf(waysOf.in)), signs(body)];
    const goesWith = (minus: 1 | -1) => !out.has(-minus as 1 | -1) && !into.has(minus);
    if (all.size > 1) {
      if (goesWith(-1)) return { amount, negate: false, sure: true };
      if (goesWith(1)) return { amount, negate: true, sure: true };
    }
    // A word that is not known is more often a fee than money in.
    const unknown = list.filter((word) => !known.includes(word));
    return {
      amount: {
        ...{ kind: 'typed', column: amount.column, type },
        ...{ out: [...waysOf.out, ...unknown], in: waysOf.in },
      },
      ...{ negate: false, sure: unknown.length === 0 },
    };
  }
  return null;
}

const readNumber = (cells: string[], column: number, decimal: '.' | ',') =>
  parseAmount(cells[column] ?? '', decimal);

/**
 * Which amounts are money out, and whether that is certain. It is only certain when the file proves
 * it, because a wrong guess turns spending into income:
 *
 * - what the columns or a column with the direction are called says it (`known`; null when nothing
 *   does), unless a column of sizes has an odd sign in it;
 * - in an account that holds money, so does a balance, as it goes up with money in. If that is not
 *   what the names say, neither is certain;
 * - a card or a loan can show what is owed or what is left, and purchases with or without a minus.
 *   No balance settles that, so it is always asked, also while the kind of account is not known;
 * - without a balance, a minus is money out in an account that holds money, as long as at least half
 *   of the rows have one.
 */
function detectSign(
  table: string[][],
  mapping: CsvMapping,
  kind: AccountKind | undefined,
  known: boolean | null,
  isUnclear: boolean,
): { mapping: CsvMapping; sure: boolean } {
  const { source, directions, hasMixedSigns } = readCsv(table, mapping);
  const amounts = source.rows.flatMap(({ amount }) => amount || []);
  const share = amounts.filter((amount) => amount > 0).length / Math.max(1, amounts.length);
  const signs = new Set(directions.flatMap((fits) => fits.map(({ sign }) => sign)));
  const runs =
    directions.every((fits) => fits.length > 0) && signs.size === 1 ? [...signs][0] : null;

  if (kind === 'cash' && runs) {
    if (runs === 1) return { mapping, sure: true };
    if (known !== null) return { mapping, sure: false };
    return { mapping: turnRound(mapping), sure: true };
  }
  if (known !== null) return { mapping, sure: known && !hasMixedSigns };
  if (mapping.amount?.kind === 'debitCredit') return { mapping, sure: false };
  // Purchases are usually the bulk of a card's rows.
  if (kind === 'credit')
    return { mapping: share > 0.5 ? turnRound(mapping) : mapping, sure: false };
  const isPlain = kind === 'cash' && mapping.balance === null && !isUnclear;
  return { mapping, sure: isPlain && amounts.length > 0 && share <= 0.5 };
}

function turnRound(mapping: CsvMapping): CsvMapping {
  const { amount } = mapping;
  if (amount?.kind !== 'debitCredit') return { ...mapping, negate: !mapping.negate };
  return { ...mapping, amount: { ...amount, debit: amount.credit, credit: amount.debit } };
}

function signatureOf(delimiter: Delimiter, columns: Column[], hasHeader: boolean): string {
  const shape = columns.map(({ header, isDate, isMoney }) =>
    hasHeader ? header : isDate ? 'date' : isMoney ? 'money' : 'text',
  );
  const layout = JSON.stringify([delimiter, hasHeader, ...shape]);
  return createHash('sha256').update(layout).digest('hex');
}
