import type { AccountKind } from '../../../shared/accounts.ts';
import type { CsvMapping, ImportColumn, ImportQuestion } from '../../../shared/imports.ts';
import { foldText } from '../../../shared/names.ts';
import {
  amountColumns,
  amountNames,
  balanceNames,
  type Column,
  countWords,
  creditNames,
  currencyNames,
  debitNames,
  findDirections,
  isAmount,
  layOut,
  nameWay,
  plainAmountNames,
  postedNames,
  type Way,
  wordWay,
} from './columns.ts';
import { type CsvReading, readCsv, textOf } from './csv.ts';
import type { ParsedRow } from './parsed.ts';
import {
  detectDateOrder,
  detectDecimal,
  isAmbiguousDate,
  parseAmount,
  parseDate,
} from './values.ts';

export interface Examined {
  questions: ImportQuestion[];
  columns: ImportColumn[];
  /** A balance proves that money went the other way. */
  isOpposed: boolean;
}

/** What a file does not prove about a mapping, whether it was detected, saved or chosen. */
export function examine(
  table: string[][],
  mapping: CsvMapping,
  today: string,
  kind?: AccountKind,
  reading: CsvReading = readCsv(table, mapping),
): Examined {
  const { header, body, columns } = layOut(table, mapping, today);
  return {
    questions: [
      ...examineDates(table, mapping, reading, columns, today),
      ...examineAmounts(table, mapping, reading, columns),
      ...examineSigns(table, mapping, reading, columns, body, kind),
    ],
    columns: columns.map(({ index, filled, isDate, hasNumbers }) => ({
      index,
      name: header[index]?.trim() || null,
      samples: [...new Set(filled)].slice(0, 5).map((sample) => sample.slice(0, 200)),
      words: isDate || hasNumbers ? [] : [...countWords(body, index).keys()],
    })),
    isOpposed: isOpposed(reading, kind),
  };
}

function examineDates(
  table: string[][],
  mapping: CsvMapping,
  { source: { rows } }: CsvReading,
  columns: Column[],
  today: string,
): ImportQuestion[] {
  const chosen = mapping.date;
  if (chosen === null) return [question('date', 'missing', linesOf(rows))];
  const cell = (line: number, column: number) => table[line - 1]?.[column]?.trim() ?? '';
  const found: ImportQuestion[] = [];
  if (!postedNames.test(columns[chosen]?.header ?? '')) {
    const others = columns.filter(({ index, hasDates }) => hasDates && index !== chosen);
    const differing = rows.filter(({ line }) =>
      others.some(({ index }) => cell(line, index) !== cell(line, chosen)),
    );
    if (differing.length > 0) found.push(question('date', 'several', linesOf(differing)));
  }

  const days = rows.map(({ line }) => ({ line, day: cell(line, chosen) }));
  const dates = detectDateOrder(
    days.map(({ day }) => day),
    today,
  );
  if (dates && !dates.sure) {
    const unclear = days.filter(({ day }) => isAmbiguousDate(day));
    found.push(question('dateOrder', 'unproven', linesOf(unclear.length > 0 ? unclear : days)));
  } else if (dates && dates.order !== mapping.dateOrder) {
    const wrong = days.filter(
      ({ day }) => parseDate(day, dates.order) !== parseDate(day, mapping.dateOrder),
    );
    if (wrong.length > 0) found.push(question('dateOrder', 'contradicted', linesOf(wrong)));
  }
  return found;
}

const linesOf = (rows: { line: number }[]) => rows.map(({ line }) => line);

/** Whether the columns hold the money, and what their commas and points mean. */
function examineAmounts(
  table: string[][],
  mapping: CsvMapping,
  { source: { rows }, traces, runs }: CsvReading,
  columns: Column[],
): ImportQuestion[] {
  const { amount, decimal } = mapping;
  if (!amount) return [question('amount', 'missing', linesOf(rows))];
  const found: ImportQuestion[] = [];
  const own = amountColumns(amount);
  const isNamed = own.every((index) => isName(columns[index]?.header ?? '', plainAmountNames));
  const isTrusted = canTrust(mapping, columns, runs);
  const { accountKey, externalId, checkNumber, balance } = mapping;
  const used = new Set([...own, ...accountKey, externalId, checkNumber, isTrusted && balance]);
  const others = columns.filter(
    ({ index, header, hasAmounts, hasCents }) =>
      !used.has(index) &&
      hasAmounts &&
      !balanceNames.test(header) &&
      (hasCents || !isNamed || isName(header, amountNames)),
  );
  // Only the column that holds the money moves the balance by what it says. That does not count for
  // the few rows it cannot check, if they have nothing in that column.
  const checked = new Set(isTrusted ? runs.flatMap((run) => run.checked) : []);
  const isPair = amount.kind === 'debitCredit' && !isNamed;
  const waysSeen = new Set([...checked].map((place) => traces[place]?.way));
  const unsure = rows.filter(
    (row, place) =>
      !checked.has(place) &&
      (checked.size === 0 || !row.amount || (isPair && !waysSeen.has(traces[place]?.way))),
  );
  const both = unsure.filter(({ line }) =>
    others.some(({ index }) => isAmount(table[line - 1]?.[index] ?? '')),
  );
  // A day without dashes reads as an amount too.
  if (own.some((index) => columns[index]?.isDate)) {
    found.push(question('amount', 'contradicted', linesOf(rows)));
  } else if (both.length > 0) found.push(question('amount', 'several', linesOf(both)));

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
      found.push(question('decimal', reason, linesOf(unclear)));
    }
  }
  return found;
}

