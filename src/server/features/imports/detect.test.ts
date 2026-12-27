import { describe, expect, it, vi } from 'vitest';
import { transactions } from '../../../db/schema/index.ts';
import type { CsvMapping } from '../../../shared/imports.ts';
import { addAccount, testApp } from '../../lib/testing.ts';
import { followBalance, parseCsv, readTable } from './csv.ts';
import { detectCsv } from './detect.ts';
import { examine, findDoubts, type Kinds } from './examine.ts';
import { changeMapping, createRandom, judge, today, writeFile } from './generator.ts';
import { importCalls, negates, simpleMapping } from './testing.ts';

const readings = vi.hoisted(() => ({ count: 0 }));
vi.mock('./csv.ts', async (load) => {
  const own = await load<typeof import('./csv.ts')>();
  const readCsv: typeof own.readCsv = (...values) => {
    readings.count++;
    return own.readCsv(...values);
  };
  return { ...own, readCsv };
});

/** What a file says once it is read as detected, and what is asked about it. */
function read(text: string, kinds?: Kinds) {
  const { mapping, questions } = detectCsv(text, today, kinds);
  const parsed = parseCsv(readTable(text, mapping.delimiter), mapping);
  return {
    ...{ ...parsed, mapping, questions, amounts: parsed.rows.map(({ amount }) => amount) },
    /** `<about> <reason>: <lines> of <rows>`, and ` in <account>` when the file names it. */
    asked: questions.map(
      ({ about, reason, lines, rows, account }) =>
        `${about} ${reason}: ${lines.join(', ')} of ${rows}` +
        (account?.accountKey ? ` in ${account.accountKey}` : ''),
    ),
  };
}
const file = (...lines: string[]) => `${lines.join('\n')}\n`;
/** What each row is called, and those of which the sign is not asked about. */
function provenIn(text: string) {
  const { mapping } = detectCsv(text, today, 'cash');
  const table = readTable(text, mapping.delimiter);
  const source = parseCsv(table, mapping).rows;
  const open = findDoubts(table, mapping, today, 'cash').flatMap(({ about, lines }) =>
    about === 'sign' ? lines : [],
  );
  const proven = source.filter(({ amount, line }) => amount && !open.includes(line));
  return { source, proven: proven.map(({ description }) => description) };
}
const signOf = ({ asked }: { asked: string[] }) => asked.filter((one) => one.startsWith('sign'));

describe('a sign is proven by the balance of an account that holds money', () => {
  const rows = [
    ...['2026-01-02,PAYROLL,100.00,100.00', '2026-01-03,HYDRO,-60.00,40.00'],
    '2026-01-04,GROCER,-40.00,0.00',
  ];
  const signed = file('Date,Description,Amount,Balance', ...rows);

  it('which goes up with money in, also when it ends at zero', () => {
    // Nothing comes before the oldest row, so the owner says what a number without a sign means.
    expect(read(signed, 'cash')).toMatchObject({
      ...{ amounts: [10_000, -6000, -4000], asked: ['sign unproven: 2 of 1'] },
      balances: [{ date: '2026-01-04', balance: 0 }],
    });
  });

  it('and never for a card, a loan or an account of which the kind is not known', () => {
    for (const kind of ['credit', 'loan', undefined] as const) {
      expect(read(signed, kind).asked, kind).toEqual(['sign unproven: 2, 3 of 3']);
    }
  });

  it('also where a column of amounts has an odd sign in it', () => {
    const text = file(
      ...['Date,Description,Debit,Credit,Balance', '2026-01-02,A,50.00,,950.00'],
      ...['2026-01-03,B,20.00,,930.00', '2026-01-04,A REFUND,-50.00,,980.00'],
    );
    expect(read(text, 'cash')).toMatchObject({ amounts: [-5000, -2000, 5000], asked: [] });
  });

  it('for every row it can follow, past gaps and rows that cannot be read', () => {
    const text = file(
      ...['Date,Description,Amount,Balance', '2026-01-02,A,-1.00,99.00', '2026-01-02,B,-2.00,'],
      ...['2026-01-03,CAFE,-3.00,94.00', '2026-01-03,DELI,tbd,90.00', '2026-01-04,E,-5.00,85.00'],
    );
    const longer = `${text}2026-01-05,F,-6.00,79.00\n`;
    // It does not say which of two rows under one balance went where.
    expect(read(longer, 'cash')).toMatchObject({
      asked: ['rows unread: 5 of 1', 'sign unproven: 2 of 3'],
      balances: [{ balance: 7900 }],
    });
    // One row after a gap could as well come before its balance.
    expect(signOf(read(text, 'cash'))).toEqual(['sign unproven: 2 of 4']);
  });

  it('with the dates to tell which end is the oldest when equal amounts fit both ways', () => {
    const equal = ['2026-01-06,A,-20.00,40.00', '2026-01-05,A,-20.00,60.00'];
    const text = file('Date,Description,Amount,Balance', ...equal);
    expect(read(text, 'cash')).toMatchObject({
      // It could as well be what was there before each row.
      asked: ['sign unproven: 2 of 2'],
      balances: [{ date: '2026-01-06', balance: 4000 }],
    });
    const sameDay = text.replace('01-06', '01-05');
    expect(read(sameDay, 'cash')).toMatchObject({
      ...{ asked: ['sign unproven: 2 of 2'], balances: [], balanceDisagrees: false },
    });
  });

  it('only when it is called a balance', () => {
    // What was spent so far goes up with money out.
    const spent = ['2026-01-02,A,20.00,20.00', '2026-01-03,B,30.00,50.00'];
    const more = ['2026-01-04,CAFE,-5.00,45.00', '2026-01-05,DELI,7.00,52.00'];
    for (const name of ['Spent so far', 'Total to date', 'Balance change']) {
      const { asked } = read(file(`When,What,Size,${name}`, ...spent, ...more), 'cash');
      expect(asked, name).toContain('sign unproven: 2, 4 of 4');
      expect(asked, name).toContain('amount several: 2, 3 of 4');
    }
    expect(read(file(...spent, ...more), 'cash').asked).toHaveLength(2);
  });

  it('and not by the balance before each row', () => {
    const row = (name: string, before: number, after: number) =>
      `2026-01-02,${name},${before - after}.00,${before}.00,${after}.00`;
    const rows = [row('A', 100, 80), row('B', 80, 50), row('CAFE', 50, 40)];
    for (const name of ['Opening Balance', 'Previous balance', 'Solde avant']) {
      const both = read(file(`Date,Description,Amount,${name},Closing Balance`, ...rows), 'cash');
      expect(both, name).toMatchObject({
        ...{ mapping: { balance: 4 }, amounts: [-2000, -3000, -1000] },
        asked: ['sign unproven: 2 of 3'],
      });
      // Not even as another column with money, and the balance never on its own.
      const alone = rows.map((one) => one.replace(/,[^,]*$/, ''));
      expect(read(file(`Date,Description,Amount,${name}`, ...alone), 'cash')).toMatchObject({
        ...{ mapping: { balance: null }, asked: ['sign unproven: 2 of 3'] },
      });
    }
    // A name that does not say so. Equal amounts by turns fit both ways.
    const turns = ['2026-01-02,A,-20.00,100.00', '2026-01-03,B,20.00,80.00'];
    const misnamed = file('Date,Description,Amount,Balance', ...turns);
    expect(signOf(read(misnamed, 'cash'))).toEqual(['sign unproven: 2, 3 of 2']);
    // Nor when they all go the same way, or only seem to.
    const same = ['17 Sep 2026,5 GUYS,Purchase,CAD 20.00,CAD 2344.69'];
    same.push('18 Sep 2026,HYDRO,Payment,CAD 20.00,CAD 2324.69');
    const sized = file('When,What,Kind,Amount,Balance', ...same);
    expect(signOf(read(sized, 'cash'))).toEqual(['sign unproven: 2 of 2']);
  });

  it('and not by one balance a day, of its start or beside any row, that others make up for', () => {
    const head = 'Date,Description,Amount,Balance';
    // The start of the day beside its last row. The second day was money out: 5 in, 20 in, 20 out.
    const start = ['2026-01-02,A,5.00,', '2026-01-02,B,20.00,', '2026-01-02,CAFE,20.00,100.00'];
    const opening = file(head, ...start, '2026-01-03,DELI,5.00,105.00');
    expect(signOf(read(opening, 'cash'))).toEqual(['sign unproven: 2 of 4']);
    // The end of the day beside its first row, which was money out: 5 out and 10 in. The last row
    // comes after the last balance, so it is shown too.
    const asked = ['sign unproven: 2, 5 of 4'];
    const end = ['2026-01-01,A,30.00,', '2026-01-02,B,8.00,100.00', '2026-01-03,CAFE,5.00,105.00'];
    expect(signOf(read(file(head, ...end, '2026-01-03,DELI,10.00,'), 'cash'))).toEqual(asked);
    // Nor when a row whose day is lost can belong to the same one.
    const lost = file(head, ...end, '2026-02-30,DELI,10.00,');
    expect(signOf(read(lost, 'cash'))).toEqual(asked);
    // Other rows of the day that do not add up to that leave it proven.
    const other = file(head, ...end, '2026-01-03,DELI,7.00,');
    expect(signOf(read(other, 'cash'))).toEqual(['sign unproven: 2, 5 of 3']);
  });

  it('and never a wrong one, whichever balance is printed beside which row', () => {
    const { int, pick } = createRandom('balances');
    let [wrong, proven] = [0, 0];
    for (let i = 0; i < 60_000; i++) {
      const sizes = pick([[5], [5, 10], [5, 10, 20], [5, 7, 12, 19, 33]]);
      const isLost = pick([false, false, true]);
      let [day, now] = [1, 100];
      const rows = Array.from({ length: int(2, 8) }, (_, at) => {
        if (at > 0 && int(0, 2) > 0) day++;
        const [amount, before] = [pick(sizes) * pick([1, -1]), now];
        now += amount;
        return { day, amount, before, after: now };
      });
      const [meaning, beside] = [
        pick(['before', 'after', 'start', 'end'] as const),
        pick(['first', 'last', 'any', 'all'] as const),
      ];
      const signs = pick(['none', 'turned', 'any', 'right'] as const);
      const lost = isLost ? int(0, rows.length - 1) : -1;
      const steps = [...Map.groupBy(rows, (row) => row.day).values()].flatMap((own) => {
        const at = { first: 0, last: own.length - 1, any: int(0, own.length - 1), all: -1 }[beside];
        return own.map((row, place) => {
          const start = own[0]?.before ?? 0;
          const { before, after } = row;
          const balance = { before, after, start, end: own.at(-1)?.after ?? 0 }[meaning];
          const size = Math.abs(row.amount);
          return {
            truth: row.amount,
            date: rows[lost] === row ? null : `2026-01-0${row.day}`,
            balance: at === -1 || at === place ? balance : null,
            amount: {
              ...{ none: size, turned: -row.amount, any: size * pick([1, -1]) },
              right: row.amount,
            }[signs],
          };
        });
      });
      if (pick([true, false])) steps.reverse();
      const { fits, checked } = followBalance(steps);
      // Only a balance that goes up with money in is one of an account that holds money.
      if (fits.length === 0 || fits.some(({ sign }) => sign === -1)) continue;
      if (checked.some((place) => steps[place]?.amount !== steps[place]?.truth)) wrong++;
      if (checked.length > 0) proven++;
    }
    expect(wrong).toBe(0);
    expect(proven).toBeGreaterThan(1000);
  });

  it('with whichever of several balances goes with the amounts', () => {
    const rows = ['2026-01-02,A,-20.00,500.00,80.00', '2026-01-03,B,-30.00,450.00,50.00'];
    const text = file('Date,Description,Amount,Available balance,Balance', ...rows);
    expect(read(text, 'cash')).toMatchObject({
      ...{ mapping: { balance: 4 }, asked: ['sign unproven: 2 of 1'] },
    });
    expect(read(text, 'credit').mapping.balance).toBe(4);
  });

  it('and only while the days say which row is the oldest', () => {
    const rows = ['01/02/2026,A,-20.00,80.00', '02/02/2026,B,-30.00,50.00'];
    const text = file('Date,Description,Amount,Balance', ...rows);
    expect(read(text, 'cash').asked).toEqual([
      ...['dateOrder unproven: 2 of 1', 'sign unproven: 2 of 2'],
    ]);
    const jumbled = ['2026-01-03,A,-20.00,80.00', '2026-01-02,B,-30.00,50.00'];
    const three = file('Date,Name,Amount,Balance', ...jumbled, '2026-01-04,CAFE,-5.00,45.00');
    expect(read(three, 'cash').asked).toEqual(['sign unproven: 2 of 3']);
    // A run of rows on one day can be in any order, whatever the days of the others are.
    const torn = file(
      ...['Date,Name,Amount,Balance', '2026-01-03,A,-20.00,80.00', '2026-01-03,B,-20.00,60.00'],
      '2026-01-02,CAFE,-30.00,',
    );
    expect(signOf(read(torn, 'cash'))).toEqual(['sign unproven: 2 of 3']);
  });
});

