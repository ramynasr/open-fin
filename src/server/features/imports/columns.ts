import { type CsvMapping, maxWords } from '../../../shared/imports.ts';
import { foldText } from '../../../shared/names.ts';
import { isBlank, textOf } from './csv.ts';
import { detectDateOrder, parseAmount } from './values.ts';

/* What the columns are called. Such names shape the proposal and never prove a direction. */
export const postedNames = /post|inscription|comptab/;
export const dayNames = /date|jour|day/;
export const balanceNames = /balance|solde/;
export const amountNames = /amount|montant|^amt$|^value$|^sum$/;
/** Other names with such a word can be of a fee, or of the amount in another currency. */
export const plainAmountNames =
  /^(?:transaction )?(?:amount|montant)(?: cad| usd)?$|^amt$|^value$|^sum$/;
export const debitNames = /debit|withdraw|retrait|(?:paid|money|funds) out/;
export const creditNames = /credit|deposit|depot|(?:paid|money|funds) in/;
export const currencyNames = { CAD: /^cad$|\bcad$/, USD: /^usd?$|\busd$/ };
const directionNames =
  /^(?:(?:transaction |entry )?type|direction|sens|debit credit|credit debit|dr cr|cr dr|d c|c d)$/;
const outWords =
  /^(?:d|dr|db|out|sale|debit|debits|withdrawal|purchase|expense|retrait|achat|sortie)$/;
const inWords =
  /^(?:c|cr|in|credit|credits|deposit|income|refund|return|depot|entree|remboursement)$/;

export type Way = 'out' | 'in';
export const nameWay = (name: string): Way | null =>
  debitNames.test(name) === creditNames.test(name) ? null : debitNames.test(name) ? 'out' : 'in';
export const wordWay = (word: string): Way | null => {
  const text = foldText(word).trim();
  return outWords.test(text) ? 'out' : inWords.test(text) ? 'in' : null;
};

/** Cells that are enough to tell what a column holds. */
export const sampleSize = 300;

export interface Column {
  index: number;
  /** In small letters, without accents and marks. */
  header: string;
  /** The first cells that are not empty, wherever they are in the file. */
  filled: string[];
  isDate: boolean;
  /** At least one is a date. */
  hasDates: boolean;
  /** At least half are numbers, which is enough for a column with a telling name. */
  hasNumbers: boolean;
  /** One of all its numbers is not zero. */
  hasAmounts: boolean;
  /** At least one has cents. */
  hasCents: boolean;
  /** Most have cents, unlike numbers of accounts and cheques. */
  isMoney: boolean;
}

type Layout = Pick<CsvMapping, 'skipRows' | 'hasHeader'>;

/** The rows of a file and what its columns hold. */
export function layOut(table: string[][], { skipRows, hasHeader }: Layout, today: string) {
  const header = hasHeader ? (table[skipRows] ?? []) : [];
  const body = table.slice(skipRows + (hasHeader ? 1 : 0)).filter((cells) => !isBlank(cells));
  return { header, body, columns: readColumns(header, body, today) };
}

function readColumns(header: string[], body: string[][], today: string): Column[] {
  const width = Math.min(200, Math.max(header.length, usualWidth(body.slice(0, sampleSize)).width));
  return Array.from({ length: width }, (_, index) => {
    const filled: string[] = [];
    for (const cells of body) {
      const text = textOf(cells, index);
      if (text !== null && filled.push(text) === sampleSize) break;
    }
    const share = (test: (text: string) => boolean) =>
      filled.filter(test).length / Math.max(1, filled.length);
    // A line with a total has a word here.
    const days = filled.filter((text) => /\d/.test(text));
    const isDate = days.length * 2 >= filled.length && detectDateOrder(days, today) !== null;
    const numbers = isDate ? 0 : share(readsAsNumber);
    const hasNumbers = numbers >= 0.5;
    const cents = numbers && share((text) => /\d[.,]\d{1,2}\D*$/.test(text) && readsAsNumber(text));
    return {
      ...{ index, filled, isDate, hasNumbers, header: clean(header[index] ?? '') },
      hasDates: isDate || (!hasNumbers && days.some((text) => readsAsDate(text, today))),
      hasAmounts: numbers > 0 && body.some((cells) => isAmount(cells[index] ?? '')),
      hasCents: cents > 0,
      isMoney: hasNumbers && cents >= 0.5,
    };
  });
}

export const clean = (header: string) =>
  foldText(header)
    .replaceAll(/[^a-z\d]+/g, ' ')
    .trim();

export function usualWidth(table: string[][]) {
  const widths = [...Map.groupBy(table, (cells) => cells.length)];
  const [usual] = widths.sort(([a, x], [b, y]) => y.length - x.length || b - a);
  return { width: usual?.[0] ?? 0, count: usual?.[1].length ?? 0 };
}

export const readsAsNumber = (text: string) =>
  parseAmount(text, '.') !== null || parseAmount(text, ',') !== null;
/** Whether it is a number other than zero. */
export const isAmount = (text: string) => /[1-9]/.test(text) && readsAsNumber(text);
export const readsAsDate = (text: string, today: string) => detectDateOrder([text], today) !== null;

/** The different texts of a column and how often it has each, or none when there are too many. */
export function countWords(body: string[][], index: number): Map<string, number> {
  const words = new Map<string, number>();
  for (const cells of body) {
    const word = textOf(cells, index);
    if (word === null) continue;
    words.set(word, (words.get(word) ?? 0) + 1);
    if (words.size > 2 * maxWords || word.length > 80) return new Map();
  }
  return words;
}

/**
 * The columns with words that say a direction, the likeliest first. `isTold` is false when it only
 * has words for one way: that can as well be the type of the account or of a card. Its name can
 * still tell.
 */
export function findDirections(columns: Column[], body: string[][], amount: number) {
  const found = columns.flatMap(({ index, header, isDate, hasNumbers }) => {
    if (index === amount || isDate || hasNumbers) return [];
    const words = [...countWords(body, index)];
    const [out, into] = (['out', 'in'] as const).map((way) =>
      words.filter(([word]) => wordWay(word) === way),
    ) as [typeof words, typeof words];
    const known = [...out, ...into].reduce((sum, [, count]) => sum + count, 0);
    // "Income" as a category is what the money was for.
    if (known === 0 || /categor/.test(header)) return [];
    const isPerRow = out.length > 0 && into.length > 0;
    const isTold = isPerRow || directionNames.test(header);
    const texts = (some: typeof words) => some.map(([word]) => word).slice(0, maxWords);
    return [{ index, known, isTold, isPerRow, out: texts(out), in: texts(into) }];
  });
  return found.toSorted((a, b) => Number(b.isTold) - Number(a.isTold) || b.known - a.known);
}

/** Every column that a mapping uses. */
export const columnsOf = (mapping: CsvMapping): number[] => {
  const { amount, payee, memo, accountKey, date, category, tags, notes } = mapping;
  const { externalId, checkNumber, status, balance, currency, accountName } = mapping;
  return [
    ...[...amountColumns(amount), ...payee, ...memo, ...accountKey],
    ...(amount?.kind === 'typed' ? [amount.type] : []),
    ...[date, category, tags, notes, externalId, checkNumber, status, balance, currency],
    accountName,
  ].filter((column) => column !== null);
};

export const amountColumns = (amount: CsvMapping['amount']): number[] => {
  if (!amount) return [];
  if (amount.kind === 'debitCredit') return [amount.debit, amount.credit];
  if (amount.kind === 'perCurrency') return Object.values(amount.columns);
  return [amount.column];
};
