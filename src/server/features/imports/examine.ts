import type { AccountKind } from '../../../shared/accounts.ts';
import {
  type CsvMapping,
  dateOrders,
  type FileAccount,
  type ImportColumn,
  type ImportQuestion,
} from '../../../shared/imports.ts';
import { foldText } from '../../../shared/names.ts';
import {
  accountNames,
  amountColumns,
  balanceNames,
  type Column,
  clean,
  countWords,
  creditNames,
  currencyNames,
  debitNames,
  earlierNames,
  findDirections,
  isBalanceName,
  layOut,
  nameWay,
  plainAmountNames,
  postedNames,
  type Way,
  wordWay,
} from './columns.ts';
import {
  type AccountReading,
  type CsvReading,
  isDay,
  markOf,
  pendingWords,
  readCsv,
  textOf,
  usualWidth,
} from './csv.ts';
import { shownKey } from './keys.ts';
import type { ParsedRow } from './parsed.ts';
import {
  detectDateOrder,
  detectDecimal,
  isAmbiguousDate,
  isAmount,
  isMoneyText,
  parseAmount,
  parseDate,
  readsAsNumber,
} from './values.ts';

/** What kind each account in a file is. One value says that it is the same for all of them. */
export type Kinds = AccountKind | undefined | ((account: FileAccount) => AccountKind | undefined);

/** What a file proves about the signs of one of its accounts. */
export interface Sign {
  account: FileAccount;
  /** A balance follows every amount, or a row that it does follow is written the same way. */
  isProven: boolean;
  /** A balance goes the other way, for all of them or for single ones. */
  isOpposed: boolean;
  /**
   * Money in that no balance has yet: a pending row, or one after the last balance. Some banks write
   * the purchases among those without a minus.
   */
  hasPendingIn: boolean;
}

export interface Examined {
  questions: ImportQuestion[];
  columns: ImportColumn[];
  /** Which of these the file leaves no other way to read. */
  proven: ('dateOrder' | 'decimal')[];
  signs: Sign[];
  /**
   * How many of the lines that are no rows the question about them names: `rows unread`, or
   * `date missing` when no line is one.
   */
  askedLeftOut: number;
}

/** Whether a question says itself what comes of the lines that are no rows. */
export const isAboutLeftOut = ({ about, reason }: Pick<ImportQuestion, 'about' | 'reason'>) =>
  (about === 'rows' && reason === 'unread') || (about === 'date' && reason === 'missing');

/**
 * What a file does not prove about a mapping, whether it was detected, saved or chosen. `isSettled`
 * says which questions about the dates the owner has answered, because the signs depend on those.
 */
export function examine(
  table: string[][],
  mapping: CsvMapping,
  today: string,
  kinds?: Kinds,
  reading: CsvReading = readCsv(table, mapping),
  isSettled?: (question: Pick<ImportQuestion, 'about' | 'reason'>) => boolean,
): Examined {
  const { header, body, columns } = layOut(table, mapping, today);
  const { doubts, ...rest } = lookInto(table, mapping, today, kinds, reading, isSettled);
  const leftOut = new Set(reading.leftOut);
  const asked = doubts.filter(isAboutLeftOut).flatMap(({ lines }) => lines);
  return {
    ...rest,
    askedLeftOut: asked.filter((line) => leftOut.has(line)).length,
    questions: doubts.map(
      ({ shown, ...doubt }): ImportQuestion => ({
        ...doubt,
        lines: (shown ?? doubt.lines).slice(0, doubt.reason === 'unread' ? 50 : 2),
        rows: doubt.lines.length,
      }),
    ),
    columns: columns.map(({ index, filled, isDate, hasNumbers, isCode, header: name }) => {
      // The whole number of an account is not shown, also not when the column is read as another.
      const isNumber = mapping.accountKey.includes(index) || (isCode && accountNames.test(name));
      return {
        index,
        name: header[index]?.trim() || null,
        samples: [...new Set(filled)].slice(0, 5).map((sample) => {
          if (isNumber) return shownKey(sample);
          // A moment is as long as a number of a card.
          return (isDate ? sample : reading.hide(sample, index)).slice(0, 200);
        }),
        words:
          isDate || hasNumbers || isNumber
            ? []
            : [...countWords(body, index).keys()].filter(
                (word) => word.length <= 80 && reading.hide(word, index) === word,
              ),
      };
    }),
  };
}

/** A question with every line that it is about, and the ones that show it when those differ. */
interface Doubt extends Omit<ImportQuestion, 'rows'> {
  shown?: number[];
}

/** The questions with all their lines, by which tests tell whether each row is covered. */
export const findDoubts = (
  table: string[][],
  mapping: CsvMapping,
  today: string,
  kinds?: Kinds,
): Doubt[] => lookInto(table, mapping, today, kinds, readCsv(table, mapping)).doubts;

function lookInto(
  table: string[][],
  mapping: CsvMapping,
  today: string,
  kinds: Kinds,
  reading: CsvReading,
  isSettled: (doubt: Doubt) => boolean = () => false,
) {
  const file = { table, mapping, reading, ...layOut(table, mapping, today) };
  const dates = examineDates(file, today);
  const rivals = findRivals(file);
  const amounts = examineAmounts(file, rivals);
  // Which row is the oldest depends on the days, and the direction of the balance on that.
  const signs = examineSigns(file, kinds, dates.doubts.every(isSettled));
  const proven: Examined['proven'] = [
    ...(dates.isProven ? (['dateOrder'] as const) : []),
    ...(amounts.isProven ? (['decimal'] as const) : []),
  ];
  const rows = examineRows(file, rivals);
  return {
    ...{ proven, signs: signs.signs },
    doubts: [...dates.doubts, ...rows, ...amounts.doubts, ...signs.doubts],
  };
}

