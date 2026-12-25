import type { AccountKind } from '../../../shared/accounts.ts';
import type { CsvMapping, FileAccount } from '../../../shared/imports.ts';
import { parseCsv, readTable } from './csv.ts';
import { detectCsv } from './detect.ts';
import { findDoubts } from './examine.ts';
import { shownKey } from './keys.ts';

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

/** What makes a file hard to read. Each was once read wrongly without a question. */
const twists = [
  /** What is not posted yet has no sign, whatever the others have. */
  'plain pending',
  /** The balance before each row, or a total of what was spent, with or without the balance. */
  ...(['earlier balance', 'running total'] as const),
  /** Cheques as money out, or a column with their numbers. */
  ...(['cheques', 'cheque numbers'] as const),
  ...(['blank words', 'constant word', 'strange words'] as const),
  /** Marks that belong in quotes, in a text, in an amount, or quotes where none belong. */
  ...(['shifted', 'bare decimals', 'stray quote'] as const),
  /** The same in another currency or with something added, often in whole dollars. */
  ...(['second amount', 'both currencies', 'zeros'] as const),
  ...(['misnamed', 'two posted dates'] as const),
  /** All on one day, or the days one way and the rows of a day the other. */
  ...(['one day', 'mixed order'] as const),
  /** A row that undoes one of an earlier file. */
  'undoes the past',
  ...(['accounts differ', 'gaps'] as const),
  /** The same in most rows, and something else abroad, with a fee, or while a row is pending. */
  ...(['partly another', 'partly another', 'partly another pair'] as const),
  /** What was there before each row, and nothing in the name says so. */
  'misnamed earlier balance',
  /** One balance for each day, of its start or its end, beside any of its rows. */
  'daily balance',
  /** Cells that somebody or some program broke, in any number of rows. */
  ...(['damaged', 'damaged', 'damaged'] as const),
  /** What moved in another account or currency, with a balance that follows that. */
  ...(['two balances', 'two balances'] as const),
  /** Nothing moved yet, and what will move is in a column of its own. */
  'pending amount',
  /** Rows end where nothing more is in them, so those with a note are longer than most. */
  'trimmed',
  /** Rows that lost their end, a cell in the middle, or that have one too many. */
  ...(['cut off', 'one short', 'moved cells'] as const),
  /** A second day in each row, and one of the two columns is all broken. */
  'broken days',
  /** No names, tabs between the cells, and commas in every day and amount. */
  'commas in cells',
] as const;
export type Twist = (typeof twists)[number];

interface TrueRow {
  line: number;
  account: string;
  /** Null when the file says something that is not a day or an amount. */
  date: string | null;
  amount: number | null;
  isPending: boolean;
  isReversal: boolean;
  /** There is something where the amount belongs, and it is none. */
  isDamaged: boolean;
  /** The amount is not in the file any more, and nothing in the row shows that. */
  isLost: boolean;
  /** The file says that there is another day, and that one is broken. */
  isDayDamaged: boolean;
}