describe('a row that the balance did not check', () => {
  const columns = [
    'Date,Description,Status,Debit,Credit,Balance',
    '2026-01-01,PAY,Posted,,90.00,90.00',
  ];

  it('is a question when it is a number alone, whatever the others say', () => {
    const rows = ['2026-01-02,A,Posted,-20.00,80.00', '2026-01-03,B,Posted,-30.00,50.00'];
    const more = ['2026-01-04,CAFE,Posted,12.00,62.00', '2026-01-05,DELI,Posted,-2.00,60.00'];
    const text = (...last: string[]) =>
      file('Date,Description,Status,Amount,Balance', ...rows, ...more, ...last);
    expect(read(text(), 'cash').asked).toEqual(['sign unproven: 2 of 1']);
    // Banks leave the sign out of what is not posted yet.
    expect(read(text('2026-01-06,HOLD,Pending,45.00,'), 'cash')).toMatchObject({
      asked: ['sign unproven: 2, 6 of 2'],
    });
    expect(read(text('2026-01-06,HOLD,Pending,-45.00,'), 'cash').asked).toEqual([
      'sign unproven: 2 of 2',
    ]);
    expect(read(text('2026-01-06,DELI,Posted,45.00,'), 'cash').asked).toEqual([
      'sign unproven: 2, 6 of 2',
    ]);
  });

  it('is proven by one that is written in the same way, in a column or with a word for it', () => {
    const rows = [
      ...['2026-01-02,A,Posted,20.00,,70.00', '2026-01-03,B,Posted,,5.00,75.00'],
      '2026-01-04,HOLD,Pending,45.00,,',
    ];
    expect(read(file(...columns, ...rows), 'cash')).toMatchObject({
      ...{ amounts: [9000, -2000, 500, -4500], asked: [] },
    });
    // Not when it has a minus that no other has.
    const minus = rows.map((row) => row.replace(',45.00', ',-45.00'));
    expect(read(file(...columns, ...minus), 'cash').asked).toEqual(['sign contradicted: 5 of 1']);
    const typed = file(
      ...['Date,Description,Type,Amount,Balance', '2026-01-01,PAY,Credit,90.00,90.00'],
      ...['2026-01-02,A,Debit,20.00,70.00', '2026-01-03,B,Credit,5.00,75.00'],
      '2026-01-04,CAFE,Debit,45.00,',
    );
    expect(read(typed, 'cash')).toMatchObject({ amounts: [9000, -2000, 500, -4500], asked: [] });
  });

  it('is not proven by a word that is the same in every row', () => {
    const text = file(
      ...['Date,Description,Type,Amount,Balance', '2026-01-01,PAY,Debit,90.00,90.00'],
      ...['2026-01-02,A,Debit,20.00,70.00', '2026-01-03,B,Debit,5.00,65.00'],
    );
    expect(read(text, 'cash').asked).toEqual(['sign unproven: 2 of 1']);
    // Nor by one that only the text of the bank has.
    const paid = file(
      ...['Date,Description,Amount,Balance', '2026-01-01,DEPOSIT,90.00,90.00'],
      ...['2026-01-02,DEBIT,-20.00,70.00', '2026-01-03,DEPOSIT,5.00,75.00'],
    );
    expect(read(paid, 'cash').asked).toEqual(['sign unproven: 2 of 1']);
    // Nor by one of which nobody knows what it says.
    const kinds = file(
      ...['Date,Description,Kind,Amount,Balance', '2026-01-01,A,Return,90.00,90.00'],
      ...['2026-01-02,B,Levy,-20.00,70.00', '2026-01-03,CAFE,Gift,5.00,75.00'],
      '2026-01-04,DELI,Gift,6.00,',
    );
    expect(read(kinds, 'cash').asked).toEqual(['sign unproven: 2, 5 of 2']);
  });

  it('does not move the balance while it is pending', () => {
    const rows = [
      ...['2026-01-02,A,Posted,20.00,,70.00', '2026-01-03,B,Posted,,5.00,75.00'],
      '2026-01-04,HOLD,Pending,45.00,,75.00',
    ];
    expect(read(file(...columns, ...rows), 'cash')).toMatchObject({
      ...{ asked: [], balances: [{ date: '2026-01-03', balance: 7500 }] },
    });
  });

  it('is proven by a mark that says the direction', () => {
    const text = file(
      ...['Date,Description,Amount,Balance', '2026-01-01,A,90.00 DR,-90.00'],
      ...['2026-01-02,B,20.00 DR,-110.00', '2026-01-03,PAYMENT,5.00 CR,'],
    );
    expect(read(text, 'cash').asked).toEqual(['sign unproven: 4 of 1']);
    expect(read(text.replace('5.00 CR', '5.00 DR'), 'cash').asked).toEqual([]);
  });

  it('says nothing about a row in another account', () => {
    const rows = [
      ...['2026-01-01,00-1,PAY,,90.00,90.00', '2026-01-02,00-1,A,20.00,,70.00'],
      ...['2026-01-03,00-1,B,,5.00,75.00', '2026-01-02,00-2,CAFE,20.00,,'],
      '2026-01-03,00-2,DELI,,30.00,',
    ];
    const text = file('Date,Account Number,Description,Debit,Credit,Balance', ...rows);
    expect(read(text, 'cash').asked).toEqual(['sign unproven: 5, 6 of 2 in 00-2']);
    // Each account goes by its own kind, and what is owed proves nothing.
    const kinds = ({ accountKey }: { accountKey: string }) =>
      accountKey === '00-1' ? 'credit' : 'cash';
    expect(read(text, kinds).asked).toEqual([
      ...['sign unproven: 2, 3 of 3 in 00-1', 'sign unproven: 5, 6 of 2 in 00-2'],
    ]);
    const others = ({ accountKey }: { accountKey: string }) =>
      accountKey === '00-1' ? 'cash' : 'credit';
    expect(read(text, others).asked).toEqual(['sign unproven: 5, 6 of 2 in 00-2']);
    // A balance that fails in one account is not to be trusted in the other.
    const failing = text
      .replace('CAFE,20.00,,', 'CAFE,20.00,,1.00')
      .replace('30.00,', '30.00,2.00');
    expect(read(failing, 'cash')).toMatchObject({
      balanceDisagrees: true,
      asked: ['sign unproven: 2, 3 of 3 in 00-1', 'sign contradicted: 6 of 2 in 00-2'],
    });
  });
});