/** A part of the questions, and whether the file leaves no other way to read what they are about. */
interface Found {
  doubts: Doubt[];
  isProven: boolean;
}

interface File {
  table: string[][];
  mapping: CsvMapping;
  reading: CsvReading;
  body: string[][];
  columns: Column[];
}

function examineDates({ table, mapping, reading, columns }: File, today: string): Found {
  const { rows } = reading.source;
  const chosen = mapping.date;
  if (chosen === null) {
    const lines = [...linesOf(rows), ...reading.leftOut];
    return { doubts: [{ about: 'date', reason: 'missing', lines }], isProven: false };
  }
  const cell = (line: number, column: number) => table[line - 1]?.[column]?.trim() ?? '';
  const found: Doubt[] = [];
  // Next to a column that is called the posted date, only another one like it counts.
  const isPosted = postedNames.test(columns[chosen]?.header ?? '');
  const isLikePosted = ({ index, header }: Column) =>
    index !== chosen && (!isPosted || postedNames.test(header));
  const others = columns.filter((column) => column.hasDates && isLikePosted(column));
  // A column of which every day is damaged is one too. A word such as "Pending" stands for none.
  const isBroken = (text: string) => isFilled(text) && !pendingWords.test(foldText(text));
  const isNamedDay = (header: string) => /\b(?:date|jour|day)\b|post|^(?:when|on)$/.test(header);
  const broken = columns.filter(
    (column) =>
      isLikePosted(column) &&
      !column.hasDates &&
      column.filled.some(
        (text) =>
          isBroken(text) &&
          (isNamedDay(column.header) || (column.hasNumbers ? isLostDay(text) : isDay(text))),
      ),
  );
  const dayAt = (line: number, column: number) => {
    const text = cell(line, column);
    return parseDate(text, mapping.dateOrder) ?? text;
  };
  const differing = rows.filter(
    ({ line }) =>
      others.some(({ index }) => dayAt(line, index) !== dayAt(line, chosen)) ||
      broken.some(({ index }) => isBroken(cell(line, index))),
  );
  if (differing.length > 0) {
    found.push({ about: 'date', reason: 'several', lines: linesOf(differing) });
  }

  // Rows without a day are named elsewhere. They do not keep the others from being looked at.
  const days = rows
    .map(({ line }) => ({ line, day: cell(line, chosen) }))
    .filter(({ day }) => dateOrders.some((order) => parseDate(day, order)));
  const dates = detectDateOrder(
    days.map(({ day }) => day),
    today,
  );
  if (dates && !dates.sure) {
    const unclear = days.filter(({ day }) => isAmbiguousDate(day));
    const lines = linesOf(unclear.length > 0 ? unclear : days);
    found.push({ about: 'dateOrder', reason: 'unproven', lines });
  } else if (dates && dates.order !== mapping.dateOrder) {
    const wrong = days.filter(
      ({ day }) => parseDate(day, dates.order) !== parseDate(day, mapping.dateOrder),
    );
    if (wrong.length > 0) {
      found.push({ about: 'dateOrder', reason: 'contradicted', lines: linesOf(wrong) });
    }
  }
  // Not when all days are such as 1 January, which every order reads.
  const read = days.filter(({ day }) => parseDate(day, mapping.dateOrder));
  const isOnly = dateOrders.every(
    (order) => order === mapping.dateOrder || read.some(({ day }) => !parseDate(day, order)),
  );
  return { doubts: found, isProven: isOnly && !!dates?.sure && dates.order === mapping.dateOrder };
}

/** Eight digits that would be a day if that month were longer. */
const isLostDay = (text: string) =>
  /^(?:19|20)\d\d(?:0[1-9]|1[0-2])(?:29|3[01])$/.test(text) && parseDate(text, 'YMD') === null;

const linesOf = (rows: { line: number }[]) => rows.map(({ line }) => line);

/**
 * The columns that the mapping does not read as money and that hold some, with the test for a cell
 * in them. Names say little about that: only those of balances and of numbers such as that of a
 * cheque rule it out.
 */
function findRivals({ table, body, mapping, columns }: File) {
  const { amount, payee, memo, category, tags } = mapping;
  const own = amountColumns(amount);
  const isNamed = own.length > 0 && own.every((index) => isAmountName(columns[index]?.header));
  const texts = new Set([...payee, ...memo, category, tags]);
  const lines = table.slice(mapping.skipRows + (mapping.hasHeader ? 1 : 0));
  return columns.flatMap(({ index, header, isDate, isCode, hasNumbers }) => {
    if (own.includes(index) || isBalanceName(header)) return [];
    // Without a name that tells, a column of zeros can be the one with the money too.
    const isSame = isNamed ? isAmount : readsAsNumber;
    const isOther = isDate || isCode || (texts.has(index) && !hasNumbers);
    const holdsMoney = isOther ? isMoneyText : isSame;
    // Among numbers, anything else stands for one that is not known yet. The name can say that it is
    // one too, and so can the rows whose cells are out of their places.
    const isMoneyName = isAmountName(header) && index !== typeOf(amount);
    const hasMoney = () => body.some((cells) => isMoneyText(cells[index] ?? ''));
    // A number of an account with dashes, among others without, is no amount to be cleared up.
    const isExpected =
      !isCode &&
      (hasNumbers ||
        isMoneyName ||
        (!isDate && hasMoney()) ||
        (!isOther && isMostlyNumbers(lines, index)));
    const isUnclear = (text: string) =>
      isExpected && isFilled(text) && !readsAsNumber(text) && (hasNumbers || !wordWay(text));
    const isRival = (text: string) => holdsMoney(text) || isUnclear(text);
    return lines.some((cells) => isRival(cells[index] ?? ''))
      ? [{ index, holdsMoney: isRival }]
      : [];
  });
}
type Rivals = ReturnType<typeof findRivals>;