export interface WrittenFile {
  text: string;
  kinds: AccountKind | undefined | ((account: FileAccount) => AccountKind | undefined);
  layout: Layout;
  twists: Set<Twist>;
  names: 'usual' | 'strange' | 'none';
  rows: TrueRow[];
  /** Lines that are neither rows nor names of columns: titles, totals. */
  remarks: number;
  /** What each account holds after its newest row, when the file shows it. */
  closing: Map<string, number>;
  /** The balance checks every row, or another row whose column, word or mark says the same. */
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
const wordyDate = ([y, m, d]: Day) => `${months[m - 1]} ${d}, ${y}`;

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

/** For the two amounts and the two balances of a file alike, so that no name tells which is which. */
const rivalNames = {
  amount: ['Amount', 'Billed', 'Amount (CAD)', 'Amount (USD)', 'Foreign amount'],
  balance: ['Balance', 'New balance', 'Closing balance', 'Balance (CAD)', 'Balance (USD)'],
};

export function writeFile(random: Random): WrittenFile {
  const { chance, int, pick } = random;
  const twisted = new Set([0.5, 0.2].flatMap((share) => (chance(share) ? pick(twists) : [])));
  const has = (twist: Twist) => twisted.has(twist);
  const kind = pick(['cash', 'cash', 'cash', 'credit', 'loan', undefined] as const);
  const layout: Layout = has('cheques')
    ? pick(['debit first', 'credit first'])
    : has('blank words') || has('strange words')
      ? 'typed'
      : has('both currencies')
        ? 'per currency'
        : has('pending amount')
          ? pick(['minus', 'brackets', 'turned', 'debit first'])
          : pick(layouts);
  const isAllCommas = has('commas in cells');
  const names = isAllCommas ? null : pick([usualNames, usualNames, usualNames, strangeNames, null]);
  // With one balance alone, the file says that the amounts which go with it are the ones.
  const hasBalance = has('two balances') || chance(has('pending amount') ? 0.9 : 0.6);
  const isMany = (chance(0.1) || has('accounts differ')) && names === usualNames;
  const accounts = isMany ? ['00000-111', '00000-222'] : [''];
  const isOwed = chance(0.5);
  const otherKind = has('accounts differ') ? pick(['cash', 'credit', undefined] as const) : kind;
  /** What the balance says in each account. Money that is there is never shown as owed. */
  const balanceOf = (account: string) =>
    !hasBalance
      ? null
      : isOwed && (account === accounts[1] ? otherKind : kind) !== 'cash'
        ? 'owed'
        : 'held';
  const decimal = !isAllCommas && (has('bare decimals') || chance(0.2)) ? ',' : '.';
  const delimiter = isAllCommas
    ? '\t'
    : has('bare decimals')
      ? ','
      : decimal === ','
        ? pick([';', ';', '\t', ','])
        : pick([',', ',', ',', ';', '\t', '|']);
  const filler = pick(['', '', '-', '0', '\u2014']);
  const hasCents = chance(0.93);
  const writeDate = isAllCommas ? wordyDate : pick(dateStyles);
  const count = chance(0.03) ? int(310, 700) : int(1, 12);
  const hasNoise = chance(0.25);
  const hasReversals = chance(0.2);
  const sizes = isAllCommas
    ? [100_000, 106_992, 2_500_000]
    : chance(0.2)
      ? [2000]
      : [500, 1200, 2000, 9900, 40_000, 125_000];
  const shareIn = pick([0, 0.1, 0.3, 0.3, 0.5, 0.9]);

  const money = (cents: number) => {
    const [whole = '', part = ''] = (Math.abs(cents) / 100).toFixed(2).split('.');
    const mark = decimal === ',' ? pick([' ', '.', '']) : isAllCommas ? ',' : pick([',', '']);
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
    day += has('one day') ? 0 : int(0, 2) * 86_400_000;
    const other = isAllCommas ? int(100_000, 900_000) : int(1, 90_000);
    const size = pick([...sizes, hasCents ? other : 100 * int(1, 900)]);
    const isIn =
      layout !== 'only debits' && (isNew && i < accounts.length ? true : chance(shareIn));
    const account = accounts[i % accounts.length] ?? '';
    return { account, day: new Date(day), amount: isIn ? size : -size, isReversal: false };
  });
  for (const [i, event] of events.entries()) {
    if (has('undoes the past') && chance(0.3)) {
      Object.assign(event, {
        amount: chance(0.5) ? -event.amount : event.amount,
        isReversal: true,
      });
      continue;
    }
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
  const strangeWords = pick([null, null, ['Etransfer', 'Wire'], ['Levy', 'Bonus']]);
  const words = events.map((): readonly string[] =>
    has('blank words') && chance(0.3)
      ? ['', '']
      : has('strange words')
        ? ['Levy', 'Bonus']
        : strangeWords && chance(0.2)
          ? strangeWords
          : typeWords,
  );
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
        return {
          cells: [money(amount), has('both currencies') ? money(amount * 0.75) : empty()],
          notation: '',
        };
      case 'typed': {
        const word = (words[index] ?? typeWords)[isPlacedOut ? 0 : 1] ?? '';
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
  const headOf = (name: keyof typeof usualNames) =>
    !names
      ? ''
      : name === 'debit' && has('cheques')
        ? 'Cheques'
        : (has('partly another') || has('partly another pair')) && name === 'amount'
          ? pick(['Amount', 'Foreign Amount', 'Billed', 'Settled', 'Transaction amount', 'Net'])
          : has('two balances') && (name === 'amount' || name === 'balance')
            ? pick(rivalNames[name])
            : has('misnamed') && name === 'amount'
              ? pick(
                  hasCents
                    ? ['Balance change', 'Moved', 'Cheque', 'Reference']
                    : ['Balance change'],
                )
              : has('misnamed') && name === 'balance'
                ? pick(['Amount', 'Value', 'Total'])
                : pick(names[name]);
  const amountHeads =
    layout === 'per currency'
      ? pick([
          ['CAD$', 'USD$'],
          ['CAD', 'USD'],
          ['Amount (CAD)', 'Amount (USD)'],
        ])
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
    { name: 'Notes', write: () => '' },
  ].flatMap((extra) => (chance(0.1) ? [{ ...extra, isFirst: chance(0.5) }] : []));
  const numbersName = pick(['Cheque', 'Cheque number', 'Check #']);
  const constant = pick(['Credit', 'Debit']);
  if (has('cheque numbers')) {
    const write = () => (chance(0.3) ? String(int(1, 999)) : '');
    extras.push({ name: numbersName, write, isFirst: chance(0.5) });
  }
  if (has('constant word')) {
    extras.push({ name: pick(['Type', 'Way']), write: () => constant, isFirst: chance(0.5) });
  }
  if (has('zeros')) extras.push({ name: 'Tax', write: () => money(0), isFirst: chance(0.5) });

  /** Columns that hold money that did not move, or the same money in another way. */
  const seconds: {
    name: string;
    write: (amount: number, before: number, account: string, isWaiting: boolean) => string;
  }[] = [];
  if (has('second amount')) {
    const [share, isWhole] = [pick([0.75, 1.13, 1.35]), chance(0.7)];
    seconds.push({
      name: pick(['CAD equivalent', 'Total', 'Balance change', 'Converted', 'Amount USD']),
      write: (amount) => {
        const cents = Math.round(amount * share);
        return isWhole ? String(Math.round(cents / 100)) : money(cents);
      },
    });
  }
  if (has('earlier balance')) {
    const name = pick(['Opening Balance', 'Previous balance', 'Solde pr\u00e9c\u00e9dent']);
    seconds.push({
      name,
      write: (_, before, account) => money(balanceOf(account) === 'owed' ? -before : before),
    });
  }
  if (has('running total')) {
    let spent = 0;
    seconds.push({
      name: pick(['Spent so far', 'Total to date', 'Cumulative']),
      write: (amount) => {
        spent -= amount;
        return money(spent);
      },
    });
  }
  if (has('two balances')) {
    const [share, isPair] = [pick([0.73, 1.35, 0.5]), chance(0.5)];
    const other = (amount: number) => Math.round(amount * share);
    let total = chance(0.5) ? 0 : int(-50_000, 300_000);
    if (isPair) {
      const heads = pick([
        ['Withdrawals', 'Deposits'],
        ['Spent', 'Received'],
        ['Debit', 'Credit'],
      ]);
      for (const [index, name] of heads.entries()) {
        const isShown = (amount: number) => amount < 0 === (index === 0);
        const write = (amount: number) =>
          isShown(amount) ? money(Math.abs(other(amount))) : empty();
        seconds.push({ name, write });
      }
    } else {
      seconds.push({ name: pick(rivalNames.amount), write: (amount) => money(other(amount)) });
    }
    seconds.push({
      name: pick(rivalNames.balance),
      write: (amount, _, __, isWaiting) => {
        if (isWaiting) return '';
        total += other(amount);
        return money(total);
      },
    });
  }
  if (has('pending amount')) {
    const isTurned = layout === 'turned';
    seconds.push({
      name: pick(['Pending amount', 'Pending', 'Not posted yet', 'Amount']),
      write: (amount, _, __, isWaiting) =>
        isWaiting ? money(isTurned ? -amount : amount) : pick([money(0), empty()]),
    });
  }
  const noted = events.map(() => has('trimmed') && chance(0.3));
  if (has('trimmed')) {
    const [isOnlyNoted, share] = [chance(0.7), pick([0.74, 1.35])];
    let turn = 0;
    seconds.push({
      name: pick(rivalNames.amount),
      write: (amount) => (noted[turn++] || !isOnlyNoted ? money(Math.round(amount * share)) : ''),
    });
  }
  if (has('partly another') || has('partly another pair')) {
    const [isPair, agree] = [has('partly another pair'), pick([0, 0.4, 0.8])];
    const [share, fee] = pick([
      [0.74, 0],
      [1.35, 0],
      [1, 150],
    ] as const);
    // Often only where the balance cannot tell: in the oldest row, or in the latest.
    const isElsewhere = pick([
      (i: number) => i === 0,
      (i: number) => i === count - 1,
      () => !chance(agree),
    ]);
    const others = events.map(({ amount }, i) =>
      isElsewhere(i) ? Math.round(amount * share) - fee : amount,
    );
    let turn = 0;
    if (isPair) {
      const cell = (isOut: boolean) => (index: number) => {
        const amount = others[index] ?? 0;
        return amount < 0 === isOut ? money(Math.abs(amount)) : empty();
      };
      const heads = pick([
        ['Withdrawals', 'Deposits'],
        ['Debit', 'Credit'],
        ['Spent', 'Received'],
      ]);
      const [out, into] = [cell(true), cell(false)];
      seconds.push({ name: heads[0] ?? '', write: () => out(turn) });
      seconds.push({ name: heads[1] ?? '', write: () => into(turn++) });
    } else {
      const isSize = chance(0.2);
      const name = pick(['Foreign Amount', 'Billed', 'Total', 'Amount', 'Original amount', 'Paid']);
      seconds.push({
        name,
        write: () => money(isSize ? Math.abs(others[turn++] ?? 0) : (others[turn++] ?? 0)),
      });
    }
  }
  const isSecondFirst = chance(0.4);
  const isBalanceFirst = chance(0.5);
  const hasSecondDate = chance(0.1) || has('two posted dates') || has('broken days');
  const isFirstBroken = chance(0.5);
  const secondDate =
    has('two posted dates') && names === usualNames
      ? 'Date posted'
      : pick(['Value Date', 'Transaction Date']);
  const hasPending = has('plain pending');
  const hasStatus = chance(0.15) || (hasPending && chance(0.7));
  const showsAllBalances = chance(0.9);

  const isNewestFirst = chance(0.5);
  const payees = events.map(() =>
    has('shifted') && chance(0.3)
      ? `SHOP${delimiter} INC`
      : pick(['TINY KETTLE', 'HOLLOW OAK', 'MOSSY PINE, LOWER', 'PUFFIN 12']),
  );
  // A column of which most cells cannot be read is not that column to anybody.
  let unreadable = has('damaged') ? count - 1 : Math.floor(count / 3);
  const broken = pick(['tbd', 'N/A', '#REF!', 'n.a.', '?', 'unknown', '1.2.3', '#VALUE!']);
  const damage = has('damaged') ? pick([0, 0.3, 0.7]) : 0;
  const [isOnLast, isOpening] = [chance(0.6), chance(0.4)];
  const opening = new Map<string, number>();
  const isSameDay = (i: number, j: number) => +(events[j]?.day ?? 0) === +(events[i]?.day ?? 0);
  const brokenDay = pick([broken, '#REF!', writeDate([2024, 2, 30])]);
  // Without a name, a column that is all words is not one of days to anybody. A name such as "When"
  // does not help the detection yet, so it is not held to that.
  const isKnownDay = names === usualNames || (!names && /2024/.test(brokenDay));
  const isDayBroken = has('broken days') && isFirstBroken;
  /** Cuts off the end, takes a cell out of the middle, or puts one in. */
  const breakRow = (row: string[]) => {
    const place = int(1, row.length - 1);
    if (has('cut off')) row.length = Math.max(2, place);
    else if (has('one short')) row.splice(place, 1);
    else if (has('moved cells') && chance(0.5)) row.push(...row.splice(place, 1).map(() => ''));
    else if (has('moved cells')) row.splice(place, 0, pick(['', 'x']));
  };
  const written = events.map((event, i) => {
    const isApart = has('pending amount') && i >= count - 2 && chance(0.8);
    const isPending = isApart || ((hasStatus || hasPending) && i >= count - 2 && chance(0.5));
    const hasProblem = (hasNoise || has('damaged')) && unreadable > 0 && chance(0.15 + damage);
    if (hasProblem) unreadable--;
    const problem = !hasProblem
      ? null
      : has('damaged')
        ? pick(['amount', 'amount', 'amount', 'lost day', 'day'] as const)
        : pick(['amount', 'day', 'no day'] as const);
    // The bank has not posted a row without a day either.
    const isWaiting = isPending || problem === 'no day';
    const before = held.get(event.account) ?? 0;
    if (!isWaiting) held.set(event.account, before + event.amount);
    const now = held.get(event.account) ?? 0;
    const ymd: Day = [
      event.day.getUTCFullYear(),
      event.day.getUTCMonth() + 1,
      event.day.getUTCDate(),
    ];
    const isPlain = isPending && hasPending && !/first|typed/.test(layout);
    const { cells, notation } = isApart
      ? {
          cells: writeAmount(event, i).cells.map(() => pick([money(0), money(0), ''])),
          notation: '?',
        }
      : isPlain
        ? { cells: [money(Math.abs(event.amount))], notation: '?' }
        : writeAmount(event, i);
    if (isPlain && layout === 'per currency') cells.push(empty());
    const later: Day = [ymd[0], ymd[1], Math.max(1, ymd[2] - 1)];
    const dayCell = isDayBroken
      ? brokenDay
      : problem === 'day'
        ? writeDate([ymd[0], 2, 30])
        : problem === 'no day'
          ? 'Pending'
          : problem === 'lost day'
            ? pick([broken, ''])
            : writeDate(ymd);
    const showsBalance =
      !isWaiting &&
      (has('two balances') || showsAllBalances || chance(0.5)) &&
      !(has('daily balance') && isSameDay(i, isOnLast ? i + 1 : i - 1)) &&
      !(has('gaps') && (accounts.length > 1 ? event.account === accounts[1] : chance(0.4)));
    const balance = balanceOf(event.account);
    if (!isSameDay(i, i - 1)) opening.set(event.account, before);
    const atEnd = events
      .slice(i + 1)
      .filter((other) => +other.day === +event.day && other.account === event.account)
      .reduce((sum, other) => sum + other.amount, now);
    const ofDay = isOpening ? (opening.get(event.account) ?? 0) : atEnd;
    const shown = has('daily balance') ? ofDay : has('misnamed earlier balance') ? before : now;
    const balanceCells = balance
      ? [showsBalance || isApart ? money(balance === 'held' ? shown : -shown) : '']
      : [];
    const secondCells = seconds.map(({ write }) =>
      write(event.amount, before, event.account, isWaiting),
    );
    const row = [
      ...extras.flatMap(({ isFirst, write }) => (isFirst ? [write()] : [])),
      ...(accounts.length > 1 ? [event.account] : []),
      ...[dayCell, payees[i] ?? ''],
      ...(hasSecondDate
        ? [has('broken days') && !isFirstBroken ? brokenDay : writeDate(later)]
        : []),
      ...(hasStatus ? [isPending ? 'Pending' : 'Posted'] : []),
      ...(isSecondFirst ? secondCells : []),
      ...(problem === 'amount' ? cells.map((cell) => (/\d/.test(cell) ? broken : cell)) : cells),
      ...(isBalanceFirst ? balanceCells : []),
      ...extras.flatMap(({ isFirst, write }) => (isFirst ? [] : [write()])),
      ...(isSecondFirst ? [] : secondCells),
      ...(isBalanceFirst ? [] : balanceCells),
      ...(has('trimmed') ? [noted[i] ? 'gift' : ''] : []),
    ];
    const width = row.length;
    if (chance(0.4)) breakRow(row);
    const isLeft = (texts: string[]) =>
      texts.some((text) => /[1-9]/.test(text) && row.includes(text));
    // A row that ends before any money, or that has another cell where the amount was, looks whole.
    const isLost =
      !(problem === 'amount' && row.includes(broken)) &&
      (!isLeft([...cells, ...balanceCells, ...secondCells]) ||
        // One row without names above it does not say how many cells there should be.
        ((row.length === width || (!names && count === 1)) && !isLeft(cells)));
    while (has('trimmed') && row.at(-1) === '') row.pop();
    return {
      ...{ event, row, notation, isPending: isWaiting, problem, now, showsBalance, isLost },
      isDayDamaged: isDayBroken ? isKnownDay : problem === 'day' || problem === 'lost day',
    };
  });

  const postedName = has('two posted dates') ? 'Posting Date' : 'Posted Date';
  const balanceHead = hasBalance ? [headOf('balance')] : [];
  const header = [
    ...extras.flatMap(({ isFirst, name }) => (isFirst ? [name] : [])),
    ...(accounts.length > 1 ? ['Account Number'] : []),
    ...[hasSecondDate && names === usualNames ? postedName : headOf('date'), headOf('text')],
    ...(hasSecondDate ? [secondDate] : []),
    ...(hasStatus ? ['Status'] : []),
    ...(isSecondFirst ? seconds.map(({ name }) => name) : []),
    ...amountHeads,
    ...(isBalanceFirst ? balanceHead : []),
    ...extras.flatMap(({ isFirst, name }) => (isFirst ? [] : [name])),
    ...(isSecondFirst ? [] : seconds.map(({ name }) => name)),
    ...(isBalanceFirst ? [] : balanceHead),
    ...(has('trimmed') ? ['Notes'] : []),
  ];
  const quote = (cell: string) =>
    (cell.includes(delimiter) && !has(/^\D*$/.test(cell) ? 'shifted' : 'bare decimals')) ||
    chance(0.02)
      ? `"${cell}"`
      : has('stray quote') && cell.startsWith('HOLLOW')
        ? `"${cell}`
        : cell;
  const join = (cells: string[]) => cells.map(quote).join(delimiter);
  const titles = chance(0.15)
    ? ['Statement of transactions', 'Prepared for the owner', ''].slice(0, int(1, 3))
    : [];
  const inFile = isNewestFirst ? written.toReversed() : written;
  if (has('mixed order')) {
    // A stable sort by day of a list that goes the other way.
    inFile.reverse().sort((a, b) => (+a.event.day - +b.event.day) * (isNewestFirst ? -1 : 1));
  }
  const lines = [...titles, ...(names ? [join(header)] : [])];
  const rows = inFile.map(({ event, row, isPending, problem, isLost, isDayDamaged }): TrueRow => {
    if (hasNoise && chance(0.05)) lines.push('');
    lines.push(join(row));
    return {
      ...{ line: lines.length, account: event.account, isPending, isReversal: event.isReversal },
      date:
        isDayBroken || isDayDamaged || problem === 'no day'
          ? null
          : event.day.toISOString().slice(0, 10),
      amount: event.amount,
      isDamaged: problem === 'amount',
      ...{ isLost, isDayDamaged },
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
  // The way has to be in the notation, and money both ways has to be seen where words say it.
  const days = new Set(posted.map(({ event }) => `${event.account} ${+event.day}`));
  const isProvable =
    kind === 'cash' &&
    hasBalance &&
    names === usualNames &&
    twisted.size === 0 &&
    accounts.length === 1 &&
    !hasSecondDate &&
    ['debit first', 'credit first', 'typed'].includes(layout) &&
    days.size > 1 &&
    others.some(({ event }) => event.amount < 0) &&
    others.some(({ event }) => event.amount > 0) &&
    written.every(
      ({ problem, isPending, showsBalance }) => !problem && (isPending || showsBalance),
    ) &&
    written.every((row) => others.some(({ notation }) => notation === row.notation));
  const ending = pick(['\n', '\n', '\r\n']);
  return {
    ...{
      text: lines.join(ending) + (chance(0.8) ? '\n' : ''),
      kinds: ({ accountKey }: FileAccount) =>
        accountKey === shownKey(accounts[1] ?? '') ? otherKind : kind,
      layout,
      twists: twisted,
      names: names === usualNames ? 'usual' : names ? 'strange' : 'none',
      rows,
      closing,
      isProvable,
    },
    remarks: titles.length + Number(hasTotal),
  };
}

/** The mapping that is detected for a file, with one thing changed in each way an owner could. */
export function changeMapping(
  random: Random,
  file: WrittenFile,
): Record<string, Partial<CsvMapping>> {
  const { amount, decimal, delimiter, negate, skipRows } = detectCsv(file.text, today).mapping;
  const width = Math.max(...readTable(file.text, delimiter).map((cells) => cells.length));
  const [one, other] = [random.int(0, width - 1), random.int(0, width - 1)];
  const typed = amount?.kind === 'typed' ? amount : null;
  const pair = amount?.kind === 'debitCredit' ? amount : null;
  return {
    turned: { negate: !negate },
    'no balance': { balance: null },
    'other balance': { balance: one },
    'other day': { date: one },
    'other order': { dateOrder: random.pick(['YMD', 'DMY', 'MDY'] as const) },
    'other mark': { decimal: decimal === '.' ? ',' : '.' },
    'one column': { amount: { kind: 'signed', column: one } },
    'two columns': { amount: { kind: 'debitCredit', debit: one, credit: other } },
    'a line too many': { skipRows: skipRows + 1 },
    ...(pair && { swapped: { amount: { ...pair, debit: pair.credit, credit: pair.debit } } }),
    ...(typed && {
      swapped: { amount: { ...typed, out: typed.in, in: typed.out } },
      'no words': { amount: { kind: 'signed', column: typed.column } },
    }),
  };
}

export interface Judgement {
  /** `<about> <reason>` of each question. */
  asked: string[];
  /** Rows with the wrong sign that no question about the sign covers. There may be none. */
  proven: string[];
  /** What else was read wrongly without the question about it. There may be none. */
  silent: string[];
  /** What was read wrongly, whether it was asked or not. */
  wrong: Set<'sign' | 'size' | 'date' | 'unread'>;
}

/** Compares how a file is read with what is true, as detected or with a change to that. */
export function judge(file: WrittenFile, change: Partial<CsvMapping> = {}): Judgement {
  const isOne = file.rows.every(({ account }) => account === '');
  const kinds = isOne && typeof file.kinds === 'function' ? file.kinds(noAccount) : file.kinds;
  const mapping = { ...detectCsv(file.text, today, kinds).mapping, ...change };
  const table = readTable(file.text, mapping.delimiter);
  const doubts = findDoubts(table, mapping, today, kinds);
  const parsed = parseCsv(table, mapping);
  const byLine = new Map(parsed.rows.map((row) => [row.line, row]));
  const covers = (line: number, ...subjects: (typeof doubts)[number]['about'][]) =>
    covered.get(line)?.some((about) => subjects.includes(about)) ?? false;
  const covered = new Map<number, (typeof doubts)[number]['about'][]>();
  for (const { about, lines } of doubts) {
    for (const line of lines) covered.set(line, [...(covered.get(line) ?? []), about]);
  }
  const found: Judgement = {
    ...{ asked: doubts.map(({ about, reason }) => `${about} ${reason}`), proven: [], silent: [] },
    wrong: new Set(),
  };
  const report = (what: 'size' | 'date' | 'unread', line: number, isAsked: boolean) => {
    found.wrong.add(what);
    if (!isAsked) found.silent.push(`line ${line} ${what}`);
  };
  for (const row of file.rows) {
    const { line } = row;
    const read = byLine.get(line);
    if (row.isLost) continue;
    const isMoney = row.amount !== null && row.amount !== 0;
    if (!read || read.amount === null || (!read.date && row.date)) {
      // Without a column for the days or the money, nothing of the file is read.
      const isAsked =
        covers(line, 'rows', 'words') || doubts.some(({ reason }) => reason === 'missing');
      if (isMoney || read || row.isDamaged) report('unread', line, isAsked);
      if (!read) continue;
    }
    if (read.amount !== null && Math.abs(read.amount) !== Math.abs(row.amount ?? Number.NaN)) {
      report(
        'size',
        line,
        covers(line, 'amount', 'decimal') || (!read.date && covers(line, 'rows')),
      );
    } else if (read.amount !== null && read.amount !== row.amount) {
      found.wrong.add('sign');
      if (!covers(line, 'sign')) found.proven.push(`line ${line} sign`);
    }
    // A row without an amount is not imported, whatever its day.
    const isUsed = read.amount !== null && read.date !== null;
    // Whoever skips the line of names takes away what says that a broken column has days.
    const isDayKnown = row.date !== null || (row.isDayDamaged && change.skipRows === undefined);
    if (isUsed && read.date !== row.date && isDayKnown) {
      report('date', line, covers(line, 'date', 'dateOrder', 'rows'));
    }
  }
  if (doubts.length === 0) {
    const closing = new Map([...file.closing].map(([key, balance]) => [shownKey(key), balance]));
    for (const { accountKey, balance } of parsed.balances) {
      const isRight = balance === closing.get(isOne ? '' : accountKey);
      if (!isRight) found.silent.push(`balance ${balance}`);
    }
  }
  return found;
}

const noAccount: FileAccount = { accountKey: '', currency: null };