describe('the sign is a question', () => {
  it('without a balance, whatever the share of rows with a minus', () => {
    const rows = ['2026-01-02,A,-5.00', '2026-01-03,B,-7.00', '2026-01-04,CAFE,9.00'];
    for (const kind of ['cash', 'credit', 'loan', undefined] as const) {
      const text = file('Date,Name,Amount', ...rows);
      expect(read(text, kind).asked, kind).toEqual(['sign unproven: 2, 4 of 3']);
      expect(signOf(read(file('Date,Name,Amount', ...rows.slice(0, 2)), kind))).toHaveLength(1);
    }
  });

  it('with purchases without a minus proposed as money out on a card', () => {
    const rows = ['2026-01-02,CAFE,5.00', '2026-01-03,GROCER,7.00', '2026-01-04,PAYMENT,-12.00'];
    const text = file('Date,Description,Amount', ...rows);
    expect(read(text, 'credit').amounts).toEqual([-500, -700, 1200]);
    expect(read(text, 'cash').amounts).toEqual([500, 700, -1200]);
  });

  it('for a type column with one direction word in the whole file', () => {
    const rows = ['2026-01-02,A,-20.00,Credit', '2026-01-03,B,-30.00,Credit'];
    for (const header of ['Account Type', 'Payment Method', 'Type']) {
      const read1 = read(file(`Date,Description,Amount,${header}`, ...rows), 'cash');
      expect(read1.amounts, header).toEqual([-2000, -3000]);
      expect(signOf(read1), header).toHaveLength(1);
    }
    const deposits = rows.map((row) => row.replace(',-', ',').replace('Credit', 'Debit'));
    const paid = read(file('Date,Description,Amount,Payment Method', ...deposits), 'cash');
    expect(paid).toMatchObject({ amounts: [2000, 3000], asked: ['sign unproven: 2 of 2'] });
  });

  it('for type words that contradict the signs', () => {
    const rows = ['2026-01-02,A,Debit,-5.00', '2026-01-03,B,Debit,-7.00'];
    const text = file('Date,Description,Type,Amount', ...rows, '2026-01-04,CAFE,Credit,-7.00');
    expect(read(text, 'cash').asked).toEqual(['sign contradicted: 4 of 3']);
    // Words and signs that say the same are still only a guess.
    const agreed = text.replace('Credit,-7.00', 'Credit,7.00');
    expect(read(agreed, 'cash')).toMatchObject({
      ...{ amounts: [-500, -700, 700], asked: ['sign unproven: 2, 4 of 3'] },
    });
  });

  it('for type words of which few are known, which are a question of their own', () => {
    const text = file(
      ...['Date,Description,Type,Amount', '2026-01-02,A,Debit,5.00', '2026-01-03,B,Credit,7.00'],
      ...['2026-01-04,CAFE,Levy,8.00', '2026-01-05,DELI,Levy,9.00', '2026-01-06,E,Etransfer,9.00'],
    );
    expect(read(text, 'cash')).toMatchObject({
      ...{ amounts: [-500, 700, null, null, null] },
      asked: ['words unproven: 4, 5 of 3', 'sign unproven: 2, 3 of 2'],
    });
    // Also a word that comes late in a long file.
    const rows = Array.from({ length: 350 }, (_, i) => `2026-01-02,SHOP ${i},Debit,5.00`);
    const long = file(
      ...['Date,Description,Type,Amount', '2026-01-01,PAY,Credit,9.00', ...rows],
      '2026-01-03,FEE,Charge,9.00',
    );
    expect(read(long, 'cash').asked[0]).toBe('words unproven: 353 of 1');
  });

  it('for the oldest row, when amounts have no minus', () => {
    const text = file(
      ...['Date,Description,Amount,Balance', '2026-01-02,OPENING DEPOSIT,1000.00,1000.00'],
      ...['2026-01-03,A,20.00,980.00', '2026-01-04,B,30.00,950.00'],
    );
    expect(read(text, 'cash')).toMatchObject({
      ...{ amounts: [-100_000, -2000, -3000], asked: ['sign unproven: 2 of 1'] },
    });
    // A single refund does not show that the bank writes money in with a minus.
    const refunded = text.replace('2026-01-04,B,30.00,950.00', '2026-01-04,A,-20.00,1000.00');
    expect(read(refunded, 'cash').asked).toEqual(['sign unproven: 2 of 1']);
    const newestFirst = file(
      ...text.trim().split('\n').toSpliced(1, 3),
      ...text.trim().split('\n').slice(1).reverse(),
    );
    expect(read(newestFirst, 'cash').asked).toEqual(['sign unproven: 4 of 1']);
  });

  it('for names that say the opposite of what the balance does', () => {
    const rows = [
      '2026-01-02,A,5.00,,105.00',
      '2026-01-03,B,3.00,,108.00',
      '2026-01-04,CAFE,,9.00,',
    ];
    const { mapping } = detectCsv(file('Date,Description,Debit,Credit,Balance', ...rows), today);
    const amount = { kind: 'debitCredit', debit: 3, credit: 2 } as const;
    const table = readTable(file('Date,Description,Debit,Credit,Balance', ...rows), ',');
    const { questions } = examine(table, { ...mapping, amount }, today, 'cash');
    // The checked rows prove what they are, and the last one is not proven by a column "Credit".
    expect(questions).toMatchObject([{ about: 'sign', reason: 'contradicted', rows: 2 }]);
  });

  it('for the oldest row, when no other one uses its column or its word', () => {
    const columns = file(
      ...['Date,Description,Debit,Credit,Balance', '2026-01-02,A,,9.00,100.00'],
      ...['2026-01-03,B,20.00,,80.00', '2026-01-04,CAFE,30.00,,50.00'],
    );
    expect(read(columns, 'cash').asked).toEqual(['sign unproven: 2 of 1']);
    const typed = file(
      ...['Date,Description,Type,Amount,Balance', '2026-01-02,A,Deposit,-9.00,100.00'],
      ...['2026-01-03,B,Levy,-20.00,80.00', '2026-01-04,CAFE,Levy,-30.00,50.00'],
    );
    expect(signOf(read(typed, 'cash'))).toHaveLength(1);
    // Also in a column that is not known to be one with types.
    const other = typed.replace('Type', 'Way').replace('Deposit', 'Bonus').replace('Levy', 'Debit');
    expect(read(other.replace('Levy', 'Debit'), 'cash').asked).toEqual(['sign unproven: 2 of 1']);
  });

  it('for named columns with a balance that does not follow', () => {
    const text = file(
      ...['Date,Description,Debit,Credit,Balance', '2026-01-02,A,5.00,,3.00'],
      ...['2026-01-03,B,,7.00,90.00', '2026-01-04,CAFE,1.00,,89.00'],
    );
    expect(read(text, 'cash')).toMatchObject({
      ...{ balanceDisagrees: true, balances: [], asked: ['sign contradicted: 3 of 3'] },
    });
    expect(read(text, 'credit').asked).toEqual(['sign contradicted: 3 of 3']);
  });

  it('for named columns with a balance that says the opposite', () => {
    const rows = ['2026-01-05,PAYROLL,50.00,,150.00', '2026-01-16,GROCER,,12.00,138.00'];
    const text = file('Date,Description,Debit,Credit,Balance', ...rows);
    expect(read(text, 'cash').asked).toEqual(['sign contradicted: 2, 3 of 2']);
    // What is owed on a card goes up with money out, and what is left goes down.
    expect(read(text, 'credit').asked).toEqual(['sign unproven: 2, 3 of 2']);
  });

  it.each(['Debit', 'Credit'])('for a single column "%s" that holds minus signs', (name) => {
    const rows = ['2026-01-02,A,5.00', '2026-01-03,B,7.00', '2026-01-04,CAFE,-7.00'];
    const text = file(`Date,Description,${name}`, ...rows);
    const way = name === 'Debit' ? -1 : 1;
    expect(read(text, 'cash')).toMatchObject({
      ...{ amounts: [way * 500, way * 700, way * -700] },
      asked: ['sign unproven: 2 of 2', 'sign reversal: 4 of 1'],
    });
    const torn = file(`Date,Description,${name}`, ...rows.slice(1));
    expect(read(torn, 'cash').asked).toEqual([`sign contradicted: 3 of 2`]);
  });

  it('for a column per currency', () => {
    const text = file('Date,Description,CAD$,USD$', '2026-01-02,A,5.00,', '2026-01-03,B,,-7.00');
    expect(read(text, 'cash').asked).toEqual(['sign unproven: 2 of 1', 'sign unproven: 3 of 1']);
  });

  it('for a reversal, apart from the column it is in', () => {
    const rows = ['2026-01-02,A,50.00,', '2026-01-03,B,20.00,', '2026-01-04,A REFUND,-50.00,'];
    const columns = read(file('Date,Description,Debit,Credit', ...rows), 'cash');
    const asked = ['sign unproven: 2 of 2', 'sign reversal: 4 of 1'];
    expect(columns).toMatchObject({ amounts: [-5000, -2000, 5000], asked });
    const typed = rows.map((row) => row.replace(/([\d.-]+),$/, 'Debit,$1'));
    const text = file('Date,Description,Type,Amount', ...typed, '2026-01-05,CAFE,Credit,90.00');
    expect(read(text, 'cash')).toMatchObject({ amounts: [-5000, -2000, 5000, 9000] });
    expect(read(text, 'cash').asked[1]).toBe('sign reversal: 4 of 1');
  });

  it('for pending rows, when no other row is written like them', () => {
    const text = file(
      ...['Date,Description,Status,Debit,Credit,Balance', '2026-01-02,A,Posted,5.00,,95.00'],
      ...['2026-01-03,B,Posted,7.00,,88.00', '2026-01-04,CAFE,Pending,,9.00,'],
    );
    expect(read(text, 'cash').asked).toEqual(['sign unproven: 4 of 1']);
  });
});

describe('marks and brackets', () => {
  it('say the direction themselves, and the other amounts are the opposite', () => {
    const rows = ['2026-01-02,A,5.00', '2026-01-03,B,7.00', '2026-01-04,PAYMENT,40.00 CR'];
    const { amounts, mapping, asked } = read(file('Date,Name,Amount', ...rows), 'cash');
    expect(amounts).toEqual([-500, -700, 4000]);
    expect(asked).toEqual(['sign unproven: 2, 4 of 3']);
    // The same way of reading holds for a month with payments only.
    const paid = readTable(file('Date,Name,Amount', '2026-02-04,PAYMENT,40.00 CR'), ',');
    expect(parseCsv(paid, mapping).rows).toMatchObject([{ amount: 4000 }]);
    const both = file('Date,Name,Amount', '2026-01-02,A,5.00 DR', '2026-01-03,B,(7.00)');
    expect(read(both, 'cash').amounts).toEqual([-500, -700]);
  });
});

