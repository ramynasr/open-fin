import { createHash } from 'node:crypto';
import type { AccountKind } from '../../../shared/accounts.ts';
import {
  type CsvMapping,
  type DateOrder,
  type Delimiter,
  delimiters,
} from '../../../shared/imports.ts';
import { currencies } from '../../../shared/money.ts';
import type { CsvProfile } from './bank-profiles.ts';
import { type BankReading, readAsBank } from './banks.ts';
import {
  amountColumns,
  amountNames,
  balanceNames,
  type Column,
  clean,
  creditNames,
  currencyNames,
  dayNames,
  debitNames,
  findDirections,
  layOut,
  nameWay,
  postedNames,
  readsAsDate,
  sampleSize,
  type Way,
  wordWay,
} from './columns.ts';
import {
  type CsvReading,
  followBalance,
  hasManyColumns,
  isBlank,
  looksLikeRow,
  markOf,
  type Run,
  readCsv,
  readTable,
  textOf,
} from './csv.ts';
import { refuseFile } from './decode.ts';
import { type Examined, examine, isOneWay, type Kinds } from './examine.ts';
import { detectDateOrder, detectDecimal, parseAmount, parseDate, readsAsNumber } from './values.ts';

export interface Detection extends Examined {
  /** The best guess at how to read the file. What it takes for granted is in `questions`. */
  mapping: CsvMapping;
  /** The same for files with the same layout, to find the mapping that was saved for it. */
  signature: string;
  /** The bank whose files look like this one. */
  bank: BankReading | null;
}

/** What else is known about a file, or which profiles there are, for tests. */
interface Hints {
  /** The banks of the accounts it goes to, as the owner calls them. */
  institutions?: string[];
  profiles?: readonly CsvProfile[];
}

export function detectCsv(
  text: string,
  today: string,
  kinds?: Kinds,
  { institutions, profiles }: Hints = {},
): Detection {
  const kind = typeof kinds === 'function' ? undefined : kinds;
  const delimiter = detectDelimiter(text);
  const table = readTable(text, delimiter);
  const layout = findStart(table, today);
  const { body, columns } = layOut(table, layout, today);
  const readDates = (date: number | null) =>
    detectDateOrder(
      cellsIn(body, date).filter((cell) => /\d/.test(cell)),
      today,
    );
  const readDecimal = ({ amount, balance }: Pick<CsvMapping, 'amount' | 'balance'>) =>
    detectDecimal([...amountColumns(amount), balance].flatMap((index) => cellsIn(body, index)))
      .decimal;
  const bank = readAsBank({ delimiter, ...layout }, ...[columns, body, institutions, profiles]);
  if (bank) {
    // What the file proves goes before what the profile says.
    const dates = readDates(bank.mapping.date);
    const { date, dateOrder } = bank.mapping;
    const count = (order: DateOrder) =>
      cellsIn(body, date).filter((cell) => parseDate(cell, order)).length;
    // Files of other banks can have the same names, with days that this bank never writes.
    const isOther = dates !== null && count(dates.order) > count(dateOrder);
    if (isOther) bank.provenKinds = [];
    if (dates && (dates.sure || isOther)) bank.mapping.dateOrder = dates.order;
    bank.mapping.decimal = readDecimal(bank.mapping);
    const { amount, negate, decimal } = bank.mapping;
    const isBelow = (cell: string) => (parseAmount(cell, decimal) ?? 0) < 0;
    if (amount?.kind === 'signed' && !negate && !cellsIn(body, amount.column).some(isBelow)) {
      const told = guessDirections(bank.mapping, columns, body, kind)[0]?.amount;
      const isTold = told?.kind === 'typed' && told.out.length > 0 && told.in.length > 0;
      if (isTold) bank.mapping.amount = told;
    }
  }
  const findGuess = (): CsvMapping => {
    const roles = findRoles(columns, body, today);
    return {
      ...{ format: 'csv', delimiter, ...layout, ...roles },
      dateOrder: readDates(roles.date)?.order ?? 'YMD',
      decimal: readDecimal(roles),
      ...{ negate: false, idsUnstable: false, memoAsPayee: false },
    };
  };
  const guess = bank?.mapping ?? findGuess();

  // The balance is the best guide to the direction, except where it can be what is owed. A file can
  // have several, such as what is there and what is available.
  const directions = bank ? [guess, turnRound(guess)] : guessDirections(guess, columns, body, kind);
  const balances = new Set([guess.balance, ...balancesOf(columns).map(({ index }) => index)]);
  const canTurn = kind !== 'credit' && kind !== 'loan';
  const guesses = [...balances].flatMap((balance) =>
    (canTurn ? directions : directions.slice(0, 1)).map((mapping) => ({ ...mapping, balance })),
  );
  const [first] = guesses as [CsvMapping];
  const read = (mapping: CsvMapping) => ({ mapping, reading: readCsv(table, mapping) });
  let best = read(first);
  for (const other of guess.balance === null ? [] : guesses.slice(1)) {
    if (goes(best.reading, canTurn)) break;
    const next = read(other);
    if (goes(next.reading, canTurn)) best = next;
  }
  // Words that say the direction go before that.
  const isTold = first.amount?.kind === 'typed';
  // Each reading of a long file takes time, and without marks there is nothing to tell apart.
  const isMarked = best.reading.source.rows.some((row) => row.isMarked);
  if (isMarked && !isTold && !goes(best.reading, canTurn) && holdsMoney(best.reading, kinds)) {
    const apart = directions.map((mapping) => read({ ...mapping, balance: guess.balance }));
    best = apart.find((one) => goesApart(table, one)) ?? best;
  }
  const { mapping, reading } = best;
  return {
    mapping,
    ...examine(table, mapping, today, kinds, reading),
    signature: signatureOf(mapping, columns, bank?.id),
    bank,
  };
}