/** The columns with words that the mapping has no use for. */
function findUnknown({ mapping, columns }: File): number[] {
  const { amount, date, balance, payee, memo, accountKey, category, tags, notes } = mapping;
  const { status, currency, checkNumber, externalId } = mapping;
  const used = new Set([
    ...[...amountColumns(amount), typeOf(amount), date, balance, ...payee, ...memo, ...accountKey],
    ...[category, tags, notes, status, currency, checkNumber, externalId],
  ]);
  return columns.flatMap(({ index, header, filled, hasDates }) =>
    used.has(index) || hasDates || filled.length === 0 || isBalanceName(header) ? [] : index,
  );
}

function isMostlyNumbers(lines: string[][], index: number) {
  const filled = lines.flatMap((cells) => textOf(cells, index) ?? []);
  return filled.length > 0 && filled.filter(readsAsNumber).length * 2 >= filled.length;
}

const typeOf = (amount: CsvMapping['amount']) => (amount?.kind === 'typed' ? amount.type : null);

/**
 * Those that say something else than the mapping in at least one row. Where another column has the
 * same, zero or nothing in all of them, it does not matter which of the two holds the money. But a
 * column that has the same in some rows and says zero in another can be the one that holds it, and
 * then no money moved there. Not when it is half of a pair, whose other half has the money there.
 */
function findDiffering({ table, mapping, reading }: File, rivals: Rivals) {
  const rows = reading.source.rows.map(({ line, amount }) => ({
    amount: Math.abs(amount ?? Number.NaN),
    /** Undefined when there is no money, and null when it cannot be read. */
    sizes: rivals.map(({ index, holdsMoney }) => {
      const text = table[line - 1]?.[index] ?? '';
      const size = parseAmount(text, mapping.decimal);
      if (size !== 0 && !holdsMoney(text)) return undefined;
      return size === null ? null : Math.abs(size);
    }),
  }));
  const isPair = memoizePairs((one, other) =>
    rows.every(({ sizes }) => !sizes[one] || !sizes[other]),
  );
  return rivals.filter((_, i) => {
    const isAlike = rows.some(({ amount, sizes }) => amount !== 0 && sizes[i] === amount);
    return rows.some(({ amount, sizes }) => {
      const size = sizes[i];
      if (size === undefined || size === amount) return false;
      return size !== 0 || (isAlike && !sizes.some((it, j) => it === amount && isPair(i, j)));
    });
  });
}

/** What programs write where they have no value. */
const isErrorMark = (text: string) =>
  /^(?:#[a-z\d/]+[!?]?|\?+|n\/?a|n\.a\.?|unknown|error)$/i.test(text);

/** Whether most of a column says what kind of row it is, such as "Credit" or "Posted". */
function isOfWords({ filled }: Column) {
  const known = filled.filter((cell) => {
    const text = foldText(cell).trim();
    return pendingWords.test(text) || /^(?:posted|cleared|completed)$/.test(text) || wordWay(text);
  });
  return known.length * 2 > filled.length && !filled.some((text) => /\d/.test(text));
}

const isRival = (rivals: Rivals, cells: string[]) =>
  rivals.some(({ index, holdsMoney }) => holdsMoney(cells[index] ?? ''));

const isFilled = (text: string) => textOf([text], 0) !== null;

type CellKind = 'number' | 'day' | 'text';
const kindOf = (text: string): CellKind | null =>
  !isFilled(text) ? null : readsAsNumber(text) ? 'number' : isDay(text) ? 'day' : 'text';

/**
 * Whether each cell of a row holds the kind of thing that these rows have in its column. Where one
 * does not, the cells can have moved, even when there are as many as there should be.
 */
function layoutOf(rows: string[][]): (cells: string[]) => boolean {
  const counts: Partial<Record<CellKind, number>>[] = [];
  for (const cells of rows) {
    for (const [index, text] of cells.entries()) {
      const kind = kindOf(text);
      const column = counts[index] ?? {};
      if (kind) column[kind] = (column[kind] ?? 0) + 1;
      counts[index] = column;
    }
  }
  const among = new Set(rows);
  return (cells) =>
    cells.every((text, index) => {
      const kind = kindOf(text);
      if (!kind) return true;
      const own = among.has(cells) ? 1 : 0;
      const column = counts[index] ?? {};
      if ((column[kind] ?? 0) > own) return true;
      const others = Object.values(column).reduce((sum, count) => sum + count, 0) - own;
      return others === 0 && !isMoneyText(text);
    });
}

/** Half of a number in brackets, whose cents went into the next cell. */
const isTorn = (text: string) =>
  /^[\s($\d.,)-]*\d[\s\d.,)-]*$/.test(text) && text.includes('(') !== text.includes(')');