describe('the column with the money is a question', () => {
  it('when several could be it', () => {
    const text = file(
      ...['When,What,Fee,Way,Size', '2026-01-02,A,1.00,Debit,20.00'],
      '2026-01-03,B,1.00,Credit,30.00',
    );
    expect(read(text, 'cash').asked).toContain('amount several: 2, 3 of 2');
    // Also next to a column that is called the amount, and when it is only filled far down.
    const rows = Array.from(
      { length: 400 },
      (_, i) => `2026-01-02,A,-20.00,${i === 399 ? 1.5 : ''}`,
    );
    expect(read(file('Date,Name,Amount,Fee', ...rows), 'cash').asked).toContain(
      'amount several: 401 of 400',
    );
    const foreign = file('Date,Name,Original amount,Size', '2026-01-02,A,-27.20,-20');
    expect(read(foreign, 'cash').asked).toContain('amount several: 2 of 1');
  });

  it('unless the balance moves by it', () => {
    const text = file(
      ...['When,What,Fee,Size,Balance', '2026-01-02,A,1.00,-20.00,80.00'],
      ...['2026-01-03,B,1.00,-30.00,50.00', '2026-01-04,CAFE,1.00,10.00,60.00'],
    );
    expect(read(text, 'cash')).toMatchObject({
      ...{ amounts: [-2000, -3000, 1000], asked: ['sign unproven: 2 of 1'] },
    });
  });

  it('whatever the other column is called, and without cents in it', () => {
    const rows = (one: string, other: string) =>
      file(`Date,Description,${one},${other}`, '2026-01-02,A,-100,-135', '2026-01-03,B,-20,-27');
    for (const [one, other] of [
      ...[
        ['Amount USD', 'CAD equivalent'],
        ['Amount', 'Total'],
        ['Amount', 'Balance change'],
      ],
      ...[
        ['Amount', 'Balance due'],
        ['Withdrawals', 'Notes'],
        ['Amount', 'Tax'],
      ],
    ] as const) {
      const { asked, amounts } = read(rows(one, other), 'cash');
      expect(
        amounts.map((amount) => Math.abs(amount ?? 0)),
        other,
      ).toEqual([10_000, 2000]);
      expect(asked, other).toContain('amount several: 2, 3 of 2');
    }
    // A balance and the number of a cheque are no money that moved.
    for (const other of ['Opening balance', 'Solde avant', 'Cheque number', 'Reference']) {
      const text = rows('Amount', other).replaceAll('-135', '135').replaceAll('-27', '27');
      expect(read(text, 'cash').asked, other).toEqual(['sign unproven: 2 of 2']);
    }
    // Unless such a number has cents.
    const cents = rows('Amount', 'Reference').replace('-135', '-135.00');
    expect(read(cents, 'cash').asked).toContain('amount several: 2, 3 of 2');
    const mixed = rows('Amount', 'Fee').replace('-27', '');
    expect(read(mixed, 'cash').asked).toContain('amount several: 2 of 2');
  });

  it('for a row of another width, or one with nothing in the column', () => {
    const rows = ['2026-01-02,A,-20.00,80.00,', '2026-01-03,B,-30.00,50.00,'];
    const text = (last: string) => file('Date,Description,Amount,Balance,Fee', ...rows, last);
    // The name is missing, and what follows moved to the left.
    // That is no reason to ask about the column, whose answer would go for the next file too.
    const moved = read(text('2026-01-04,40,10'), 'cash').asked;
    expect(moved).toContain('amount contradicted: 4 of 1');
    expect(moved.join()).not.toContain('amount several');
    expect(read(text('2026-01-04,CAFE,0.00,,1.50'), 'cash').asked).toContain(
      'amount several: 4 of 1',
    );
    expect(read(text('2026-01-04,CAFE,-1.00,49.00,1.50'), 'cash').asked).toHaveLength(1);
  });

  it('but not for days without dashes, or for a payee that is a number', () => {
    const text = file(
      ...['Transaction Date,Posted Date,Description,Amount', '20260101,20260102,407,-5.00'],
      ...['20260103,20260103,PUFFIN,-6.00', '20260104,20260104,OTTER,-7.00'],
    );
    expect(read(text, 'cash').asked).toEqual(['sign unproven: 2 of 3']);
  });

  it('when the balance is the one that is called an amount', () => {
    const rows = ['2026-01-02,A,-20.00,80.00', '2026-01-03,B,-30.00,50.00'];
    const text = file('Date,Description,Balance change,Amount', ...rows);
    expect(read(text, 'cash').asked).toContain('amount several: 2, 3 of 2');
  });

  it('when a zero stands beside the only other number', () => {
    for (const rows of [
      ['2026-01-02,A,0.00,3539.85'],
      ['2026-01-02,A,0.00,3539.85', '2026-01-03,B,12.00,'],
    ]) {
      expect(read(file(...rows), 'cash').asked[0]).toMatch(/^amount several: 2?1?/);
    }
    // Two columns are only a pair when a balance goes with both, and not with one of them.
    const header = 'Date,Name,Left,Came,Balance';
    const both = [
      '2026-01-02,A,5.00,,95.00',
      '2026-01-03,B,3.00,,92.00',
      '2026-01-04,A,,7.00,99.00',
    ];
    expect(read(file(header, ...both), 'cash').asked).toEqual(['sign unproven: 2 of 1'].slice(1));
    const single = [...both.slice(0, 2), '2026-01-04,CAFE,,7.00,'];
    expect(read(file(header, ...single), 'cash').asked).toContain('amount several: 4 of 1');
  });

  it('when both of two currencies are filled', () => {
    const rows = ['2026-01-02,A,20.00,15.00', '2026-01-03,B,30.00,22.50', '2026-01-04,CAFE,,9.00'];
    const text = file('Date,Description,CAD,USD', ...rows);
    expect(read(text, 'cash').asked).toEqual([
      ...['rows unread: 4 of 1', 'amount several: 2, 3 of 2', 'sign unproven: 2 of 2'],
    ]);
    // In one row of many it is that row that cannot be read.
    const most = ['2026-01-05,DELI,5.00,', '2026-01-06,E,6.00,', '2026-01-07,F,7.00,'];
    expect(read(file('Date,Description,CAD,USD', rows[0] ?? '', ...most), 'cash')).toMatchObject({
      ...{ amounts: [null, 500, 600, 700], mapping: { amount: { kind: 'perCurrency' } } },
      asked: ['rows unread: 2 of 1', 'sign unproven: 3 of 3'],
    });
    const three = file('Date,Name,Amount (USD),CAD$,USD$', '2026-01-02,A,14.80,20.00,');
    expect(read(three, 'cash')).toMatchObject({
      ...{ mapping: { amount: { columns: { CAD: 3, USD: 4 } } }, amounts: [2000] },
      asked: ['amount several: 2 of 1', 'sign unproven: 2 of 1'],
    });
  });

  it('when the balance was chosen for both', () => {
    const text = file('Date,Name,Balance', '2026-01-02,A,0.00', '2026-01-03,B,5.00');
    const mapping = detectCsv(text, today).mapping;
    const both = { ...mapping, amount: { kind: 'signed', column: 2 }, balance: 2 } as const;
    const { questions } = examine(readTable(text, ','), both, today, 'cash');
    expect(questions).toMatchObject([
      { about: 'amount', reason: 'several', rows: 2 },
      { about: 'sign', reason: 'unproven', rows: 1 },
    ]);
  });

  it('when a column was chosen that holds days or numbers of cheques', () => {
    const text = file('Date,Name,Cheque,Amount', '20260102,A,17,-5.00', '20260103,B,18,-6.00');
    const { mapping } = detectCsv(text, today);
    for (const column of [0, 2]) {
      const amount = { kind: 'signed', column } as const;
      const { questions } = examine(readTable(text, ','), { ...mapping, amount }, today, 'cash');
      expect(questions, `${column}`).toContainEqual(
        expect.objectContaining({ about: 'amount', reason: 'contradicted', rows: 2 }),
      );
    }
  });

  it('when none is found', () => {
    const { mapping, asked } = read(file('When,What,Size', '2026-01-02,A,much', '2026-01-04,B,1'));
    expect(mapping.amount).toBeNull();
    expect(asked).toEqual(['amount missing: 2, 3 of 2']);
  });
});

describe('dates and decimals', () => {
  it('asks which date counts, unless one is called the posted one', () => {
    const rows = ['2026-01-02,2026-01-01,A,-5.00', '2026-01-03,2026-01-03,B,-5.00'];
    const text = (names: string) => file(`${names},Name,Amount`, ...rows);
    expect(read(text('Date,Value Date')).asked).toContain('date several: 2 of 1');
    const posted = read(text('Transaction Date,Posting Date'));
    expect(posted.mapping.date).toBe(1);
    expect(posted.asked).toEqual(['sign unproven: 2 of 2']);
  });

  it('asks when two columns are called the posted date', () => {
    const rows = ['2026-01-02,2026-01-01,A,-5.00', '2026-01-03,2026-01-03,B,-5.00'];
    for (const names of ['Posted Date,Posting Date', 'Date posted,Date comptable']) {
      const { asked } = read(file(`${names},Name,Amount`, ...rows));
      expect(asked, names).toContain('date several: 2 of 1');
    }
    // The same day with a time is the same day.
    const timed = rows.map((row) => row.replace(/,(\S+?),/, ',2026-01-02 14:05,'));
    const same = file('Date,Value Date,Name,Amount', timed[0] ?? '');
    expect(read(same).asked).toEqual(['sign unproven: 2 of 1']);
  });

  it('asks for the order of day and month, with a row that differs', () => {
    const text = file('Date,Name,Amount', '05/05/2026,A,-1.00', '01/02/2026,B,-1.00');
    expect(read(text).asked[0]).toBe('dateOrder unproven: 3 of 1');
    // Dates that need different orders do not settle it either.
    const torn = file('Date,Name,Amount', '13/05/2026,A,-1.00', '05/13/2026,B,-1.00');
    expect(read(torn).asked[0]).toMatch('dateOrder unproven');
    // Neither does one row with a day among many that have none.
    const moved = ['Date,Name,Fee,Amount', '3/8/2024,A,,5', '61,3/6/2024,B,7', '97,3/6/2024,C,8'];
    const table = readTable(file(...moved), ',');
    const mapping = simpleMapping({ dateOrder: 'MDY', amount: { kind: 'signed', column: 3 } });
    expect(examine(table, mapping, today).questions).toContainEqual({
      ...{ about: 'dateOrder', reason: 'unproven', lines: [2], rows: 1 },
    });
  });

  it('asks whether "1.000" is one or a thousand', () => {
    const text = file('Date;Name;Amount', '2026-01-02;A;-1.000', '2026-01-03;B;-20');
    expect(read(text).asked[0]).toBe('decimal unproven: 2 of 1');
    expect(read(text.replace('-20', '-20,50')).amounts).toEqual([-100_000, -2050]);
    // One of them settles it, and the other mark would read the first one as a thousandth of it.
    const settled = text.replace('-20', '-20,50');
    const { mapping } = detectCsv(settled, today);
    const turned = { ...mapping, decimal: '.' } as const;
    expect(examine(readTable(settled, ';'), turned, today).questions).toContainEqual(
      expect.objectContaining({ about: 'decimal', reason: 'contradicted', lines: [2, 3] }),
    );
  });
});

describe('finding the rows', () => {
  it('does not count lines with one cell when it looks for the delimiter', () => {
    const titles = ['Statement', 'Account of the owner', 'All of January'];
    const text = file(...titles, 'Date;Name;Amount', '2026-01-02;A;-5.00');
    expect(read(text)).toMatchObject({ mapping: { delimiter: ';', skipRows: 3 }, amounts: [-500] });
    const commas = file('Statement, January', 'All, really', '2026-01-02;A;-5,00;1,00');
    expect(read(commas).mapping).toMatchObject({ delimiter: ';', decimal: ',' });
  });

  it('counts a first row that has a word for its date', () => {
    const rows = ['Pending,A,-5.00,1.00', '2026-01-02,B,-6.00,7.00'];
    expect(read(file(...rows))).toMatchObject({ mapping: { skipRows: 0 }, linesLeftOut: 1 });
    expect(read(file('A remark', ...rows))).toMatchObject({
      ...{ mapping: { skipRows: 1 }, linesLeftOut: 1 },
    });
  });

  it('does not take a first row that cannot be read for the names of the columns', () => {
    const rows = [
      ...['2026-01-02,PAYROLL,tbd,,', '2026-01-03,PAYROLL,50.00,,150.00'],
      ...['2026-01-04,GROCER,,12.00,138.00', '2026-01-05,GROCER,,1.00,137.00'],
      '2026-01-05,GROCER,3.00,,140.00',
    ];
    const text = file('Date,Description,Credit,Debit,Balance', ...rows);
    const amounts = [null, 5000, -1200, -100, 300];
    expect(read(text, 'cash')).toMatchObject({
      ...{ amounts, asked: ['rows unread: 2 of 1'], linesLeftOut: 0 },
      mapping: { hasHeader: true, skipRows: 0 },
    });
    // Without names, and with a date that does not exist.
    expect(read(file(...rows), 'cash').amounts).toEqual(amounts);
    expect(read(text.replace('2026-01-02', '2026-02-30'), 'cash')).toMatchObject({
      ...{ amounts, mapping: { hasHeader: true, skipRows: 0 } },
    });
  });

  it.each(['-', '\u2014', '0.00'])('reads "%s" in the other column as nothing', (filler) => {
    const text = file(
      ...['Date,Description,Debit,Credit,Balance', `2026-01-02,A,5.00,${filler},105.00`],
      ...[`2026-01-03,B,${filler},7.00,112.00`, `2026-01-04,CAFE,3.00,${filler},109.00`],
      `2026-01-05,DELI,${filler},1.00,110.00`,
    );
    expect(read(text, 'cash')).toMatchObject({
      ...{ amounts: [-500, 700, -300, 100], asked: [], balances: [{ balance: 11_000 }] },
    });
  });
});

describe('a mapping that somebody changed', () => {
  const text = file(
    ...['Date,Name,Type,Amount,Balance', '2026-01-02,A,Debit,-5.00,95.00'],
    ...['2026-01-03,B,Credit,7.00,102.00', '2026-01-04,CAFE,Debit,-2.00,100.00'],
  );
  const { mapping } = detectCsv(text, today, 'cash');
  const ask = (change: Partial<CsvMapping>) =>
    examine(readTable(text, ','), { ...mapping, ...change }, today, 'cash').questions.map(
      ({ about, reason }) => `${about} ${reason}`,
    );

  it('is held to the same rules', () => {
    expect(ask({})).toEqual([]);
    expect(ask({ negate: true })).toEqual(['sign contradicted']);
    expect(ask({ balance: null })).toEqual(['sign unproven']);
    expect(ask({ amount: null })).toEqual(['amount missing']);
    expect(ask({ dateOrder: 'DMY' })).toEqual([
      ...['dateOrder contradicted', 'rows unread', 'sign unproven'],
    ]);
    const typed = { kind: 'typed', column: 3, type: 2 } as const;
    expect(ask({ amount: { ...typed, out: ['Debit'], in: [] } })).toContain('words unproven');
    expect(ask({ amount: { ...typed, out: ['Credit'], in: ['Debit'] } })).toContain(
      'sign contradicted',
    );
    // Days written without dashes can be read as amounts.
    const compact = readTable(text.replaceAll(/(\d{4})-(\d\d)-(\d\d)/g, '$1$2$3'), ',');
    const amount = { kind: 'debitCredit', debit: 0, credit: 3 } as const;
    const { questions } = examine(compact, { ...mapping, amount }, today, 'cash');
    expect(questions).toContainEqual(
      expect.objectContaining({ about: 'amount', reason: 'contradicted' }),
    );
  });
});