/** Whether every balance moves by the amounts, and up with money in when `isUp`. */
const goes = ({ accounts }: CsvReading, isUp: boolean) => {
  const compared = accounts.flatMap(({ run }) => (run && run.compared > 0 ? run : []));
  return (
    compared.length > 0 &&
    compared.every(({ fits }) => fits.length > 0 && (!isUp || fits.every(({ sign }) => sign === 1)))
  );
};

/**
 * Whether the balances prove that a file is read the right way in which only the marks at its amounts
 * tell two accounts apart: each currency then has a balance of its own. Their rows can alternate, so
 * only those of one currency are compared with each other. Rows without a mark all belong to one of the
 * currencies. A number whose rows do share one balance is left as one. Each account has to prove it,
 * because one of them can still be a card that nobody has said is one.
 */
function goesApart(
  table: string[][],
  { mapping, reading }: { mapping: CsvMapping; reading: CsvReading },
): boolean {
  const { balance, amount, currency, decimal } = mapping;
  if (balance === null || currency !== null || amount?.kind === 'perCurrency') return false;
  const { rows } = reading.source;
  if (!rows.some(({ isMarked }) => isMarked)) return false;
  return reading.accounts.every(({ places, run }) => {
    if (run && (run.compared === 0 || run.fits.length > 0)) return provesUp(run);
    const own = places.flatMap((place) => rows[place] ?? []);
    const posted = own.filter(({ pending }) => !pending);
    // One that no balance checks can be all that there is of an account, and the others of a card.
    const named = new Set(posted.map(({ currency }) => currency));
    if (own.some(({ amount, currency }) => amount === null || !named.has(currency))) return false;
    const steps = posted.map((row) => ({
      ...row,
      balance: parseAmount(table[row.line - 1]?.[balance] ?? '', decimal),
    }));
    // One balance through all rows can go with the wrong signs by chance once those are split, be it from
    // before or after each row. Then most steps from row to row are the amount of one of the two with its
    // other sign. A day that cannot be read does not say which row is the oldest.
    const days = steps.flatMap(({ date }) => date ?? []);
    const isFalling = (days[0] ?? '') > (days.at(-1) ?? '');
    const moves = steps.slice(1).flatMap((row, i) => {
      const [x, y] = [steps[i]?.balance ?? null, row.balance];
      // A row without a balance says nothing about the step to it or from it.
      if (x === null || y === null) return [];
      const moved = isFalling ? x - y : y - x;
      return [moved === -(row.amount ?? 0) || moved === -(steps[i]?.amount ?? 0)];
    });
    if (moves.filter((isNear) => isNear).length * 2 > moves.length) return false;
    return currencies.some((unmarked) =>
      currencies.every((one) =>
        provesUp(followBalance(steps.filter(({ currency }) => (currency ?? unmarked) === one))),
      ),
    );
  });
}

/**
 * Whether a balance goes up with money in and cannot mean anything else, such as what was there before
 * each row. A single step can go with an amount by chance.
 */
const provesUp = ({ compared, fits, checked }: Run) =>
  compared > 1 && checked.length > 0 && fits.every(({ sign }) => sign === 1);

/**
 * Whether one of the accounts is known to hold money, and none is a card or a loan, whose balance can
 * be what is owed.
 */
