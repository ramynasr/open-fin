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
import { isBlank, parseCsv, readTable, runningDirection } from './csv.ts';
import { refuseFile } from './decode.ts';
import { detectDateOrder, detectDecimal, parseAmount } from './values.ts';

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

  const roles = findRoles(columns, body.slice(0, sampleSize));
  const cellsOf = (index: number | null) =>
    index === null ? [] : body.flatMap((cells) => cells[index]?.trim() || []);
  const dates = detectDateOrder(
    cellsOf(roles.date).filter((cell) => /\d/.test(cell)),
    today,
  );
  const mapping: CsvMapping = {
    ...{ format: 'csv', delimiter, skipRows, hasHeader, ...roles },
    dateOrder: dates?.order ?? 'YMD',
    decimal: detectDecimal(amountColumns(roles.amount).flatMap(cellsOf)),
    ...{ negate: false, idsUnstable: false, memoAsPayee: false },
  };
  const questions: ImportQuestion[] = [];
  if (mapping.date === null) questions.push('date');
  else if (dates && !dates.sure) questions.push('dateOrder');
  if (!mapping.amount) questions.push('amount');
  else {
    const sign = detectSign(table, mapping, kind);
    mapping.negate = sign.negate;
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

/** Where the rows start: the first line with a date and a number, and the names right above it. */
function findStart(table: string[][], today: string) {
  const isRow = (cells: string[]) => {
    const date = cells.findIndex((cell) => cell.trim() !== '' && readsAsDate(cell, today));
    return date >= 0 && cells.some((cell, index) => index !== date && readsAsNumber(cell));
  };
  const first = table.slice(0, 1000).findIndex(isRow);
  if (first < 0) refuseFile('There are no transactions in this file');
  const above = table.slice(0, first).findLastIndex((cells) => !isBlank(cells));
  const names = table[above] ?? [];
  const isHeader =
    names.filter((cell) => cell.trim() !== '').length > 1 &&
    names.length >= (table[first]?.length ?? 0) - 1 &&
    !names.some(readsAsNumber);
  return { skipRows: isHeader ? above : first, hasHeader: isHeader };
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
      isMoney: isNumber && share((text) => /\d[.,]\d{1,2}\D*$/.test(text)) >= 0.5,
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

function findRoles(columns: Column[], sample: string[][]): Roles {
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
  const amount = findAmount(columns, take, isAmount);
  for (const index of amountColumns(amount)) taken.add(index);
  const runs = balance ?? findRunning(columns, taken, sample, amount);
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
  };
}

const amountColumns = (amount: CsvMapping['amount']): number[] => {
  if (!amount) return [];
  if (amount.kind === 'debitCredit') return [amount.debit, amount.credit];
  if (amount.kind === 'perCurrency') return Object.values(amount.columns);
  return [amount.column];
};

function findAmount(
  columns: Column[],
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
  if (named === null) return guessAmount(columns);

  const hasSigns = columns[named]?.filled.some((text) => /[-\u2212()]/.test(text));
  const type = columns.find(({ filled, index }) => {
    const words = filled.map((text) => foldText(text));
    const isWord = (word: string) => outWords.test(word) || inWords.test(word);
    return index !== named && words.length > 0 && words.every(isWord);
  });
  const out = [...new Set(type?.filled)].filter((text) => outWords.test(foldText(text)));
  if (hasSigns || !type || out.length === 0) return { kind: 'signed', column: named };
  return { kind: 'typed', column: named, type: type.index, out };
}

/** Without names: two columns of which each row fills one, or the first that holds money. */
function guessAmount(columns: Column[]): CsvMapping['amount'] {
  const money = columns.filter(({ isMoney }) => isMoney);
  const rows = Math.max(...columns.map(({ filled }) => filled.length));
  const [first, second] = money;
  if (!first) return null;
  if (second && first.filled.length + second.filled.length === rows) {
    return { kind: 'debitCredit', debit: first.index, credit: second.index };
  }
  return { kind: 'signed', column: first.index };
}

/** A column without a name whose amounts add up from row to row. */
function findRunning(
  columns: Column[],
  taken: Set<number>,
  sample: string[][],
  amount: CsvMapping['amount'],
): number | null {
  if (!amount || columns.some(({ header }) => header !== '')) return null;
  const decimal = detectDecimal(sample.flat());
  const read = (cells: string[], index: number) => parseAmount(cells[index] ?? '', decimal);
  const amounts = sample.map((cells) => {
    if (amount.kind !== 'debitCredit') return read(cells, amountColumns(amount)[0] as number) ?? 0;
    return (read(cells, amount.credit) ?? 0) - (read(cells, amount.debit) ?? 0);
  });
  const found = columns.find(({ index, isMoney, filled }) => {
    if (taken.has(index) || !isMoney || filled.length !== sample.length) return false;
    const balances = sample.map((cells) => read(cells, index) ?? 0);
    return runningDirection(amounts, balances) !== null;
  });
  return found?.index ?? null;
}

function longestText(columns: Column[]): number | null {
  const variety = ({ filled }: Column) => [...new Set(filled)].join('').length;
  return columns.toSorted((a, b) => variety(b) - variety(a))[0]?.index ?? null;
}

/**
 * Whether money out is positive. The balance column settles it. Otherwise a file that goes both ways
 * is taken as it is, unless most of a card's rows would then be money in.
 */
function detectSign(table: string[][], mapping: CsvMapping, kind: AccountKind | undefined) {
  if (mapping.amount?.kind === 'debitCredit' || mapping.amount?.kind === 'typed') {
    return { negate: false, sure: true };
  }
  const isCard = kind === 'credit';
  const { rows, balances } = parseCsv(table, mapping);
  const amounts = rows.flatMap(({ amount }) => amount || []);
  const positive = amounts.filter((amount) => amount > 0).length / Math.max(1, amounts.length);
  const isMostlyIn = isCard && positive >= 0.7;
  if (balances.length > 0) {
    const turned = parseCsv(table, { ...mapping, negate: true }).balances;
    // Turning the amounts round leaves the balance alone when it falls as they rise.
    const isFalling = turned.every(({ balance }, index) => balance === balances[index]?.balance);
    return { negate: isFalling || isMostlyIn, sure: true };
  }
  if (isMostlyIn) return { negate: true, sure: false };
  return { negate: false, sure: amounts.some((amount) => amount < 0) };
}

function signatureOf(delimiter: Delimiter, columns: Column[], hasHeader: boolean): string {
  const shape = columns.map(({ header, isDate, isMoney }) =>
    hasHeader ? header : isDate ? 'date' : isMoney ? 'money' : 'text',
  );
  const layout = JSON.stringify([delimiter, hasHeader, ...shape]);
  return createHash('sha256').update(layout).digest('hex');
}
