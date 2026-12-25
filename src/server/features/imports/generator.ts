import type { AccountKind } from '../../../shared/accounts.ts';
import type { CsvMapping, ImportQuestion } from '../../../shared/imports.ts';
import { parseCsv, readTable } from './csv.ts';
import { detectCsv } from './detect.ts';
import { examine } from './examine.ts';

/*
 * For tests only. Writes bank files of which the truth is known, in all the ways banks do, and
 * judges how they are read. It shares no code with the detection, so it cannot repeat its mistakes.
 */

export const today = '2026-12-01';

/** The same numbers in every run. */
export function createRandom(seed: string) {
  let state = [...seed].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) >>> 0, 7);
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
  const int = (from: number, to: number) => from + Math.floor(next() * (to - from + 1));
  return {
    int,
    chance: (share: number) => next() < share,
    pick: <T>(list: readonly T[]) => list[int(0, list.length - 1)] as T,
  };
}
type Random = ReturnType<typeof createRandom>;

const layouts = [
  /** Money out with a minus, in brackets, or with a mark. */
  ...(['minus', 'minus', 'brackets', 'marks'] as const),
  /** Money in with a minus, or only money in with a mark. */
  ...(['turned', 'credits marked'] as const),
  /** No amount says which way it goes. */
  'sizes',
  ...(['debit first', 'credit first', 'typed', 'typed', 'per currency', 'only debits'] as const),
] as const;
type Layout = (typeof layouts)[number];

interface TrueRow {
  line: number;
  account: string;
  /** Null when the file says something that is not a day or an amount. */
  date: string | null;
  amount: number | null;
  isPending: boolean;
  isReversal: boolean;
}

export interface WrittenFile {
  text: string;
  kind: AccountKind | undefined;
  layout: Layout;
  rows: TrueRow[];
  /** Lines that are neither rows nor names of columns: titles, totals. */
  remarks: number;
  /** What each account holds after its newest row, when the file shows it. */
  closing: Map<string, number>;
  /** The balance checks every row, or another row that is written in the same way. */
  isProvable: boolean;
}

const pad = (value: number) => String(value).padStart(2, '0');
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dateStyles = [
  ([y, m, d]: Day) => `${y}-${pad(m)}-${pad(d)}`,
  ([y, m, d]: Day) => `${y}-${pad(m)}-${pad(d)}`,
  ([y, m, d]: Day) => `${pad(d)}/${pad(m)}/${y}`,
  ([y, m, d]: Day) => `${m}/${d}/${y}`,
  ([y, m, d]: Day) => `${d} ${months[m - 1]} ${y}`,
  ([y, m, d]: Day) => `${y}${pad(m)}${pad(d)}`,
];
type Day = [number, number, number];

const usualNames = {
  date: ['Date', 'Transaction Date', 'Date de l\u2019op\u00e9ration'],
  text: ['Description', 'Details', 'Libell\u00e9'],
  amount: ['Amount', 'Montant'],
  debit: ['Debit', 'Withdrawals', 'Money out', 'D\u00e9bit'],
  credit: ['Credit', 'Deposits', 'Money in', 'Cr\u00e9dit'],
  type: ['Type', 'Transaction Type', 'Debit/Credit', 'Way'],
  balance: ['Balance', 'Solde'],
};
const strangeNames: Record<keyof typeof usualNames, string[]> = {
  ...{ date: ['When'], text: ['What'], amount: ['Size'], debit: ['Left'], credit: ['Came'] },
  ...{ type: ['Way', 'Kind'], balance: ['Then', 'After'] },
};