describe('a column without a name for a balance', () => {
  // Nothing in it is proof, and the more often it goes with the amounts the better the proposal.
  const rows = [
    ...['2026-01-02,A,20.00,480.00', '2026-01-03,B,30.00,450.00', '2026-01-04,CAFE,5.00,445.00'],
    '2026-01-05,DELI,7.00,438.00',
  ];

  it('is proposed when it goes with one column three times', () => {
    expect(read(file(...rows), 'cash')).toMatchObject({
      ...{ mapping: { balance: 3, negate: true }, amounts: [-2000, -3000, -500, -700] },
      asked: ['amount several: 1, 2 of 4', 'sign unproven: 1 of 4'],
    });
    // Twice can be chance.
    expect(read(file(...rows.slice(0, 3)), 'cash').mapping.balance).toBeNull();
  });

  it('is proposed when it goes with two columns even once', () => {
    const pair = ['2026-01-02,A,20.00,,480.00', '2026-01-03,B,,30.00,510.00'];
    expect(read(file(...pair), 'cash')).toMatchObject({
      mapping: { balance: 4, amount: { kind: 'debitCredit', debit: 2, credit: 3 } },
      asked: ['amount several: 1, 2 of 2', 'sign unproven: 1, 2 of 2'],
    });
  });
});

describe('two readings that the balance cannot tell apart', () => {
  const several = ({ asked }: { asked: string[] }) =>
    asked.filter((one) => one.startsWith('amount'));
  const abroad = [
    ...['2026-03-13,HOTEL NEW YORK,-100.00,-135.00,865.00', '2026-03-14,CAFE,-20.00,-20.00,845.00'],
    '2026-03-15,DELI,-5.00,-5.00,840.00',
  ];
  const names = 'Date,Description,Foreign Amount,Billed,Balance';

  it('are a question about each row that it does not check and where they differ', () => {
    for (const rows of [abroad, abroad.toReversed()]) {
      const line = rows === abroad ? 2 : 4;
      expect(several(read(file(names, ...rows), 'cash'))).toEqual([`amount several: ${line} of 1`]);
    }
    const fee = ['2026-03-13,HOTEL,-100.00,-101.50,898.50', '2026-03-14,CAFE,-20.00,-20.00,878.50'];
    const total = file('Date,Description,Amount,Total,Balance', ...fee);
    expect(several(read(total, 'cash'))).toEqual(['amount several: 2 of 1']);
    // Also when the other one has nothing there, or something that cannot be read.
    for (const cell of ['', 'tbd']) {
      const text = file(names, ...abroad).replace('-135.00', cell);
      expect(several(read(text, 'cash')), cell).toEqual(['amount several: 2 of 1']);
    }
  });

  it('are one for a row that is still pending', () => {
    const rows = [
      ...[
        '2026-03-13,HOTEL,-10.00,-10.00,990.00,Posted',
        '2026-03-14,CAFE,-20.00,-20.00,970.00,Posted',
      ],
      '2026-03-15,DELI,-5.00,-6.75,,Pending',
    ];
    const text = file('Date,Description,Foreign Amount,Billed,Balance,Status', ...rows);
    expect(several(read(text, 'cash'))).toEqual(['amount several: 4 of 1']);
  });

  it('can be a single column and two of which each row fills one', () => {
    const rows = [
      ...['2026-03-13,HOTEL,100.00,,-135.00,865.00', '2026-03-14,CAFE,20.00,,-20.00,845.00'],
      ...['2026-03-15,PAY,,50.00,50.00,895.00', '2026-03-16,CAFE,5.00,,-5.00,890.00'],
    ];
    const text = file('Date,Description,Withdrawals,Deposits,Billed,Balance', ...rows);
    expect(read(text, 'cash').asked).toEqual(['amount several: 2 of 1']);
    // The other way round, with the single one as what was detected.
    const single = file('Date,Description,Spent,Received,Amount,Balance', ...rows);
    expect(read(single, 'cash').mapping.amount).toEqual({ kind: 'signed', column: 4 });
    expect(several(read(single, 'cash'))).toEqual(['amount several: 2 of 1']);
  });

  it('are one where the column with a telling name has nothing to compare with', () => {
    const text = file(names.replace('Foreign ', ''), ...abroad).replace('-135.00', '');
    expect(several(read(text, 'cash'))).toEqual(['amount several: 2 of 1']);
  });

  it('are two columns only if no row fills both', () => {
    const rows = [
      ...['2026-03-13,HOTEL,-30.00,-10.00,-20.00,970.00', '2026-03-14,CAFE,-20.00,-20.00,,950.00'],
      ...['2026-03-15,DELI,-5.00,,-5.00,945.00', '2026-03-16,INN,-7.00,-7.00,,938.00'],
    ];
    const text = file('Date,Description,Amount,By card,In cash,Balance', ...rows);
    expect(several(read(text, 'cash'))).toEqual([]);
  });

  it('are taken for granted when there are too many columns to compare', () => {
    // Each of fourteen fills one row, so no two of them make a reading.
    const cells = (at: number) => Array.from({ length: 14 }, (_, i) => (i === at ? '-5.00' : ''));
    const rows = Array.from({ length: 16 }, (_, i) => {
      const day = `2026-03-${10 + i}`;
      return [day, 'SHOP', '-5.00', ...cells(i - 1), `${1000 - 5 * i}.00`].join(',');
    });
    const heads = cells(-1).map((_, i) => `Part ${i}`);
    const text = file(['Date,Description,Amount', ...heads, 'Balance'].join(','), ...rows);
    expect(several(read(text, 'cash'))).toEqual(['amount several: 2 of 1']);
  });

  it('are two as well when the other one cannot be read where they could be compared', () => {
    const rows = [
      abroad[0] ?? '',
      '2026-03-14,CAFE,-20.00,n.a.,845.00',
      '2026-03-15,DELI,-5.00,n.a.,840.00',
    ];
    expect(several(read(file(names, ...rows), 'cash'))).toEqual(['amount several: 2 of 1']);
  });

  it('are none when a row that it does check, or every row, tells them apart', () => {
    const other = names.replace('Foreign Amount', 'Amount');
    expect(several(read(file(other, ...abroad), 'cash'))).toEqual(['amount several: 2 of 1']);
    const told = file(other, ...abroad, '2026-03-16,INN,-10.00,-13.50,830.00');
    expect(several(read(told, 'cash'))).toEqual([]);
    const same = file(names, ...abroad).replace('-100.00', '-135.00');
    expect(several(read(same, 'cash'))).toEqual([]);
  });
});

it('asks which column has the days when most in one of them do not exist', () => {
  const rows = [
    '20240230,A,20240223,-5.00',
    '20240230,B,20240224,-6.00',
    '20240301,C,20240301,-7.00',
  ];
  const text = file('Posted Date,Description,Value Date,Amount', ...rows);
  expect(read(text, 'cash').asked).toContainEqual(expect.stringMatching(/^date several/));
});

it('asks which column has the days when only rows of another width show them', () => {
  const rows = [
    ...['2026-01-02,CAFE,2026-01-01,12,00,', '2026-01-05,DELI,2026-01-04,30,50,'],
    'Pending,CAFE,2026-01-06,"8,00",',
  ];
  const { asked } = read(file('When,What,Value Date,Came,Left', ...rows), 'cash');
  expect(asked).toContain('date several: 2, 3 of 3');
});

it('asks about another pair of columns when all of one half is damaged', () => {
  const text = (name: string) =>
    file(
      `Date,Name,Withdrawals,Deposits,${name},Credit,Balance`,
      ...['2026-01-05,CAFE,,400.00,,400.00,2159.84', '2026-01-04,DELI,,20.00,N/A,,1759.84'],
      '2026-01-02,CAFE,,133.65,,99.00,1739.84',
    );
  for (const name of ['Debit', 'Settled']) {
    expect(read(text(name), 'cash').asked, name).toEqual(['amount several: 4 of 1']);
  }
  // With both halves damaged only their names tell, and two columns with notes are no pair.
  const broken = (names: string) =>
    text('Debit')
      .replace('Debit,Credit', names)
      .replace(',400.00,2', ',?,2')
      .replace(',99.00', ',');
  expect(read(broken('Debit,Credit'), 'cash').asked).toEqual(['amount several: 4 of 1']);
  expect(read(broken('Remark,Hint'), 'cash').asked).toEqual([]);
  // A note beside a column that is always filled is no half of anything.
  const noted = text('Remark').replace('N/A,,', 'N/A,20.00,').replace('99.00', '133.65');
  expect(read(noted, 'cash').asked).toEqual([]);
});

describe('a balance is never the amount without a question about that', () => {
  it('when there is no other column, or it goes with another balance', () => {
    const only = ['2026-01-02,100.00,90.00', '2026-01-03,80.00,70.00'];
    expect(read(file('Date,Available Balance,Balance', ...only), 'cash').asked).toContainEqual(
      expect.stringMatching(/^amount several: 2, 3 of 2/),
    );
    const day = ['2026-01-02,A,-5.00,90.00,95.00', '2026-01-02,B,-4.00,86.00,91.00'];
    const text = file('Date,Description,Settled,Available Balance,Balance', ...day);
    for (const kind of ['cash', undefined] as const) {
      const { asked, mapping } = read(text, kind);
      const isSettled = mapping.amount?.kind === 'signed' && mapping.amount.column === 2;
      expect(isSettled || asked.some((one) => /^amount several: .* of 2/.test(one)), kind).toBe(
        true,
      );
    }
    // Whoever chooses one is asked too.
    const amount = { kind: 'signed', column: 4 } as const;
    const mapping = { ...detectCsv(text, today).mapping, amount, balance: null };
    expect(examine(readTable(text, ','), mapping, today).questions).toContainEqual(
      expect.objectContaining({ about: 'amount', reason: 'several', rows: 2 }),
    );
  });
});

/**
 * What is not a question has to be right, in every file. A wrong proposal is fine, but only with a
 * question about that very row. A new way of writing a file belongs in generator.ts.
 */