const isName = (name: string, amounts: RegExp) =>
  [amounts, debitNames, creditNames, ...Object.values(currencyNames)].some((names) =>
    names.test(name),
  );

export const isOneWay = (fits: CsvReading['runs'][number]['fits']) =>
  new Set(fits.map(({ sign }) => sign)).size === 1;

/**
 * Whether the balance goes with the amounts in every account. Two numbers can add up by chance, so a
 * column that is not called a balance has to do it more often.
 */
function canTrust(mapping: CsvMapping, columns: Column[], runs: CsvReading['runs']) {
  const compared = runs.filter((run) => run.compared > 0);
  const isNamed = balanceNames.test(columns[mapping.balance ?? -1]?.header ?? '');
  const times = compared.reduce((sum, run) => sum + run.compared, 0);
  if (amountColumns(mapping.amount).some((index) => index === mapping.balance)) return false;
  return times >= (isNamed ? 1 : 3) && compared.every(({ fits }) => fits.length > 0);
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
  notation: string | null;
}

/**
 * Whether each amount goes the right way. Only a balance proves it, and only in an account that
 * holds money: a card or a loan can show what is owed or what is left. All the rest, such as names,
 * words and the share of minus signs, only says why it is a question.
 */
function examineSigns(
  table: string[][],
  mapping: CsvMapping,
  reading: CsvReading,
  columns: Column[],
  body: string[][],
  kind?: AccountKind,
): ImportQuestion[] {
  const { amount } = mapping;
  if (!amount) return [];
  const { rows } = reading.source;
  const types = amount.kind === 'signed' ? findDirections(columns, body, amount.column) : [];
  const readSaying = findSaying(mapping, columns, types);
  const moved = rows.flatMap((row, place): Moved[] => {
    const trace = reading.traces[place];
    if (!row.amount || !trace) return [];
    const { said, isPerRow } = readSaying(table[row.line - 1] ?? []);
    const isMinus = trace.written < 0;
    return [
      {
        ...{ place, line: row.line, way: row.amount < 0 ? 'out' : 'in', placed: trace.way },
        ...{ said, isMinus },
        notation: trace.notation ?? (isPerRow && said ? `${said}|${isMinus}` : null),
      },
    ];
  });
  const found: ImportQuestion[] = [];
  if (amount.kind === 'typed') {
    const placed = new Set([...amount.out, ...amount.in].map(foldText));
    const unknown = rows.filter(({ line }) => {
      const word = foldText(textOf(table[line - 1] ?? [], amount.type) ?? '');
      return word !== '' && !placed.has(word);
    });
    if (unknown.length > 0) found.push(question('words', 'unproven', linesOf(unknown)));
  }

  const proven =
    kind === 'cash' ? findProven(table, mapping, columns, reading, moved, types) : null;
  const open = moved.filter((row) => !proven?.has(row));
  if (open.length === 0) return found;
  const isOdd = (row: Moved) => row.way !== (row.placed ?? row.said ?? row.way);
  const groups = Map.groupBy(moved, (row) => row.placed ?? row.said);
  const reversed = new Set(
    [...groups.values()].flatMap((group) => {
      const odd = group.filter(isOdd);
      return odd.length * 2 < group.length ? odd : [];
    }),
  );
  const rest = open.filter((row) => !reversed.has(row));
  const against = findAgainst(reading, rest, isOdd, kind);
  if (against.length > 0) {
    const inDoubt = new Set(linesOf(rest));
    const shown = linesOf(against).filter((line) => inDoubt.has(line));
    const { lines } = question('sign', 'contradicted', shown.length > 0 ? shown : [...inDoubt]);
    found.push({ about: 'sign', reason: 'contradicted', lines, rows: rest.length });
  } else if (rest.length > 0) {
    const lines = exampleLines(rest.flatMap(({ place }) => rows[place] ?? []));
    found.push({ about: 'sign', reason: 'unproven', lines, rows: rest.length });
  }
  const reversals = open.filter((row) => reversed.has(row));
  if (reversals.length > 0) found.push(question('sign', 'reversal', linesOf(reversals)));
  return found;
}

/** So many accounts have a row of their own in an example. */
const maxExamples = 10;

/**
 * Rows to tell by whether a file is read the right way: a row of each way, if there are both. Every
 * account can differ, so with several it is a row of each, and money out if there is any.
 */