function holdsMoney({ source: { rows } }: CsvReading, kinds: Kinds): boolean {
  const known = new Set(
    rows.map(({ accountKey, currency }) =>
      typeof kinds === 'function' ? kinds({ accountKey, currency }) : kinds,
    ),
  );
  return known.has('cash') && !known.has('credit') && !known.has('loan');
}

const balancesOf = (columns: Column[]) =>
  columns.filter(({ header, hasNumbers }) => hasNumbers && balanceNames.test(header));

/** The ways to tell money in from money out in the columns that hold it, the likeliest first. */
function guessDirections(
  mapping: CsvMapping,
  columns: Column[],
  body: string[][],
  kind?: AccountKind,
): CsvMapping[] {
  const { amount, decimal } = mapping;
  const turned = turnRound(mapping);
  if (!amount) return [mapping];
  if (amount.kind === 'debitCredit') {
    const isNamed = nameWay(columns[amount.debit]?.header ?? '') !== null;
    return isNamed ? [mapping] : [mapping, turned];
  }
  const cells = amountColumns(amount).flatMap((index) => cellsIn(body, index));
  const sizes = cells.flatMap((cell) => parseAmount(cell, decimal) || []);
  const isMostlyPlus = sizes.filter((size) => size > 0).length * 2 >= sizes.length;

  if (amount.kind === 'signed') {
    const [type] = findDirections(columns, body, amount.column);
    if (type?.isTold) {
      // Signs that go with the words also give one to the words that are not known.
      const signs = (way: Way | null) =>
        new Set(
          body.flatMap((row) =>
            way === null || wordWay(row[type.index] ?? '') === way
              ? Math.sign(parseAmount(row[amount.column] ?? '', decimal) ?? 0) || []
              : [],
          ),
        );
      const [out, into] = [signs('out'), signs('in')];
      if (signs(null).size > 1) {
        if (!out.has(1) && !into.has(-1)) return [mapping];
        if (!out.has(-1) && !into.has(1)) return [turned];
      }
      const typed: CsvMapping = {
        ...mapping,
        amount: {
          ...{ kind: 'typed', column: amount.column, type: type.index },
          ...{ out: type.out, in: type.in },
        },
      };
      const isOnlyIn = type.out.length === 0 && !into.has(1);
      return isOnlyIn ? [mapping, typed, turned] : [typed, mapping, turned];
    }
    const way = nameWay(columns[amount.column]?.header ?? '');
    if (way) return (way === 'out') === isMostlyPlus ? [turned, mapping] : [mapping, turned];
  }
  // Only what differs from the usual way gets a mark, such as payments on a card.
  const marks = new Set(cells.map(markOf));
  if (marks.has('cr') && !marks.has('dr')) return [turned, mapping];
  // Purchases are usually the bulk of a card's rows.
  const isCard = kind === 'credit' || kind === 'loan';
  return isCard && isMostlyPlus ? [turned, mapping] : [mapping, turned];
}

/** The mark that gives the most lines with a date and an amount, and then the most cells. */
function detectDelimiter(text: string): Delimiter {
  // A long text can have thousands of commas in a file with other marks between its cells.
  const usable = delimiters.filter((delimiter) => !hasManyColumns(text, delimiter));
  const scores = usable.map((delimiter) => {
    const lines = readTable(text, delimiter, 60).filter((cells) => cells.length > 1);
    const rows = lines.filter(looksLikeRow).length;
    return { delimiter, rows, cells: lines.reduce((sum, cells) => sum + cells.length, 0) };
  });
  // A comma also stands in days and amounts, so it needs more rows than another mark.
  const isComma = ({ delimiter }: { delimiter: Delimiter }) => Number(delimiter === ',');
  scores.sort(
    (a, b) => b.rows - a.rows || (a.rows && isComma(a) - isComma(b)) || b.cells - a.cells,
  );
  const isRefused = usable.length < delimiters.length && !scores[0]?.rows;
  if (isRefused) refuseFile('This file has too many columns');
  return scores[0]?.delimiter ?? ',';
}

/**
 * Where the rows start, and the names above them. The first rows may be unreadable, so what lies
 * between the names and the first readable row belongs to the rows. A line with a date never holds
 * the names.
 */