describe('thousands of files in all the ways banks write them', () => {
  it('are never read wrongly without a question', { timeout: 120_000 }, () => {
    const random = createRandom('files');
    let [provable, asked, wrong, refused] = [0, 0, 0, 0];
    for (let i = 0; i < 6000; i++) {
      const written = writeFile(random);
      let judged: ReturnType<typeof judge>;
      try {
        judged = judge(written);
      } catch (error) {
        // A quote in the wrong place can swallow rows, a comma tear every amount, and a row that is
        // cut off have nothing left to read.
        const torn = [
          'stray quote',
          'bare decimals',
          'cut off',
          'one short',
          'moved cells',
        ] as const;
        const isTorn = torn.some((twist) => written.twists.has(twist));
        expect(isTorn, `${error}\n${written.text}`).toBe(true);
        refused++;
        continue;
      }
      const { proven, silent } = judged;
      const message = `${[...written.twists]}\n${judged.asked}\n${written.text}`;
      expect({ proven, silent }, message).toEqual({ proven: [], silent: [] });
      if (judged.wrong.size > 0) wrong++;
      if (!written.isProvable) continue;
      provable++;
      if (judged.asked.some((question) => question.startsWith('sign'))) asked++;
    }
    // The files are hard enough to get wrong, and a sign that is proven is seldom a question.
    expect(wrong).toBeGreaterThan(1500);
    expect(refused).toBeLessThan(300);
    expect(provable).toBeGreaterThan(25);
    expect(asked / provable).toBeLessThan(0.25);
  });

  it('nor with a mapping that somebody changed', { timeout: 120_000 }, () => {
    const random = createRandom('mappings');
    let count = 0;
    for (let i = 0; i < 600; i++) {
      const written = writeFile(random);
      if (written.twists.has('stray quote')) continue;
      for (const [name, change] of Object.entries(changeMapping(random, written))) {
        const { proven, silent, asked } = judge(written, change);
        const message = `${name} ${JSON.stringify(change)}\n${asked}\n${written.text}`;
        expect({ proven, silent }, message).toEqual({ proven: [], silent: [] });
        count++;
      }
    }
    expect(count).toBeGreaterThan(4000);
  });
});

describe('another reading is never passed over', () => {
  const askedOf = (text: string) => read(text, 'cash').asked;
  const several = expect.stringMatching(/^amount several/);

  it('when each of two amounts has a balance of its own', () => {
    const signed = [
      ...[
        '2026-03-01,PAY,137.00,137.00,100.00,100.00',
        '2026-03-02,SHOP,-27.40,109.60,-20.00,80.00',
      ],
      '2026-03-03,RENT,-41.10,68.50,-30.00,50.00',
    ];
    const pairs = [
      ...[
        '2026-03-01,PAY,,137.00,137.00,,100.00,100.00',
        '2026-03-02,SHOP,27.40,,109.60,20.00,,80.00',
      ],
      '2026-03-03,PAY,,13.70,123.30,,10.00,90.00',
    ];
    for (const names of [
      'Amount (CAD),Balance (CAD),Amount (USD),Balance (USD)',
      'Billed,Balance,Amount,New balance',
      'Amount,Balance,Foreign amount,Foreign balance',
    ]) {
      expect(askedOf(file(`Date,Description,${names}`, ...signed)), names).toContainEqual(several);
    }
    const names = 'Debit,Credit,Balance,Withdrawals,Deposits,Closing balance';
    expect(askedOf(file(`Date,Description,${names}`, ...pairs))).toContainEqual(several);
    // One balance is too few to check the other amounts by, and they could be the right ones.
    const once = [
      '2026-03-01,PAY,137.00,137.00,100.00,',
      '2026-03-02,SHOP,-27.40,109.60,-20.00,80.00',
    ];
    const both = 'Date,Description,Amount,Balance,Billed,New balance';
    expect(askedOf(file(both, ...once))).toContainEqual(several);
    // What is available moves by the same amounts.
    const available = [
      '2026-03-01,PAY,,150.00,150.00,170.00',
      '2026-03-02,SHOP,20.00,,130.00,150.00',
    ];
    const plain = 'Date,Description,Debit,Credit,Balance,Available balance';
    expect(askedOf(file(plain, ...available, '2026-03-03,PAY,,5.00,135.00,155.00'))).toEqual([]);
  });

  it('but one before each row says nothing about the other amounts', () => {
    const text = file(
      ...[
        'Date,Description,Amount,Opening balance,Balance,Total',
        '2026-03-01,A,-5.00,90.00,85.00,-6.00',
      ],
      ...['2026-03-02,B,-7.00,85.00,78.00,-8.00', '2026-03-03,C,3.00,78.00,81.00,3.00'],
    );
    expect(askedOf(text)).toEqual(['sign unproven: 2 of 1']);
  });

  it('when a balance stays as it is beside a row that is pending', () => {
    const rows = ['2026-04-17,WIRE,0.00,-20.00,75.00', '2026-04-16,PAY,5.00,0.00,75.00'];
    const text = file(
      'Date,Details,Amount,Pending amount,Balance',
      ...rows,
      '2026-04-14,PAY,70.00,0.00,70.00',
    );
    expect(askedOf(text)).toContain('amount several: 2 of 1');
  });

  it('when only rows of another width have it, or the row that was checked is cut off', () => {
    const odd = [
      '2026-06-10,PAY,41.10,30.00',
      '2026-06-09,SHOP,-27.40,-20.00',
      '2026-06-05,WIRE,,-3.65,x',
    ];
    expect(askedOf(file('Date,Details,Billed,Amount,Notes', ...odd))).toContainEqual(several);
    const cut = ['2026-08-26,3613.13,TRANSFER,854.49', '2026-08-25,2758.64,STORE,982.16,1345.42'];
    const text = file('Posted date,Balance,Payee,Foreign Amount,Billed', ...cut);
    expect(askedOf(text)).toContain('amount several: 2, 3 of 2');
  });

  it('when a row lost a cell and its balance adds up as the amount', () => {
    const rows = [
      '2026-03-03,PAY,x,0.00,0.00,-36.00,10.00',
      '2026-03-04,PAY,0.00,-53.00,17.00,17.00,',
    ];
    const text = file('Date,Details,Note,In,Out,Balance,Settled', ...rows);
    const mapping = simpleMapping({ amount: { kind: 'signed', column: 4 }, balance: 5 });
    const short = text.replace('17.00,17.00,', '53.00,17.00');
    const { questions } = examine(readTable(short, ','), mapping, today, 'cash');
    expect(questions.find(({ about }) => about === 'amount')).toMatchObject({ lines: [3] });
  });

  it('when the days of the other column cannot be read', () => {
    const names = 'Posting Date,Transaction Date,Description,Amount';
    const rows = (day: string) => [`${day},2026-03-14,PAY,100.00`, `${day},2026-03-15,SHOP,-20.00`];
    for (const day of ['30/02/2026', '?', '#REF!']) {
      expect(askedOf(file(names, ...rows(day))), day).toContain('date several: 2, 3 of 2');
    }
    // Nothing is posted yet, so there is no other day.
    expect(askedOf(file(names, ...rows('Pending')))).toEqual(['sign unproven: 2, 3 of 2']);
  });

  it('when the commas in days and amounts look like marks between cells', () => {
    const rows = [
      'Sep 21, 2026\tSep 22, 2026\tSHOP\t-1,069.92',
      'Sep 23, 2026\tSep 24, 2026\tRENT\t-1,900.00',
    ];
    expect(read(file(...rows), 'cash')).toMatchObject({
      ...{ mapping: { delimiter: '\t' }, amounts: [-106_992, -190_000] },
      asked: ['date several: 1, 2 of 2', 'sign unproven: 1 of 2'],
    });
  });

  it('and a row whose cells are out of their places does not have a proven sign', () => {
    const text = file(
      ...['Date,Details,Total,Running Balance,Paid out,Paid in', '2026-06-10,RENT,11.30 CR,,10.00'],
      ...['2026-06-08,WIRE,5.00 DR,-56.73,5.00,', '2026-06-06,SAVE,11.30 CR,-51.73,,10.00'],
      ...['2026-06-05,WIRE,5.00 CR,-61.73,,5.00', '2026-06-04,WIRE,5.00 CR,-66.73,,5.00'],
    );
    expect(signOf(read(text, 'cash'))).not.toEqual([]);
  });
});

describe('a row that looks whole although its cells moved', () => {
  const linesAbout = (text: string, about: string, kinds: Kinds = 'cash') =>
    read(text, kinds).asked.filter((one) => one.startsWith(about));

  it('is no row that a balance proves the sign of', () => {
    // An unquoted mark in the name puts the money out into the column for money in.
    const names = 'Date|Details|Total|Paid out|Paid in|Balance|Notes';
    const rows = [
      '2026-10-22|RENT|-16.00|12.00||88.00|',
      '2026-10-23|PAY|27.00||20.00|108.00|gift',
    ];
    const moved = '2026-10-25|SHOP| INC||20.00||88.00';
    for (const text of [file(names, ...rows, moved), file(names, moved, ...rows.toReversed())]) {
      const { source, proven } = provenIn(text);
      expect(
        source.find(({ amount, description }) => description === 'SHOP' && amount),
      ).toBeTruthy();
      expect(proven).not.toContain('SHOP');
    }
    // One that only has no balance is like the others.
    const { proven } = provenIn(file(names, ...rows, '2026-10-25|SHOP|20.00||20.00||'));
    expect(proven).toContain('SHOP');
  });

  it('nor one of which the amount is taken for granted', () => {
    const text = file(
      ...['Date,Details,Amount,Balance', '2026-08-23,PAY,400.00,-1206.38'],
      ...['2026-08-19,?,-1606.38,', '2026-08-18,WIRE,-20.00,-1250.00'],
    );
    expect(linesAbout(text, 'amount')).toEqual(['amount contradicted: 3 of 1']);
    // A word can have moved to where the balance was.
    const worded = file(
      ...['Date,Details,Status,Amount,Balance,Way', '2026-02-03,PAY,Posted,-20.00,980.00,Debit'],
      ...['2026-02-05,SHOP,?,960.00,Debit,', '2026-02-06,CAFE,,Posted,-5.00,955.00,Debit'],
      '2026-02-07,WIRE,Posted,-5.00,950.00,Debit',
    );
    expect(linesAbout(worded, 'amount')).toEqual(['amount contradicted: 3 of 1']);
    // A row that waits has no balance yet.
    const waiting = file(
      ...['Date,Details,Status,Amount,Balance', '2026-08-23,SHOP,Pending,-5.00,'],
      ...['2026-08-22,PAY,Posted,400.00,500.00', '2026-08-18,WIRE,Posted,-20.00,100.00'],
    );
    expect(linesAbout(waiting, 'amount')).toEqual([]);
  });

  it('nor one of which the amount stands where its text belongs', () => {
    // Both are from the generator, with the seed "round7-zero". The balance is read as the amount.
    const accounts = file(
      ...['Account Number|Transaction Date|Details|Money out|Money in|Solde'],
      ...['"00000-111"|29/10/2024|HOLLOW OAK||20|2,078.09', '00000-222|HOLLOW OAK|857||129.13|'],
      '00000-111|29/10/2024|PUFFIN 12|89||2,098.09',
      '00000-222|31/10/2024|MOSSY PINE, LOWER||-727.87|',
      '"00000-111"|31/10/2024|MOSSY PINE, LOWER||257|',
      '00000-222|31/10/2024|MOSSY PINE, LOWER||20|-858.87',
      ...['00000-111|02/11/2024|20||2,266.09|', '00000-222|02/11/2024|HOLLOW OAK||442|'],
      '00000-111|02/11/2024|PUFFIN 12|18|2246.09|',
      '00000-222|"04/11/2024"|PUFFIN 12|499||-396.87',
      ...['00000-111|06/11/2024|HOLLOW OAK|20||2,228.09'],
      '00000-222|07/11/2024|TINY KETTLE|20||-895.87',
    );
    expect(linesAbout(accounts, 'amount')).toEqual(['amount contradicted: 8 of 1']);
    // Here it is the zero for money in, and no balance could tell.
    const zeros = file(
      'Account Number,Date de l’opération,Libellé,Money out,Money in',
      ...['00000-222,20240127,PUFFIN 12,20,0', '00000-111,20240125,29,0,'],
      ...['00000-222,20240124,TINY KETTLE,0,673', '00000-111,20240123,PUFFIN 12,,0,20'],
    );
    expect(linesAbout(zeros, 'amount', 'credit')).toEqual(['amount contradicted: 3 of 1']);
    // A row can also end before the cell that it lost.
    const short = [
      ...[
        '2026-02-02,CAFE,5.00,,100.00',
        '2026-02-03,PAY,,20.00,120.00',
        '2026-02-04,5.00,,115.00',
      ],
    ];
    const names = 'Date,Details,Paid out,Paid in,Balance';
    expect(linesAbout(file(names, ...short), 'amount contradicted')).toEqual([
      'amount contradicted: 4 of 1',
    ]);
  });

  it('but a number can be the name of a shop', () => {
    const amountOf = (names: string, ...rows: string[]) =>
      linesAbout(file(names, ...rows), 'amount contradicted');
    // Nothing is missing at the end of these, so nothing has moved.
    const rows = ['2026-02-02,CAFE,-5.00', '2026-02-03,PAY,50.00', '2026-02-04,407,-20.00'];
    expect(amountOf('Date,Details,Amount', ...rows)).toEqual([]);
    const balances = ['100.00', '150.00', '130.00'];
    const withBalance = rows.map((row, i) => `${row},${balances[i]}`);
    expect(amountOf('Date,Details,Amount,Balance', ...withBalance)).toEqual([]);
    // Here the balance proves the amount.
    expect(
      amountOf('Date,Details,Amount,Balance,Notes', ...withBalance.map((row) => `${row},`)),
    ).toEqual([]);
    // The owner can choose a column in which most rows have the number of a cheque.
    const cheques = ['2026-02-03,PAY,,50.00', '2026-02-04,101,20.00,', '2026-02-05,102,5.00,'];
    const mapping = simpleMapping({ amount: { kind: 'debitCredit', debit: 2, credit: 3 } });
    const table = readTable(file('Date,Details,Paid out,Paid in', ...cheques), ',');
    expect(
      examine(table, mapping, today, 'cash').questions.map(({ about, reason }) => [about, reason]),
    ).not.toContainEqual(['amount', 'contradicted']);
  });

  it('nor one whose cents went into the next cell', () => {
    const text = file(
      ...['Date,Details,Amount,Balance', '2026-02-23,SHOP,-188,81'],
      ...['2026-02-23,CAFE,-5,00,-588,81', '2026-02-21,PAY,12,00,12,00'],
    );
    expect(linesAbout(text, 'amount')).toEqual(['amount contradicted: 2 of 1']);
  });
});