export function exampleLines(rows: ParsedRow[]): number[] {
  const moved = rows.filter(({ amount }) => amount);
  const accounts = Map.groupBy(moved, (row) => `${row.accountKey}|${row.currency}`);
  if (accounts.size > 1) {
    const each = [...accounts.values()].flatMap(
      (own) => own.find(({ amount }) => (amount ?? 0) < 0) ?? own[0] ?? [],
    );
    return linesOf(each).slice(0, maxExamples);
  }
  const [first] = moved;
  const other = moved.find(
    ({ amount }) => Math.sign(amount ?? 0) !== Math.sign(first?.amount ?? 0),
  );
  return linesOf([first, other].flatMap((row) => row ?? []));
}

/**
 * The rows of which a balance proves the direction. It cannot check the oldest row, pending rows and
 * those without a balance. They count as proven when a row that it did check says its direction in
 * the same way. When only the sign says it, money out has to be seen with a minus. Otherwise the
 * file may leave the minus out for money in and money out alike.
 */
function findProven(
  table: string[][],
  mapping: CsvMapping,
  columns: Column[],
  { runs, source: { rows } }: CsvReading,
  moved: Moved[],
  types: ReturnType<typeof findDirections>,
): Set<Moved> | null {
  const compared = runs.filter((run) => run.compared > 0);
  if (!canTrust(mapping, columns, runs)) return null;
  if (!compared.every(({ fits }) => fits.every(({ sign }) => sign === 1))) return null;
  const places = new Set(runs.flatMap(({ checked }) => checked));
  const checked = moved.filter(({ place }) => places.has(place));
  const notations = new Set(checked.map(({ notation }) => notation));
  // Next to a sign, a word that no checked row has may stand for the other direction.
  const texts = new Set([...mapping.payee, ...mapping.memo]);
  const newWords = types.flatMap(({ index }) => {
    if (texts.has(index)) return [];
    const wordOf = ({ line }: Moved) => foldText(table[line - 1]?.[index] ?? '').trim();
    const seen = new Set(checked.map(wordOf));
    return (row: Moved) => !seen.has(wordOf(row));
  });
  // A minus on an amount that is there without one too may undo it.
  const sizes = new Set(rows.map(({ amount }) => amount));
  const hasMinus = checked.some(
    ({ way, isMinus, place }) =>
      way === 'out' && isMinus && !sizes.has(-(rows[place]?.amount ?? 0)),
  );
  // One of two columns without a name says as little as a single column does.
  const isOneSided = new Set(moved.map(({ placed }) => placed)).size === 1;
  const isAlike = (row: Moved) =>
    (row.notation === null || (isOneSided && row.said === null)
      ? hasMinus
      : notations.has(row.notation)) &&
    (row.said ?? row.way) === row.way &&
    !newWords.some((isNew) => isNew(row));
  return new Set(moved.filter((row) => places.has(row.place) || isAlike(row)));
}

/** In an account that holds money, a balance goes up with money in. */
const isOpposed = ({ runs }: CsvReading, kind?: AccountKind) =>
  kind === 'cash' && runs.some(({ fits }) => isOneWay(fits) && fits[0]?.sign === -1);

/** The rows that show that the file also says otherwise. */
function findAgainst(
  reading: CsvReading,
  open: Moved[],
  isOdd: (row: Moved) => boolean,
  kind?: AccountKind,
): { line: number }[] {
  const failed = reading.runs.flatMap((run) => run.failed);
  if (failed.length > 0) return failed.flatMap((place) => reading.source.rows[place] ?? []);
  if (isOpposed(reading, kind)) return open;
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

/**
 * What names and words say about a row, whether the mapping goes by them or not, and whether they
 * differ from row to row.
 */
function findSaying(
  { amount }: CsvMapping,
  columns: Column[],
  types: ReturnType<typeof findDirections>,
): (cells: string[]) => { said: Way | null; isPerRow: boolean } {
  const wayAt = (index: number) => nameWay(columns[index]?.header ?? '');
  switch (amount?.kind) {
    case 'typed':
      return (cells) => ({ said: wordWay(cells[amount.type] ?? ''), isPerRow: true });
    case 'debitCredit': {
      const [debit, credit] = [wayAt(amount.debit), wayAt(amount.credit)];
      return (cells) => ({
        said: isAmount(cells[amount.debit] ?? '') ? debit : credit,
        isPerRow: true,
      });
    }
    case 'signed': {
      const type = types.find(({ isTold }) => isTold);
      if (type) {
        return (cells) => ({ said: wordWay(cells[type.index] ?? ''), isPerRow: type.isPerRow });
      }
      const said = wayAt(amount.column);
      return () => ({ said, isPerRow: false });
    }
    default:
      return () => ({ said: null, isPerRow: false });
  }
}

/** The first two rows that pass, and how many do. */
function question(
  about: ImportQuestion['about'],
  reason: ImportQuestion['reason'],
  lines: number[],
): ImportQuestion {
  return { about, reason, lines: lines.slice(0, 2), rows: lines.length };
}