export function writeFile(random: Random): WrittenFile {
  const { chance, int, pick } = random;
  const kind = pick(['cash', 'cash', 'cash', 'credit', 'loan', undefined] as const);
  const layout = pick(layouts);
  const names = pick([usualNames, usualNames, usualNames, strangeNames, null]);
  const balance = chance(0.55) ? (kind === 'cash' || chance(0.5) ? 'held' : 'owed') : null;
  const accounts = chance(0.1) && names === usualNames ? ['00000-111', '00000-222'] : [''];
  const decimal = chance(0.2) ? ',' : '.';
  const delimiter =
    decimal === ',' ? pick([';', ';', '\t', ',']) : pick([',', ',', ',', ';', '\t', '|']);
  const filler = pick(['', '', '-', '0', '\u2014']);
  const hasCents = chance(0.93);
  const writeDate = pick(dateStyles);
  const count = chance(0.03) ? int(310, 700) : int(1, 12);
  const hasNoise = chance(0.25);
  const hasReversals = chance(0.2);
  const sizes = chance(0.2) ? [2000] : [500, 1200, 2000, 9900, 40_000, 125_000];
  const shareIn = pick([0, 0.1, 0.3, 0.3, 0.5, 0.9]);

  const money = (cents: number) => {
    const [whole = '', part = ''] = (Math.abs(cents) / 100).toFixed(2).split('.');
    const mark = decimal === ',' ? pick([' ', '.', '']) : pick([',', '']);
    const grouped = whole.replaceAll(/\B(?=(\d{3})+$)/g, mark);
    const isWhole = !hasCents && part === '00';
    return `${cents < 0 ? '-' : ''}${grouped}${isWhole ? '' : decimal + part}`;
  };
  const empty = () => (filler === '0' ? money(0) : filler);

  // What happened, from the oldest to the newest.
  const held = new Map(
    accounts.map((account) => [account, chance(0.3) ? 0 : int(-50_000, 300_000)]),
  );
  const isNew = chance(0.25);
  let day = Date.UTC(2024, int(0, 11), int(1, 28));
  const events = Array.from({ length: count }, (_, i) => {
    day += int(0, 2) * 86_400_000;
    const size = pick([...sizes, hasCents ? int(1, 90_000) : 100 * int(1, 900)]);
    const isIn =
      layout !== 'only debits' && (isNew && i < accounts.length ? true : chance(shareIn));
    const account = accounts[i % accounts.length] ?? '';
    return { account, day: new Date(day), amount: isIn ? size : -size, isReversal: false };
  });
  for (const [i, event] of events.entries()) {
    const undone = events[int(0, Math.max(0, i - 1))];
    if (hasReversals && i > 0 && undone && !undone.isReversal && chance(0.15)) {
      Object.assign(event, { amount: -undone.amount, isReversal: true });
    }
  }

  const typeWords = pick([
    ...([
      ['Debit', 'Credit'],
      ['DEBIT', 'CREDIT'],
      ['DR', 'CR'],
    ] as const),
    ...([
      ['Purchase', 'Deposit'],
      ['Sale', 'Return'],
      ['Achat', 'D\u00e9p\u00f4t'],
    ] as const),
  ]);
  const strangeWords = pick([null, null, ['Zelle', 'Wire'], ['Levy', 'Bonus']]);
  const words = events.map(() => (strangeWords && chance(0.2) ? strangeWords : typeWords));
  // With a minus on every amount and no word that is known, the file says that all is money out.
  const isTelling = words.includes(typeWords);
  const typeSigns = pick(['none', 'none', isTelling ? 'all' : 'out', 'out', 'in'] as const);

  /** The cells that say how much and which way, and what tells the way in them. */
  const writeAmount = (
    { amount, isReversal }: { amount: number; isReversal: boolean },
    index: number,
  ): { cells: string[]; notation: string } => {
    const [size, isOut] = [Math.abs(amount), amount < 0];
    // A reversal stays in the column or the type of what it undoes.
    const isPlacedOut = isOut !== isReversal;
    const placed = money(isReversal ? -size : size);
    switch (layout) {
      case 'minus':
        return { cells: [money(amount)], notation: '' };
      case 'brackets':
        return { cells: [isOut ? `(${money(size)})` : money(size)], notation: '' };
      case 'marks':
        return { cells: [`${money(size)} ${isOut ? 'DR' : 'CR'}`], notation: '' };
      case 'turned':
        return { cells: [money(-amount)], notation: 'turned' };
      case 'credits marked':
        return { cells: [isOut ? money(size) : `${money(size)} CR`], notation: 'turned' };
      case 'sizes':
        return { cells: [placed], notation: 'turned' };
      case 'debit first':
      case 'credit first': {
        const cells = [isPlacedOut ? placed : empty(), isPlacedOut ? empty() : placed];
        if (layout === 'credit first') cells.reverse();
        return { cells, notation: `${isPlacedOut}${isReversal}` };
      }
      case 'only debits':
        return { cells: [placed], notation: 'turned' };
      case 'per currency':
        return { cells: [money(amount), empty()], notation: '' };
      case 'typed': {
        const word = (words[index] ?? typeWords)[isPlacedOut ? 0 : 1];
        const isMinus = typeSigns === 'all' || typeSigns === (isPlacedOut ? 'out' : 'in');
        const cell = money(isMinus !== isReversal ? -size : size);
        return { cells: [word, cell], notation: `${word}${cell.startsWith('-')}` };
      }
    }
  };

  const heads: Record<string, (keyof typeof usualNames)[]> = {
    ...{ 'debit first': ['debit', 'credit'], 'credit first': ['credit', 'debit'] },
    ...{ typed: ['type', 'amount'], 'only debits': ['debit'] },
  };
  const headOf = (name: keyof typeof usualNames) => (names ? pick(names[name]) : '');
  const amountHeads =
    layout === 'per currency'
      ? ['CAD$', 'USD$']
      : (heads[layout] ?? ['amount' as const]).map(headOf);

  /** Columns that are not needed, and can be taken for something else. */
  const extras = [
    { name: 'Fee', write: () => (chance(0.3) ? money(pick([100, 150, 299])) : empty()) },
    { name: 'Fee', write: () => money(100) },
    { name: 'Original amount', write: () => money(int(100, 90_000)) },
    { name: 'Reference', write: () => String(int(10_000_000, 99_999_999)) },
    { name: 'Account Type', write: () => 'Credit' },
    { name: 'Payment Method', write: () => 'Debit' },
    { name: 'Card', write: () => '4242' },
    { name: 'Category', write: () => pick(['Income', 'Groceries', 'Return', 'Rent']) },
  ].flatMap((extra) => (chance(0.1) ? [{ ...extra, isFirst: chance(0.5) }] : []));
  const hasSecondDate = chance(0.1);
  const secondDate = pick(['Value Date', 'Transaction Date']);
  const hasStatus = chance(0.15);
  const showsAllBalances = chance(0.9);

  const isNewestFirst = chance(0.5);
  // A column of which most cells cannot be read is not that column to anybody.
  let unreadable = Math.floor(count / 3);
  const written = events.map((event, i) => {
    const isPending = hasStatus && i >= count - 2 && chance(0.5);
    const hasProblem = hasNoise && unreadable > 0 && chance(0.15);
    if (hasProblem) unreadable--;
    const problem = hasProblem ? pick(['amount', 'day', 'no day'] as const) : null;
    // The bank has not posted a row without a day either.
    const isWaiting = isPending || problem === 'no day';
    if (!isWaiting) held.set(event.account, (held.get(event.account) ?? 0) + event.amount);
    const now = held.get(event.account) ?? 0;
    const ymd: Day = [
      event.day.getUTCFullYear(),
      event.day.getUTCMonth() + 1,
      event.day.getUTCDate(),
    ];
    const { cells, notation } = writeAmount(event, i);
    const later: Day = [ymd[0], ymd[1], Math.max(1, ymd[2] - 1)];
    const dayCell =
      problem === 'day'
        ? writeDate([ymd[0], 2, 30])
        : problem === 'no day'
          ? 'Pending'
          : writeDate(ymd);
    const showsBalance = !isWaiting && (showsAllBalances || chance(0.5));
    const row = [
      ...extras.flatMap(({ isFirst, write }) => (isFirst ? [write()] : [])),
      ...(accounts.length > 1 ? [event.account] : []),
      ...[dayCell, pick(['TINY KETTLE', 'HOLLOW OAK', 'MOSSY PINE, LOWER', 'PUFFIN 12'])],
      ...(hasSecondDate ? [writeDate(later)] : []),
      ...(hasStatus ? [isPending ? 'Pending' : 'Posted'] : []),
      ...(problem === 'amount' ? cells.map((cell) => (/\d/.test(cell) ? 'tbd' : cell)) : cells),
      ...extras.flatMap(({ isFirst, write }) => (isFirst ? [] : [write()])),
      ...(balance ? [showsBalance ? money(balance === 'held' ? now : -now) : ''] : []),
    ];
    return { event, row, notation, isPending: isWaiting, problem, now, showsBalance };
  });

  const header = [
    ...extras.flatMap(({ isFirst, name }) => (isFirst ? [name] : [])),
    ...(accounts.length > 1 ? ['Account Number'] : []),
    ...[hasSecondDate && names === usualNames ? 'Posted Date' : headOf('date'), headOf('text')],
    ...(hasSecondDate ? [secondDate] : []),
    ...(hasStatus ? ['Status'] : []),
    ...amountHeads,
    ...extras.flatMap(({ isFirst, name }) => (isFirst ? [] : [name])),
    ...(balance ? [headOf('balance')] : []),
  ];
  const quote = (cell: string) => (cell.includes(delimiter) || chance(0.02) ? `"${cell}"` : cell);
  const join = (cells: string[]) => cells.map(quote).join(delimiter);
  const titles = chance(0.15)
    ? ['Statement of transactions', 'Prepared for the owner', ''].slice(0, int(1, 3))
    : [];
  const inFile = isNewestFirst ? written.toReversed() : written;
  const lines = [...titles, ...(names ? [join(header)] : [])];
  const rows = inFile.map(({ event, row, isPending, problem }): TrueRow => {
    if (hasNoise && chance(0.05)) lines.push('');
    lines.push(join(row));
    return {
      ...{ line: lines.length, account: event.account, isPending, isReversal: event.isReversal },
      date: problem === 'day' || problem === 'no day' ? null : event.day.toISOString().slice(0, 10),
      amount: problem === 'amount' ? null : event.amount,
    };
  });
  const hasTotal = hasNoise && chance(0.3) && names !== null;
  if (hasTotal) {
    lines.push(
      join(
        header.map((_, i) =>
          i === 0 ? 'Total' : i === header.length - 1 ? money(int(1, 9e5)) : '',
        ),
      ),
    );
  }

  const posted = written.filter(({ isPending }) => !isPending);
  const closing = new Map<string, number>();
  for (const { event, now } of posted) closing.set(event.account, now);
  const oldest = accounts.map((account) => posted.find(({ event }) => event.account === account));
  const others = written.filter((row) => !oldest.includes(row) && !row.isPending);
  const isPlain = ['minus', 'brackets', 'marks'].includes(layout);
  const isSeen = ({ notation }: { notation: string }) =>
    notation === ''
      ? others.some(
          ({ event }) =>
            event.amount < 0 && !written.some((row) => row.event.amount === -event.amount),
        )
      : others.some((other) => other.notation === notation);
  const isProvable =
    kind === 'cash' &&
    balance === 'held' &&
    names === usualNames &&
    (isPlain || ['debit first', 'credit first', 'typed'].includes(layout)) &&
    written.every(
      ({ problem, isPending, showsBalance }) => !problem && (isPending || showsBalance),
    ) &&
    written.filter((row) => !others.includes(row)).every(isSeen);
  const ending = pick(['\n', '\n', '\r\n']);
  return {
    ...{
      text: lines.join(ending) + (chance(0.8) ? '\n' : ''),
      kind,
      layout,
      rows,
      closing,
      isProvable,
    },
    remarks: titles.length + Number(hasTotal),
  };
}