describe('a day that does not exist', () => {
  it('is a day all the same, also when its column has no name', () => {
    for (const [day, other] of [
      ['20260230', '20260410'],
      ['Feb 30, 2026', 'Apr 10, 2026'],
      ['30 Feb 2026', '10 Apr 2026'],
    ]) {
      const rows = ['SHOP;-20.00', 'PAY;50.00'].map((rest) => `${day};${other};${rest}`);
      expect(read(file(...rows), 'cash').asked, day).toContain('date several: 1, 2 of 2');
    }
  });

  it('and a column called "When" or "On" has days, also when none can be read', () => {
    for (const name of ['When', 'On']) {
      const text = file(`${name},Value date,Details,Amount`, '#REF!,2026-04-10,SHOP,-20.00');
      expect(read(text, 'cash').asked, name).toContain('date several: 2 of 1');
    }
  });

  it('but eight digits that are no such day are only a number', () => {
    const text = file('20261350;2026-04-10;SHOP;-20.00', '20269930;2026-04-11;PAY;50.00');
    expect(read(text, 'cash').asked.filter((one) => one.startsWith('date'))).toEqual([]);
  });
});

describe('a row that lost its day or its amount is named', () => {
  const unread = (text: string) =>
    read(text, 'cash').questions.find(({ about }) => about === 'rows')?.lines ?? [];

  it('when nothing of it can be read, but its texts are there', () => {
    const names = 'Account Type,Date,Details,Amount';
    const row = 'Credit,2026-02-03,SHOP,-20.00';
    expect(unread(file(names, row, 'Credit,PUFFIN 12,660,'))).toEqual([3]);
    expect(unread(file(names, row, 'Credit,CAFE,Lunch,1.2.3'))).toEqual([3]);
    expect(unread(file(names, row, ',Credit', row))).toEqual([3]);
    expect(
      unread(file('When;What;Value date;Size', 'x;CAFE;2026-02-03;5.00', '2026-02-04;CAFE;?;')),
    ).toEqual([3]);
  });

  it('but not a title between the rows, the names once more or a total', () => {
    const names = 'Account Type,Date,Details,Amount';
    const row = 'Credit,2026-02-03,SHOP,-20.00';
    expect(unread(file(names, row, 'Posted,,,', names, row, 'Total,,,'))).toEqual([]);
  });

  it('also as the first line of a file without names', () => {
    const rows = ['2026-02-03,SHOP,-20.00', '2026-02-02,PAY,50.00'];
    expect(unread(file('2026-02-04,CAFE', ...rows))).toEqual([1]);
    expect(unread(file('Statement date,2026-02-04', ...rows))).toEqual([]);
  });
});

describe('which column holds the money is only asked where it matters', () => {
  const amountOf = (text: string) =>
    read(text, 'cash').asked.filter((one) => one.startsWith('amount'));
  const names = 'Date,Details,Amount,Billed';

  it('not when the other column says the same, zero or nothing in every row', () => {
    const rows = [
      '2026-02-03,SHOP,-20.00,-20.00',
      '2026-02-02,PAY,50.00,',
      '2026-02-01,A,0.00,0.00',
    ];
    expect(amountOf(file(names, ...rows))).toEqual([]);
    const zeros = rows.map((row) => `${row.split(',').slice(0, 3)},0.00`);
    expect(amountOf(file(names, ...zeros))).toEqual([]);
    // Also where no name says which one it is.
    expect(amountOf(file('When,What,Size,After', ...rows))).toEqual([]);
    expect(
      amountOf(file('When,What,Size,After', ...rows, '2026-01-31,B,-3.00,-4.00')),
    ).toHaveLength(1);
    expect(amountOf(file(names, ...rows, '2026-01-31,B,-3.00,-4.00'))).toHaveLength(1);
    expect(amountOf(file(names, ...rows, '2026-01-31,B,-3.00,#REF!'))).toHaveLength(1);
    expect(amountOf(file(names, ...rows, '2026-01-31,B,0.00,-4.00'))).toHaveLength(1);
  });

  it('but when the column that has the same elsewhere says that no money moved', () => {
    const rows = ['2026-02-01,PAY,100.00,100.00', '2026-02-02,HOTEL,-40.00,0.00'];
    for (const own of [names, 'Date,Details,Requested,Settled']) {
      expect(amountOf(file(own, ...rows)), own).toEqual([expect.stringMatching(/several.* of 2$/)]);
    }
    // One half of a pair says zero because the other one has the money.
    const pair = ['2026-02-01,PAY,100.00,0.00,100.00', '2026-02-02,SHOP,-40.00,40.00,0.00'];
    expect(amountOf(file('Date,Details,Amount,Taken,Given', ...pair))).toEqual([]);
    // A total that has the same is no such half.
    const total = ['2026-02-01,PAY,100.00,100.00,100.00', '2026-02-02,HOTEL,100.00,0.00,100.00'];
    expect(amountOf(file('Date,Details,Total,Settled,After', ...total))).toHaveLength(1);
  });

  it('not for a column that only says what kind of row it is', () => {
    const rows = (...words: string[]) =>
      file(...words.map((word, i) => `2026-02-0${i + 1},SHOP ${'ABCD'[i]},${word},-2${i}.00`));
    expect(amountOf(rows('Posted', 'Posted', 'Pending'))).toEqual([]);
    expect(amountOf(rows('Debit', 'Debit', 'Debit', 'Bonus'))).toEqual([]);
    // What nobody knows can be a damaged amount.
    expect(amountOf(rows('tbd', 'tbd', 'Debit'))).toHaveLength(1);
    expect(amountOf(rows('Debit', 'Debit', '#REF!'))).toHaveLength(1);
  });

  it('but when two columns have names that say nothing and no amount of them can be read', () => {
    const rows = ['2026-02-03,SHOP,#REF!,,-15.00', '2026-02-02,PAY,,#REF!,37.00'];
    expect(amountOf(file('Date,Details,Spent,Received,Value', ...rows))).toEqual([
      'amount several: 2, 3 of 2',
    ]);
  });

  it('and not for a row that a balance proves and that ends before its empty cells', () => {
    const rows = [
      '2026-02-03,SHOP,-20.00,130.00',
      '2026-02-02,PAY,50.00,150.00',
      '2026-02-01,A,1.00,100.00,x',
    ];
    expect(amountOf(file('Date,Details,Amount,Balance,Notes', ...rows))).toEqual([]);
    // A zero can stand there because the amount was in the cell that is gone.
    const zero = ['2026-02-03,SHOP,0.00,150.00', '2026-02-02,PAY,50.00,150.00,0.00'];
    const more = ['2026-02-01,A,0.00,100.00,9.00', '2026-01-31,B,5.00,100.00,0.00'];
    expect(amountOf(file('Date,Details,Montant,Balance,Amount', ...zero, ...more))).toContain(
      'amount contradicted: 2 of 1',
    );
  });
});