function findStart(table: string[][], today: string) {
  const isDate = (cell: string) => readsAsDate(cell, today);
  const isFilled = (cells: string[]) => cells.filter((cell) => cell.trim() !== '').length > 1;
  const top = table.slice(0, 1000);
  const first = top.findIndex(looksLikeRow);
  if (first < 0) refuseFile('There are no transactions in this file');
  const width = table[first]?.length ?? 0;
  const dateColumn = table[first]?.findIndex(isDate) ?? 0;
  const above = top.slice(0, first).map((cells, index) => ({ cells, index }));
  const names = above.filter(
    ({ cells }) =>
      isFilled(cells) &&
      cells.length >= width - 1 &&
      !cells.some((cell) => isDate(cell) || readsAsNumber(cell)),
  );
  const header =
    names.findLast(({ cells }) => dayNames.test(clean(cells[dateColumn] ?? ''))) ?? names.at(-1);
  if (header) return { skipRows: header.index, hasHeader: true };
  // Without names, a remark above the rows is a line with fewer cells.
  const started =
    above.findLastIndex(
      ({ cells }) => !isBlank(cells) && (cells.length !== width || !isFilled(cells)),
    ) + 1;
  return { skipRows: started, hasHeader: false };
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

function findRoles(columns: Column[], body: string[][], today: string): Roles {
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
    filled.length >= Math.min(sampleSize, body.length) * 0.9 &&
    new Set(filled).size === filled.length;

  const date = take(postedNames, isDate) ?? take(dayNames, isDate);
  const anyDate = date ?? take(/(?:)/, isDate);
  // What is available can have credit or money on hold in it.
  const isOwn = (column: Column) => isAmount(column) && !/available|disponible/.test(column.header);
  const balance = take(balanceNames, isOwn) ?? take(balanceNames, isAmount);
  const named = findAmount(take, isAmount, body);
  const guess = named
    ? { amount: named, balance }
    : guessAmount(columns, body, { date: anyDate, balance }, today);
  for (const index of amountColumns(guess.amount)) taken.add(index);
  if (guess.balance !== null) taken.add(guess.balance);

  const accountKey =
    take(
      /^(?:account|acct|compte)$|(?:account|acct) (?:number|no|id)$|(?:numero|no) (?:du |de )?compte/,
    ) ?? take(/^card$|card (?:number|no|id)$|(?:numero|no) (?:du |de |de la )?carte/);
  const roles = {
    currency: take(/currency|devise/),
    checkNumber: take(/cheque|check/, ({ isCode }) => isCode),
    externalId: take(/transaction (?:id|number)|reference|^id$|fitid/, isDistinct),
    category: take(/categor/),
    tags: take(/^(?:tags?|labels?|etiquettes?)$/),
    status: take(/^(?:status|state|statut|etat)$/),
    notes: take(/^notes?$|comment/),
  };
  const isText = ({ filled, isDate, hasNumbers }: Column) =>
    filled.length > 0 && !isDate && !hasNumbers;
  const payee =
    take(/payee|merchant|beneficiaire|marchand/, isText) ??
    take(/description|libelle|details?|^name$|^nom$|text/, isText) ??
    longestText(columns.filter((column) => !taken.has(column.index) && isText(column)));
  if (payee !== null) taken.add(payee);
  const memo = columns.flatMap(({ index, header }) =>
    !taken.has(index) && /memo|description|details?|libelle/.test(header) ? [index] : [],
  );
  return {
    // A mapping has room for ten.
    ...{ date: anyDate, ...guess, memo: memo.slice(0, 10), ...roles },
    payee: payee === null ? [] : [payee],
    accountKey: accountKey === null ? [] : [accountKey],
    accountName: null,
  };
}

function findAmount(
  take: (pattern: RegExp, test?: (column: Column) => boolean) => number | null,
  isAmount: (column: Column) => boolean,
  body: string[][],
): CsvMapping['amount'] {
  const [CAD, USD] = (['CAD', 'USD'] as const).map(
    (one) => take(new RegExp(`^${one}?$`, 'i'), isAmount) ?? take(currencyNames[one], isAmount),
  ) as [number | null, number | null];
  if (CAD !== null && USD !== null) {
    const isFilled = (cells: string[], index: number) => /[1-9]/.test(textOf(cells, index) ?? '');
    const both = body.filter((cells) => isFilled(cells, CAD) && isFilled(cells, USD));
    // With both in most rows, one is what the other comes to.
    return both.length * 2 > body.length
      ? { kind: 'signed', column: CAD }
      : { kind: 'perCurrency', columns: { CAD, USD } };
  }
  const debit = take(debitNames, isAmount);
  const credit = take(creditNames, isAmount);
  if (debit !== null && credit !== null) return { kind: 'debitCredit', debit, credit };
  const named =
    take(/^(?:amount|montant)$/, isAmount) ?? take(amountNames, isAmount) ?? CAD ?? USD ?? debit;
  return named === null && credit === null
    ? null
    : { kind: 'signed', column: (named ?? credit) as number };
}

/**
 * Without a name that tells: the columns that a balance goes with. Otherwise two columns of which
 * each row fills one, or the first that holds money.
 */
function guessAmount(
  columns: Column[],
  body: string[][],
  known: { date: number | null; balance: number | null },
  today: string,
): Pick<CsvMapping, 'amount' | 'balance'> {
  const money = columns.filter((column) => column.isMoney && column.hasAmounts).slice(0, 8);
  const { decimal } = detectDecimal(money.flatMap(({ filled }) => filled));
  const rows = body.filter((cells) => /\d/.test(cells[known.date ?? -1] ?? ''));
  const read = (cells: string[], index: number) => parseAmount(cells[index] ?? '', decimal);
  /** Never both. A row with neither cannot be read, and there are few of those. */
  const isEither = (a: number, b: number) => {
    let empty = 0;
    for (const cells of rows) {
      if (read(cells, a) && read(cells, b)) return false;
      if (textOf(cells, a) === null && textOf(cells, b) === null) empty++;
    }
    return empty <= Math.max(1, rows.length * 0.1);
  };
  const free = money.flatMap(({ index }) =>
    index === known.balance || !rows.some((cells) => read(cells, index)) ? [] : index,
  );
  const guesses: NonNullable<CsvMapping['amount']>[] = [
    ...free.flatMap((debit, i) =>
      free.slice(i + 1).flatMap((credit) => {
        return isEither(debit, credit) ? [{ kind: 'debitCredit' as const, debit, credit }] : [];
      }),
    ),
    ...free.map((column) => ({ kind: 'signed' as const, column })),
  ];

  const readGuess = (cells: string[], amount: (typeof guesses)[number]) => {
    if (amount.kind !== 'debitCredit') return read(cells, amountColumns(amount)[0] ?? -1);
    const [debit, credit] = [amount.debit, amount.credit].map((index) =>
      textOf(cells, index) === null ? 0 : read(cells, index),
    ) as [number | null, number | null];
    return debit === null || credit === null ? null : Math.abs(credit) - Math.abs(debit);
  };

  const sample = rows.slice(0, sampleSize);
  const order = detectDateOrder(cellsIn(sample, known.date), today)?.order ?? 'YMD';
  const follows = (amount: (typeof guesses)[number], balance: number) => {
    const lines = sample.map((cells) => ({
      date: parseDate(cells[known.date ?? -1]?.trim() ?? '', order),
      amount: readGuess(cells, amount),
      balance: read(cells, balance),
    }));
    const { fits, compared } = followBalance(lines.filter(({ date }) => date !== null));
    // Two columns without a name can add up in a few rows by chance. Three seldom do.
    const isChance = known.balance === null && amount.kind === 'signed' && compared < 3;
    return isOneWay(fits) && !isChance;
  };
  const balances = known.balance === null ? free : [known.balance];
  for (const amount of guesses) {
    const others = balances.filter((index) => !amountColumns(amount).includes(index));
    const balance = others.find((index) => follows(amount, index));
    if (balance !== undefined) return { amount, balance };
  }
  return { amount: guesses[0] ?? null, balance: known.balance };
}

const cellsIn = (rows: string[][], index: number | null) =>
  index === null ? [] : rows.flatMap((cells) => textOf(cells, index) ?? []);

function longestText(columns: Column[]): number | null {
  const variety = ({ filled }: Column) => [...new Set(filled)].join('').length;
  return columns.toSorted((a, b) => variety(b) - variety(a))[0]?.index ?? null;
}

function turnRound(mapping: CsvMapping): CsvMapping {
  const { amount } = mapping;
  if (amount?.kind !== 'debitCredit') return { ...mapping, negate: !mapping.negate };
  return { ...mapping, amount: { ...amount, debit: amount.credit, credit: amount.debit } };
}

/** The lines above the names are part of it, since a mapping counts them. */
function signatureOf(
  { delimiter, skipRows, hasHeader }: CsvMapping,
  columns: Column[],
  bankId?: string,
): string {
  // Without names, a column that happens to be empty would make it another file.
  const isShape = bankId && !hasHeader;
  const shape = isShape
    ? [bankId]
    : columns.map(({ header, isDate, isMoney }) =>
        hasHeader ? header : isDate ? 'date' : isMoney ? 'money' : 'text',
      );
  const layout = JSON.stringify([delimiter, skipRows, hasHeader, ...shape]);
  return createHash('sha256').update(layout).digest('hex');
}