/** Whether a quote in the wrong place made one cell of a text and the number after it. */
const isJoined = (text: string, delimiter: string) =>
  text
    .split(delimiter)
    .slice(1)
    .some((part) => /^\s*"\W*\d/.test(part) || isMoneyText(part.replaceAll('"', '')));

const totalWords =
  /^(?:(?:sub ?|grand )?totals?(?: (?:debits?|credits?|withdrawals|deposits|amount|general))?|(?:(?:opening|closing|starting|ending|previous|current|new|final) )?balance(?: (?:(?:brought |carried )?forward))?|solde(?: (?:initial|final|precedent|d ouverture|de cloture|reporte))?)$/;

/** Every row is read, or it is named here. Lines without money are only counted. */
function examineRows({ table, mapping, reading, columns }: File, rivals: Rivals): Doubt[] {
  const { amount, date, delimiter } = mapping;
  if (!amount || date === null) return [];
  const { source, leftOut } = reading;
  const own = amountColumns(amount);
  const width = columns.length;
  const holdsMoney = (cells: string[]) =>
    own.some((column) => isFilled(cells[column] ?? '')) ||
    isRival(rivals, cells) ||
    cells.some(isTorn) ||
    // With another column for the days, the one that was chosen can hold it.
    isMoneyText(cells[date] ?? '') ||
    // The number of a cheque can be what it was for, when nothing else is.
    columns.some(({ index, isCode }) => isCode && isAmount(cells[index] ?? '')) ||
    // A quote in the wrong place makes one cell of an amount and the text before it.
    cells.some(
      (text, i) =>
        i !== date && /\d/.test(text) && (cells.length !== width || text.includes(delimiter)),
    );
  const isTotal = (cells: string[]) => {
    const texts = cells.map(clean);
    // Next to a day, any of the texts can say so.
    if (/\d/.test(cells[date] ?? '')) return texts.some((text) => totalWords.test(text));
    return totalWords.test(texts[date] || (texts.find(Boolean) ?? ''));
  };
  // What was taken for a title or for the names of the columns, and looks like a row, is one.
  const above = mapping.skipRows + (mapping.hasHeader ? 1 : 0);
  // With the wrong column for the days, any of the others can say that it is a row.
  const isUndated = source.rows.every((row) => row.date === null);
  const hasDay = (cells: string[]) =>
    isDay(cells[date] ?? '') ||
    cells.some((text, i) => (isUndated || columns[i]?.hasDates) && isDay(text));
  const names = mapping.hasHeader ? (table[mapping.skipRows] ?? []).map(clean) : null;
  const [start, end] = [source.rows[0]?.line ?? 0, source.rows.at(-1)?.line ?? 0];
  const isNames = (line: number, cells: string[]) =>
    names !== null && line > above && cells.every((text, i) => clean(text) === names[i]);
  // What is left of a row that lost its day or its end. A title stands in the first cell alone.
  const isRemains = (line: number, cells: string[]) => {
    const places = cells.flatMap((text, i) => (isFilled(text) ? i : []));
    return places.length >= 3 || (line > start && line < end && places.some((i) => i > 0));
  };
  const lines = [
    ...leftOut.filter((line) => {
      const cells = table[line - 1] ?? [];
      const isRow = line <= above || hasDay(cells) || holdsMoney(cells) || isRemains(line, cells);
      return isRow && !isTotal(cells) && !isNames(line, cells);
    }),
    ...source.rows.flatMap((row) => {
      const cells = table[row.line - 1] ?? [];
      if (row.amount !== null && row.date !== null) return [];
      // A word that the mapping does not know is a question of its own.
      if (row.date !== null && isNewWord(cells, mapping)) return [];
      // With a day it is a row, also when what is missing is in a column that nobody looked at.
      const isRow = (hasDay(cells) || isRemains(row.line, cells)) && !isTotal(cells);
      return row.amount !== null || isRow || holdsMoney(cells) ? row.line : [];
    }),
  ].toSorted((a, b) => a - b);
  return lines.length > 0 ? [{ about: 'rows', reason: 'unread', lines }] : [];
}

/** Whether only the word in the type column keeps the amount from being read. */
function isNewWord(cells: string[], { amount, decimal }: CsvMapping) {
  if (amount?.kind !== 'typed' || textOf(cells, amount.type) === null) return false;
  const word = foldText((cells[amount.type] ?? '').trim());
  const isKnown = [...amount.out, ...amount.in].some((one) => foldText(one) === word);
  return !isKnown && parseAmount(cells[amount.column] ?? '', decimal) !== null;
}

/** Whether the columns hold the money, and what their commas and points mean. */
function examineAmounts(file: File, rivals: Rivals): Found {
  const { table, mapping, reading, columns } = file;
  const { amount, decimal } = mapping;
  const { rows } = reading.source;
  if (!amount) {
    const lines = [...linesOf(rows), ...reading.leftOut];
    return { doubts: [{ about: 'amount', reason: 'missing', lines }], isProven: false };
  }
  const found: Doubt[] = [];
  const own = amountColumns(amount);
  // Only the column that holds the money moves a balance by what it says, and it does so for every
  // row of that account.
  const isTrusted = canTrust(mapping, columns, reading) && !hasOtherReading(file, rivals);
  // Where no name tells, a column that holds the money of one row can hold it in all of them.
  const isUnnamed = !own.every((index) => isAmountName(columns[index]?.header));
  // A column that is all words can be the one with the money too, when each amount is damaged.
  // A zero beside the only amount of a file says nothing: it can be what was paid, and the other the
  // balance.
  const differing = isUnnamed && rows.length === 1 ? rivals : findDiffering(file, rivals);
  const unknown = findUnknown(file).filter((index) => {
    const column = columns[index];
    // Those of numbers are among the ones above.
    if (!column || column.hasNumbers) return false;
    return column.filled.some(isErrorMark) || (isUnnamed && !isOfWords(column));
  });
  const isPair =
    amount.kind === 'debitCredit' &&
    own.some((index) => nameWay(columns[index]?.header ?? '') === null);
  const inRows = rows.map(({ line }) => table[line - 1] ?? []);
  const named = mapping.hasHeader ? (table[mapping.skipRows]?.length ?? 0) : 0;
  // Every row can have one more mark at its end than the names have.
  const width = inRows.some((cells) => cells.length === named) ? named : usualWidth(inRows).width;
  const withBoth = inRows.filter(
    (cells) => own.filter((index) => isAmount(cells[index] ?? '')).length > 1,
  ).length;
  // One of them is what the other comes to, and a row with a single amount does not say which.
  const isConverted = amount.kind === 'perCurrency' && withBoth > 0 && withBoth * 2 >= rows.length;
  const isOddFile = reading.traces.some(({ shape }) => shape !== null);
  const balanceOf = (cells: string[]) => textOf(cells, mapping.balance ?? -1);
  const withBalance = inRows.filter((cells) => balanceOf(cells) !== null).length;
  const hasBalances = withBalance * 2 >= rows.length;
  /** Whether a cell before the balance was lost, so that this one can stand for the amount. */
  const isBalanceGone = (row: ParsedRow, cells: string[]) =>
    hasBalances &&
    !row.pending &&
    !readsAsNumber(balanceOf(cells) ?? '') &&
    (isOddFile || mapping.payee.some((index) => isOddText(cells[index] ?? '')));
  /**
   * Whether the amount stands where the text belongs, as the cell before it was lost. Then one is
   * missing at the end too, or the number is the name of a shop.
   */
  const isTextGone = (cells: string[]) =>
    !isFilled(cells[width - 1] ?? '') &&
    mapping.payee.some((index) => !columns[index]?.hasNumbers && readsAsNumber(cells[index] ?? ''));
  /** Whether the cents went into the next cell: "-188,81" between commas. */
  const isSplit = (cells: string[], column: number) =>
    isOddFile &&
    mapping.delimiter === ',' &&
    /^\D*\d+(?:[ .']\d{3})*$/.test(cells[column] ?? '') &&
    /^\d\d$/.test((cells[column + 1] ?? '').trim());
  const isEither = memoizePairs((one, other) =>
    rows.every(({ line }) => {
      const cells = table[line - 1] ?? [];
      return ![one, other].every((index) => isAmount(cells[index] ?? ''));
    }),
  );
  const unsure = reading.accounts.flatMap(({ places, run }) => {
    const followed = new Set(isTrusted ? run?.followed : []);
    const isDisputed = findDisputes(file, isEither, [...followed]);
    const seen = new Set([...followed].map((place) => reading.traces[place]?.column));
    const isLaidOut = layoutOf([...followed].map((place) => inRows[place] ?? []));
    return places.flatMap((place) => {
      const [row, trace] = [rows[place], reading.traces[place]];
      if (!row || !trace || row.amount === null) return [];
      const cells = table[row.line - 1] ?? [];
      // One column on, an amount and its balance change places, and still go with the one before.
      const isLonger = cells.length > width;
      // A balance that stays as it is says nothing about the money in another column.
      const isPassedOver =
        row.amount === 0 &&
        rivals.some(({ index, holdsMoney }) => {
          const text = cells[index] ?? '';
          return holdsMoney(text) && (isAmount(text) || !readsAsNumber(text));
        });
      // One column short, the balance can stand where the amount belongs in the same way.
      // One that only leaves out empty cells at its end has all others where they belong.
      // Unless it says zero, and the amount can have been in one of those.
      const isCutOff = row.amount === 0 && differing.some(({ index }) => index >= cells.length);
      const isShortened = cells.length > (mapping.balance ?? -1) && isLaidOut(cells) && !isCutOff;
      const isInPlace = !isLonger && (cells.length >= width || isShortened);
      if (followed.has(place) && isInPlace && !isPassedOver) return [];
      const isMoved =
        trace.shape !== null ||
        isBalanceGone(row, cells) ||
        isTextGone(cells) ||
        isSplit(cells, trace.column ?? -1) ||
        cells.some((text) => isTorn(text) || isJoined(text, mapping.delimiter));
      const isUnknown = unknown.some((index) => isFilled(cells[index] ?? ''));
      const isRivalled =
        isConverted || isUnknown || (isUnnamed ? differing.length > 0 : isRival(differing, cells));
      const isSeen =
        !isLonger &&
        !isPassedOver &&
        !isBalanceGone(row, cells) &&
        !isTextGone(cells) &&
        !isSplit(cells, trace.column ?? -1) &&
        trace.shape === null &&
        seen.has(trace.column) &&
        !isDisputed(place);
      if (isSeen && (row.amount !== 0 || !(isMoved || isRivalled))) return [];
      // Two columns without names are only a pair if the balance goes with both.
      return { line: row.line, isMoved, isDoubtful: isPair || isRivalled || isDisputed(place) };
    });
  });
  const inOrder = (some: typeof unsure) => linesOf(some).toSorted((a, b) => a - b);
  const doubtful = unsure.filter(({ isDoubtful }) => isDoubtful);
  const moved = unsure.filter(({ isMoved }) => isMoved);
  if (own.some((index) => columns[index]?.isDate || columns[index]?.isCode)) {
    // A day without dashes reads as an amount too, and so does the number of a cheque.
    found.push({ about: 'amount', reason: 'contradicted', lines: linesOf(rows) });
  } else if (moved.length > 0) {
    // Single rows, whichever column is the right one, so this is not the question below.
    found.push({ about: 'amount', reason: 'contradicted', lines: inOrder(moved) });
  }
  if (own.some((index) => isBalanceName(columns[index]?.header ?? ''))) {
    // It says what is there, whatever another column does.
    found.push({ about: 'amount', reason: 'several', lines: linesOf(rows) });
  }
  if (doubtful.length > 0 && found.every(({ lines }) => lines.length < rows.length)) {
    // If another column can hold the money of one row, it can hold that of all.
    const shown = inOrder(doubtful);
    found.push({ about: 'amount', reason: 'several', lines: inOrder(unsure), shown });
  }

  const cells = rows.map(({ line }) => ({
    line,
    texts: own.flatMap((index) => textOf(table[line - 1] ?? [], index) ?? []),
  }));
  const balances = rows.map(({ line }) => table[line - 1]?.[mapping.balance ?? -1] ?? '');
  const marks = detectDecimal([...cells.flatMap(({ texts }) => texts), ...balances]);
  if (!marks.sure || marks.decimal !== decimal) {
    const unclear = cells.filter(({ texts }) =>
      texts.some((text) => parseAmount(text, '.') !== parseAmount(text, ',')),
    );
    if (unclear.length > 0) {
      const reason = marks.sure ? 'contradicted' : 'unproven';
      found.push({ about: 'decimal', reason, lines: linesOf(unclear) });
    }
  }
  const other = decimal === '.' ? ',' : '.';
  const isOnly = cells.some(({ texts }) =>
    texts.some((text) => parseAmount(text, decimal) !== null && parseAmount(text, other) === null),
  );
  return { doubts: found, isProven: isOnly && marks.sure && marks.decimal === decimal };
}

/**
 * Whether another balance moves by something else than the mapping reads. The money can then be in
 * the other columns just as well, such as those of a second currency.
 */
function hasOtherReading({ table, mapping, columns }: File, rivals: Rivals): boolean {
  if (rivals.length === 0) return false;
  const own = amountColumns(mapping.amount);
  return columns.some(({ index, header, hasNumbers }) => {
    if (index === mapping.balance || own.includes(index)) return false;
    // One before each row moves by the row before it.
    if (!hasNumbers || !/\b(?:balance|solde)\b/.test(header) || earlierNames.test(header))
      return false;
    const { accounts } = readCsv(table, { ...mapping, balance: index });
    // One that cannot be checked could belong to the other columns too.
    return accounts.some(({ run }) => !run || run.compared === 0 || run.fits.length === 0);
  });
}

/** Asks once for each two columns. A file can have an account for every other row. */
function memoizePairs(ask: (one: number, other: number) => boolean) {
  const answers = new Map<string, boolean>();
  return (one: number, other: number) => {
    const key = `${one} ${other}`;
    const answer = answers.get(key) ?? ask(one, other);
    answers.set(key, answer);
    return answer;
  };
}

/** Any more columns that partly say the same are too many to look at each two of them. */
const maxPartly = 12;

/**
 * A balance only tells which column holds the money where the columns differ. This finds the other
 * readings that say the same as the mapping in every row that the balance followed: single columns,
 * and pairs of which a row fills one. Says whether one of them reads something else in a row.
 */
function findDisputes(
  file: File,
  isEither: (one: number, other: number) => boolean,
  followed: number[],
): (place: number) => boolean {
  const { table, mapping, reading, columns } = file;
  const { rows } = reading.source;
  // One half of a pair can have no amount that is not damaged. Then it looks like a text.
  const unknown = findUnknown(file);
  const isEmpty = (size: number | null) => size === 0;
  /** Zero when there is nothing, and null when it cannot be read. */
  const sizeAt = (place: number, index: number) => {
    const [row, trace] = [rows[place], reading.traces[place]];
    const cells = table[(row?.line ?? 0) - 1] ?? [];
    const text = cells[index] ?? '';
    if (text === cells[trace?.column ?? -1]) return Math.abs(row?.amount ?? 0);
    // A row that ends before it was cut off, and could have said the same.
    if (index >= cells.length) return null;
    if (textOf(cells, index) === null) return 0;
    const size = parseAmount(text, mapping.decimal);
    return size === null ? null : Math.abs(size);
  };
  const sizeOf = (place: number) => Math.abs(rows[place]?.amount ?? 0);
  const alike = columns.flatMap(({ index, header, hasAmounts }) => {
    const isMoney = hasAmounts || isAmountName(header);
    if (index === mapping.balance || isBalanceName(header)) return [];
    if (!isMoney && !unknown.includes(index)) return [];
    let [isSame, isWhole] = [false, true];
    for (const place of followed) {
      const [size, wanted] = [sizeAt(place, index), sizeOf(place)];
      if (size === wanted) isSame ||= wanted !== 0;
      else if (isEmpty(size)) isWhole = false;
      // What cannot be read could have been the same.
      else if (size === null) isSame = true;
      else return [];
    }
    return isSame ? [{ index, isWhole, isMoney }] : [];
  });
  // One column of a pair that the mapping uses is part of the same reading.
  const own = amountColumns(mapping.amount);
  const single = alike.flatMap(({ index, isWhole, isMoney }) =>
    isWhole && isMoney && !own.includes(index) ? [[index]] : [],
  );
  const partly = alike.filter(({ isWhole }) => !isWhole);
  if (partly.length > maxPartly) return () => true;
  const pairs = partly.flatMap((first, i) =>
    partly.slice(i + 1).flatMap((another) => {
      if (!first.isMoney && !another.isMoney) return [];
      const [one, other] = [first.index, another.index];
      const isWhole = followed.every(
        (place) =>
          sizeOf(place) === 0 || !isEmpty(sizeAt(place, one)) || !isEmpty(sizeAt(place, other)),
      );
      return isWhole && isEither(one, other) ? [[one, other]] : [];
    }),
  );
  return (place) =>
    [...single, ...pairs].some((reading) => {
      const sizes = reading.map((index) => sizeAt(place, index)).filter((size) => !isEmpty(size));
      return (sizes.length === 0 ? 0 : sizes[0]) !== sizeOf(place);
    });
}

const isOddText = (text: string) => !isFilled(text) || isErrorMark(text) || isDay(text);

const isAmountName = (name = '') =>
  [plainAmountNames, debitNames, creditNames, ...Object.values(currencyNames)].some((names) =>
    names.test(name),
  );

export const isOneWay = (fits: NonNullable<AccountReading['run']>['fits']) =>
  new Set(fits.map(({ sign }) => sign)).size === 1;

/**
 * Whether the balance goes with the amounts, in every account. Only a column that is called a
 * balance proves anything: a total of what was spent moves with the amounts too, the other way.
 */
function canTrust(mapping: CsvMapping, columns: Column[], { accounts }: CsvReading) {
  if (mapping.balance === null || amountColumns(mapping.amount).includes(mapping.balance)) {
    return false;
  }
  if (!balanceNames.test(columns[mapping.balance]?.header ?? '')) return false;
  const compared = accounts.flatMap(({ run }) => (run && run.compared > 0 ? run : []));
  return compared.every(({ fits }) => fits.length > 0);
}

/** A row with money in it, and how the file says which way that went. */
interface Moved {
  place: number;
  line: number;
  way: Way;
  /** What its column or its word means in the mapping. */
  placed: Way | null;
  /** What that column or word is called, or one that the mapping does not use. */
  said: Way | null;
  isMinus: boolean;
  /** The column of the amount. */
  column: number | null;
  /** The words that can say a direction. */
  words: string;
  /** How the amount itself is written: with a minus, in brackets, with "CR" or "DR". */
  marks: string;
}

/**
 * Whether each amount goes the right way. Only a balance proves it, and only in an account that
 * holds money: a card or a loan can show what is owed or what is left. All the rest, such as names,
 * words and the share of minus signs, only says why it is a question. Each account is a question of
 * its own, and proof for one says nothing about another.
 */
function examineSigns(
  file: File,
  kinds: Kinds,
  isDated: boolean,
): { doubts: Doubt[]; signs: Sign[] } {
  const { table, mapping, reading, columns, body } = file;
  const { amount } = mapping;
  if (!amount) return { doubts: [], signs: [] };
  const { rows } = reading.source;
  const types = amount.kind === 'signed' ? findDirections(columns, body, amount.column) : [];
  // A payee can have the name of a direction too.
  const texts = new Set([...mapping.payee, ...mapping.memo]);
  const typeColumns =
    amount.kind === 'typed'
      ? [amount.type]
      : types.flatMap(({ index }) => (texts.has(index) ? [] : index));
  const readSaying = findSaying(mapping, columns, types);
  const moved = new Map<number, Moved>();
  for (const [place, row] of rows.entries()) {
    const trace = reading.traces[place];
    if (!row.amount || !trace) continue;
    const cells = table[row.line - 1] ?? [];
    const written = cells[trace.column ?? -1] ?? '';
    moved.set(place, {
      ...{ place, line: row.line, way: row.amount < 0 ? 'out' : 'in', placed: trace.way },
      ...{ said: readSaying(cells), isMinus: trace.written < 0, column: trace.column },
      words: JSON.stringify(typeColumns.map((index) => foldText(cells[index] ?? '').trim())),
      marks: markOf(written) ?? (written.includes('(') ? '(' : trace.written < 0 ? '-' : ''),
    });
  }
  const found: Doubt[] = [];
  const unknown = rows.filter(({ line }) => isNewWord(table[line - 1] ?? [], mapping));
  if (unknown.length > 0) {
    found.push({ about: 'words', reason: 'unproven', lines: linesOf(unknown) });
  }

  const isOdd = (row: Moved) => row.way !== (row.placed ?? row.said ?? row.way);
  // Which sign is the usual one, and which one undoes something, goes for the whole file.
  const groups = Map.groupBy(moved.values(), (row) => row.placed ?? row.said);
  const reversed = new Set(
    [...groups.values()].flatMap((group) => {
      const odd = group.filter(isOdd);
      return odd.length * 2 < group.length ? odd : [];
    }),
  );
  const signs: Sign[] = [];
  const isTrusted = isDated && canTrust(mapping, columns, reading);
  for (const account of reading.accounts) {
    const { accountKey, currency, places, run, isAgainst = false } = account;
    const kind = typeof kinds === 'function' ? kinds({ accountKey, currency }) : kinds;
    const own = places.flatMap((place) => moved.get(place) ?? []);
    // In an account that holds money, a balance goes up with money in.
    const isDown = !!run && isOneWay(run.fits) && run.fits[0]?.sign === -1;
    const isOpposed = kind === 'cash' && (isDown || isAgainst);
    const isProof = isTrusted && kind === 'cash' && !isOpposed;
    const proven = isProof ? findProven(file, own, new Set(run?.checked)) : new Set<Moved>();
    const open = own.filter((row) => !proven.has(row));
    const rest = open.filter((row) => !reversed.has(row));
    const about = { about: 'sign', account: { accountKey, currency } } as const;
    const failed = new Set(run?.failed);
    const hasFailed = own.some(({ place }) => failed.has(place));
    const after = new Set(run?.after);
    const isPendingIn = ({ place, way }: Moved) =>
      way === 'in' && (!!rows[place]?.pending || after.has(place));
    signs.push({
      account: { accountKey, currency },
      isProven: proven.size > 0 && open.length === 0,
      isOpposed: isOpposed || hasFailed,
      hasPendingIn: open.some(isPendingIn),
    });
    const against = hasFailed
      ? rest.filter(({ place }) => failed.has(place))
      : isOpposed
        ? rest
        : findAgainst(rest, isOdd);
    if (against.length > 0) {
      const shown = linesOf(against);
      found.push({ ...about, reason: 'contradicted', lines: linesOf(rest), shown });
    } else if (rest.length > 0) {
      // One of each way, if there are both. No earlier answer covers one that is pending.
      const other = rest.find(isPendingIn) ?? rest.find(({ way }) => way !== rest[0]?.way);
      const shown = linesOf([...new Set([...rest.slice(0, 1), ...(other ? [other] : [])])]);
      found.push({ ...about, reason: 'unproven', lines: linesOf(rest), shown });
    }
    const reversals = open.filter((row) => reversed.has(row));
    if (reversals.length > 0) {
      found.push({ ...about, reason: 'reversal', lines: linesOf(reversals) });
    }
  }
  return { doubts: found, signs };
}

/**
 * The rows of one account of which a balance proves the direction. It checks most of them itself. It
 * cannot check the oldest row, pending rows and those without a balance. They count as proven by a
 * witness: a row that it did check, with the amount in the same column, written in the same way.
 *
 * That only holds where the column, the word or the mark says the direction, and does so for both
 * ways. A number alone does not: a file that has no sign for money in and money out alike looks the
 * same as one that has them, until the balance says otherwise.
 */
function findProven(
  { table, mapping, columns, reading }: File,
  moved: Moved[],
  places: Set<number>,
): Set<Moved> {
  const checked = moved.filter(({ place }) => places.has(place));
  const notationOf = ({ column, words, marks }: Moved) => JSON.stringify([column, words, marks]);
  const witnesses = new Set(checked.map(notationOf));
  const isPair =
    mapping.amount?.kind === 'debitCredit' &&
    amountColumns(mapping.amount).every((index) => nameWay(columns[index]?.header ?? '') !== null);
  const isLaidOut = layoutOf(checked.map(({ line }) => table[line - 1] ?? []));
  const isTelling = (row: Moved) =>
    /[a-z]/.test(row.marks) ||
    (isPair && row.said !== null) ||
    checked.some(
      (other) =>
        other.way !== row.way &&
        (other.column !== row.column ||
          (other.words !== row.words && (row.placed ?? row.said) !== null)),
    );
  // A mapping reads a notation one way in the whole file, so a row that was checked settles it.
  const isWitnessed = (row: Moved) =>
    // In a row whose cells are out of their places, the column says nothing.
    reading.traces[row.place]?.shape === null &&
    isLaidOut(table[row.line - 1] ?? []) &&
    witnesses.has(notationOf(row)) &&
    (row.said ?? row.way) === row.way &&
    isTelling(row);
  return new Set(moved.filter((row) => places.has(row.place) || isWitnessed(row)));
}

/** The rows of an account that names, words or signs say otherwise about. */
function findAgainst(open: Moved[], isOdd: (row: Moved) => boolean): Moved[] {
  const misplaced = open.filter(
    (row) => isOdd(row) || (row.said && row.placed && row.said !== row.placed),
  );
  if (misplaced.length > 0) return misplaced;
  // A minus for money in only makes sense where money out has none.
  const [out, into] = (['out', 'in'] as const).map((way) =>
    open.filter((row) => row.placed === way),
  ) as [Moved[], Moved[]];
  const isMinus = (some: Moved[]) => some.filter((row) => row.isMinus).length * 2 > some.length;
  return isMinus(into) && (out.length === 0 || isMinus(out)) ? into : [];
}

/** What names and words say about a row, whether the mapping goes by them or not. */
function findSaying(
  { amount }: CsvMapping,
  columns: Column[],
  types: ReturnType<typeof findDirections>,
): (cells: string[]) => Way | null {
  const wayAt = (index: number) => nameWay(columns[index]?.header ?? '');
  switch (amount?.kind) {
    case 'typed':
      return (cells) => wordWay(cells[amount.type] ?? '');
    case 'debitCredit': {
      const [debit, credit] = [wayAt(amount.debit), wayAt(amount.credit)];
      return (cells) => (isAmount(cells[amount.debit] ?? '') ? debit : credit);
    }
    case 'signed': {
      const type = types.find(({ isTold }) => isTold);
      if (type) return (cells) => wordWay(cells[type.index] ?? '');
      const said = wayAt(amount.column);
      return () => said;
    }
    default:
      return () => null;
  }
}