describe('two accounts that only the marks at their amounts tell apart', () => {
  type Line = [mark: string, amount: number, left: number];
  /** Rows of one account, each with its own balance after it. */
  const run = (mark: string, start: number, amounts: number[], isOwed = false): Line[] => {
    let left = start;
    return amounts.map((amount) => {
      left += isOwed ? -amount : amount;
      return [mark, amount, left];
    });
  };
  const [cad, usd] = [
    [-5, -12.5, 100, -7.25],
    [-7, -21, 50, -1.5],
  ] as const;
  const canadian = run('C$', 500, [...cad]);
  const american = run('US$', 900, [...usd]);
  const alternate = (one: Line[], other: Line[]) =>
    one.flatMap((line, i) => [line, ...other.slice(i, i + 1)]);
  /** `isPlus`: money out has no mark, and money in has a minus. */
  const write = (lines: Line[], isPlus: boolean, isMarkedBalance = true, isNewestFirst = false) => {
    const rows = lines.map(([mark, amount, left], i) => {
      const minus = amount < 0 === isPlus ? '' : '-';
      const day = String(i + 1).padStart(2, '0');
      const after = `${isMarkedBalance ? mark : ''}${left.toFixed(2)}`;
      return `2026-01-${day},SHOP,${minus}${mark}${Math.abs(amount).toFixed(2)},${after}`;
    });
    return file('Date,Description,Amount,Balance', ...(isNewestFirst ? rows.toReversed() : rows));
  };
  const isTurned = (text: string, kinds?: Kinds) => negates(detectCsv(text, today, kinds).mapping);
  const orders = [
    ['in sections', [...canadian, ...american], false],
    ['alternating', alternate(canadian, american), false],
    ['alternating, the newest first', alternate(canadian, american), true],
  ] as const;

  describe.each(orders)('%s', (_, lines, isNewestFirst) => {
    it.each([
      ['plus, uploaded for a cash account', true, true],
      ['plus, uploaded for none', true, false],
      ['minus, uploaded for a cash account', false, true],
      ['minus, uploaded for none', false, false],
    ])('are saved with the right signs: money out as %s', async (_, isPlus, isKnown) => {
      const { app, db } = testApp();
      const accountId = addAccount(db, { name: 'Everyday' }).id;
      const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' }).id;
      const { upload, setUp, commit } = importCalls(() => ({ app, accountId }));
      const { id, routes } = await upload(
        write([...lines], isPlus, true, isNewestFirst),
        isKnown ? accountId : null,
      );
      await setUp(id, {
        routes: routes.map(({ key, currency }) => ({
          ...{ key, currency },
          accountId: currency === 'USD' ? dollars : accountId,
        })),
      });
      await commit(id);
      const amountsIn = (account: string) =>
        db
          .select()
          .from(transactions)
          .orderBy(transactions.date)
          .all()
          .flatMap((row) => (row.accountId === account ? row.amount / 100 : []));
      expect([amountsIn(accountId), amountsIn(dollars)]).toEqual([cad, usd]);
    });
  });

  it('also where some rows or all of one of them have no mark', () => {
    const half = canadian.map(([mark, ...rest], i): Line => [i % 2 ? mark : '', ...rest]);
    const none = canadian.map(([, ...rest]): Line => ['', ...rest]);
    for (const own of [half, none]) {
      const lines = alternate(own, american);
      expect([true, false].map((isPlus) => isTurned(write(lines, isPlus, false), 'cash'))).toEqual([
        true,
        false,
      ]);
    }
  });

  it('keep the signs of a card or a loan, also when only one of them is one', () => {
    const owed = [run('C$', 500, [...cad], true), run('US$', 900, [...usd], true)] as const;
    // What is owed goes up with a purchase, as money does with a deposit.
    for (const kind of ['credit', 'loan', undefined] as const) {
      expect(isTurned(write(alternate(...owed), false), kind)).toBe(false);
      expect(isTurned(write(alternate(...owed), false), () => kind)).toBe(false);
      const second: Kinds = ({ currency }) => (currency === 'USD' ? kind : 'cash');
      // Turned round, the amounts would go with both balances here.
      if (kind) expect(isTurned(write(alternate(...owed), false), second)).toBe(false);
    }
    // Uploaded for the first one, and nobody has said yet that the other is a card. The one that is
    // known has nothing that proves its signs, or proves them as they are.
    for (const own of [canadian, canadian.slice(0, 1), canadian.slice(0, 2)]) {
      expect(isTurned(write([...own, ...owed[1]], false), 'cash')).toBe(false);
    }
  });

  const both = (lines: string[]) => [
    isTurned(file('Date,Description,Amount,Balance', ...lines), 'cash'),
    isTurned(file('Date,Description,Amount,Balance', ...lines.toReversed()), 'cash'),
  ];

  it('are not turned round by balances from before each row, whose order nothing tells', () => {
    const lines = [
      ...['-C$5.00,C$500.00', '-C$12.50,C$495.00', '-C$7.25,C$482.50', 'C$100.00,C$475.25'],
      ...['-US$7.00,US$900.00', '-US$21.00,US$893.00', '-US$1.50,US$872.00', 'US$50.00,US$870.50'],
    ];
    expect(both(lines.map((line) => `2026-01-05,SHOP,${line}`))).toEqual([false, false]);
    // The same amount out and in again goes with either sign, also on days that tell the order.
    const same = ['-C$5.00,C$50.00', 'C$5.00,C$45.00', '-C$5.00,C$50.00', 'C$5.00,C$45.00'];
    const days = [
      ...same,
      ...same.map((line) => line.replaceAll('C$', 'US$').replace(/\$(?=[45]\d)/, '$9')),
    ];
    expect(both(days.map((line, i) => `2026-01-0${1 + (i % 4)},SHOP,${line}`))).toEqual([
      false,
      false,
    ]);
  });

  it('are not turned round by a single step of a balance, which can go with an amount by chance', () => {
    const lines = ['03,SHOP,-C$15.00,985.00', '04,SHOP,-10.00,975.00', '05,SHOP,C$5.00,980.00'];
    expect(both([...lines, '07,SHOP,-5.00,980.00'].map((line) => `2026-01-${line}`))).toEqual([
      false,
      false,
    ]);
  });

  it('are not turned round when one balance runs through all rows and one of those is missing', () => {
    // After the first, a row of -7.00 is missing. Each amount is then half of the one before.
    const lines = ['03,SHOP,-3.00,497.00', '04,SHOP,C$23.00,513.00', '05,SHOP,-8.00,505.00'];
    const more = ['06,SHOP,C$4.00,509.00', '07,SHOP,-2.00,507.00', '08,SHOP,C$1.00,508.00'];
    expect(both([...lines, ...more].map((line) => `2026-01-${line}`))).toEqual([false, false]);
  });

  // Amounts that come again every three rows and add up to zero go with either sign.
  it.each([
    [
      ...['100.00,100.00', '-C$60.00,200.00', '-40.00,140.00'],
      ...['C$100.00,100.00', '-60.00,200.00', '-C$40.00,140.00'],
    ],
    [
      ...['5.00,100.00', 'C$5.00,105.00', '-10.00,110.00'],
      ...['C$5.00,100.00', '5.00,105.00', '-C$10.00,110.00'],
    ],
  ])(
    'are not turned round when one balance from before each row runs through all rows: %s',
    (...lines) => {
      expect(both(lines.map((line, i) => `2026-01-0${i + 3},SHOP,${line}`))).toEqual([
        false,
        false,
      ]);
    },
  );

  it('are not turned round when one balance has a row missing and is not written on every row', () => {
    // After the first, a row of 28.00 is missing. Each amount after the next is half of the one before.
    const lines = ['5.00,505.00', 'C$100.00,633.00', '-64.00,569.00', 'C$32.00,', '-16.00,585.00'];
    const more = ['C$8.00,593.00', '-4.00,', 'C$2.00,591.00', '-1.00,590.00'];
    const all = [...lines, ...more].map((line, i) => `2026-01-0${i + 1},SHOP,${line}`);
    expect(both(all)).toEqual([false, false]);
  });

  it('are not turned round when the newest day cannot be read, and rows of one balance are missing', () => {
    const lines = ['01,SHOP,6.00,506.00', '02,SHOP,C$10.00,474.00', '03,SHOP,16.00,490.00'];
    const more = ['04,SHOP,-C$8.00,482.00', '05,SHOP,4.00,486.00', '06,SHOP,-C$2.00,484.00'];
    const all = [...lines, ...more, '32,SHOP,1.00,485.00'];
    expect(both(all.map((line) => `2026-01-${line}`))).toEqual([false, false]);
  });

  it('are the only ones that take more readings when no balance goes with the amounts', () => {
    const count = (text: string, kind?: 'cash') => {
      readings.count = 0;
      detectCsv(text, today, kind);
      return readings.count;
    };
    const marked = write(alternate(canadian, american), false);
    expect(count(marked, 'cash')).toBeGreaterThan(count(marked));
    const plain = marked.replaceAll(/C\$|US\$/g, '');
    expect(count(plain, 'cash')).toBe(count(plain));
  });

  it('are not turned round when a row that cannot be read can be of an account of its own', () => {
    // A card on which some purchases have a mark, uploaded for the account of the first row.
    const [plain, marked] = [
      run('', 300, [-5, -12.5, -7], true),
      run('US$', 324.5, [-3, -20, -4], true),
    ];
    const card = write([...plain, ...marked], false, false)
      .trimEnd()
      .split('\n')
      .slice(1);
    const lines = [...card.slice(0, 3), '2026-01-03,SHOP,tbd,800.00', ...card.slice(3)];
    expect(both(lines)).toEqual([false, false]);
    // Nor when that account has nothing but a row that is still pending, and one of the card is missing.
    const [first, second] = [plain, run('US$', 400, [-3, -20, -4], true)].map((own) =>
      write(own, false, false).trimEnd().split('\n').slice(1),
    ) as [string[], string[]];
    const posted = [...first, ...second.map((line) => line.replace('2026-01', '2026-02'))];
    const held = '2026-02-09,SHOP,-C$9.00,,Pending';
    const pending = file(
      'Date,Description,Amount,Balance,Status',
      ...[...posted.map((line) => `${line},Posted`), held],
    );
    expect(isTurned(pending, 'cash')).toBe(false);
    // Nor does such a row say that one of the accounts holds money.
    const others = alternate(run('C$', 500, [...cad], true), run('US$', 900, [...usd], true));
    const [names, ...rows] = write(others, false).trimEnd().split('\n');
    const text = file(
      `${names},Account number`,
      '2026-01-01,SHOP,tbd,800.00,0001',
      ...rows.map((line) => `${line},0002`),
    );
    const kinds: Kinds = ({ accountKey }) => (accountKey === '0001' ? 'cash' : undefined);
    expect(isTurned(text, kinds)).toBe(false);
  });

  it('are told apart beside a number of which all rows share one balance, once that proves it too', () => {
    const [names, ...rows] = write(alternate(canadian, american), true).trimEnd().split('\n');
    const withOther = (lines: Line[], isPlus: boolean) => {
      const own = write(lines, isPlus, false).trimEnd().split('\n').slice(1);
      return file(
        `${names},Account number`,
        ...rows.map((line) => `${line},0001`),
        ...own.map((line) => `${line},0002`),
      );
    };
    // Some of its rows have a mark, and that does not make two balances of it.
    const shared = run('', 500, [-5, -12.5, 100, -7.25]).map(
      ([, ...rest], i): Line => [i === 1 ? 'C$' : '', ...rest],
    );
    expect(isTurned(withOther(shared, true), 'cash')).toBe(true);
    // One that goes the other way, or has a single row, proves nothing for the file.
    expect(isTurned(withOther(shared, false), 'cash')).toBe(false);
    expect(isTurned(withOther(shared.slice(0, 1), true), 'cash')).toBe(false);
  });

  it('keep the signs when words say them', () => {
    // Deposits, and purchases with a card that shows what is owed. All of them make a balance rise.
    const lines = alternate(run('C$', 500, [5, 12.5, 100]), run('US$', 900, [-7, -21, -50], true));
    const text = file(
      'Date,Description,Amount,Type,Balance',
      ...lines.map(([mark, amount, left], i) => {
        const size = `${mark}${Math.abs(amount).toFixed(2)}`;
        const word = amount < 0 ? 'Debit' : 'Credit';
        return `2026-01-0${i + 1},SHOP,${size},${word},${mark}${left.toFixed(2)}`;
      }),
    );
    expect(read(text, 'cash').amounts).toEqual([500, -700, 1250, -2100, 10_000, -5000]);
  });

  it('are not looked for where one balance runs through all rows', () => {
    const shared = run('', 500, [...cad, ...usd]).map(
      ([, ...rest], i): Line => [i % 2 ? 'C$' : '', ...rest],
    );
    // One row is missing, so that the balance does not go with the others.
    const broken = shared.filter((_, i) => i !== 3);
    for (const lines of [shared, broken]) {
      expect(isTurned(write(lines, false, false), 'cash')).toBe(false);
    }
    expect(isTurned(write(shared, true, false), 'cash')).toBe(true);
  });
});