export interface Judgement {
  questions: ImportQuestion[];
  /** What was read wrongly without a question about it. There should be none. */
  silent: string[];
  /** What was read wrongly, whether it was asked or not. */
  wrong: Set<'sign' | 'size' | 'date'>;
}

/** Compares how a file is read with what is true, as detected or with a change to that. */
export function judge(file: WrittenFile, change: Partial<CsvMapping> = {}): Judgement {
  const detected = detectCsv(file.text, today, file.kind).mapping;
  const mapping = { ...detected, ...change };
  const table = readTable(file.text, mapping.delimiter);
  const { questions } = examine(table, mapping, today, file.kind);
  const parsed = parseCsv(table, mapping);
  const byLine = new Map(parsed.rows.map((row) => [row.line, row]));
  const about = (...subjects: ImportQuestion['about'][]) =>
    questions.filter((question) => subjects.includes(question.about));
  const silent: string[] = [];
  const wrong: Judgement['wrong'] = new Set();
  const turned: number[] = [];
  let missing = 0;
  for (const row of file.rows) {
    const read = byLine.get(row.line);
    if (!read) {
      missing++;
      continue;
    }
    if (row.amount !== null) {
      if (read.amount === null) {
        if (about('amount', 'decimal', 'words').length === 0)
          silent.push(`line ${row.line} unread`);
      } else if (Math.abs(read.amount) !== Math.abs(row.amount)) {
        wrong.add('size');
        if (about('amount', 'decimal').length === 0) silent.push(`line ${row.line} size`);
      } else if (read.amount !== row.amount) turned.push(row.line);
    } else if (read.amount !== null && about('amount').length === 0) {
      silent.push(`line ${row.line} made up`);
    }
    if (read.date !== row.date && row.date !== null) {
      wrong.add('date');
      if (about('date', 'dateOrder').length === 0) silent.push(`line ${row.line} date`);
    }
  }
  if (missing > parsed.linesLeftOut) silent.push(`${missing} rows lost`);

  if (turned.length > 0) {
    wrong.add('sign');
    // The questions have to cover each of these rows, and name them when they are few.
    const signs = about('sign');
    const covered = signs.reduce((sum, { rows }) => sum + rows, 0);
    const named = new Set(signs.flatMap(({ lines }) => lines));
    const isNamed = covered > named.size || turned.every((line) => named.has(line));
    if (turned.length > covered || !isNamed) silent.push(`lines ${turned} sign`);
  }
  if (questions.length === 0) {
    for (const { accountKey, balance } of parsed.balances) {
      const isOnly = file.rows.every(({ account }) => account === '');
      if (balance !== file.closing.get(isOnly ? '' : accountKey)) silent.push(`balance ${balance}`);
    }
  }
  return { questions, silent, wrong };
}
