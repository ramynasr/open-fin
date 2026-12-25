import { describe, expect, it } from 'vitest';
import type { AccountKind } from '../../../shared/accounts.ts';
import type { CsvMapping } from '../../../shared/imports.ts';
import { parseCsv, readTable } from './csv.ts';
import { detectCsv } from './detect.ts';
import { examine } from './examine.ts';
import { createRandom, judge, today, writeFile } from './generator.ts';

/** What a file says once it is read as detected, and what is asked about it. */
function read(text: string, kind?: AccountKind) {
  const { mapping, questions } = detectCsv(text, today, kind);
  const parsed = parseCsv(readTable(text, mapping.delimiter), mapping);
  return {
    ...{ ...parsed, mapping, questions, amounts: parsed.rows.map(({ amount }) => amount) },
    /** `<about> <reason>: <lines> of <rows>` */
    asked: questions.map(
      ({ about, reason, lines, rows }) => `${about} ${reason}: ${lines.join(', ')} of ${rows}`,
    ),
  };
}
const file = (...lines: string[]) => `${lines.join('\n')}\n`;
const signOf = ({ asked }: { asked: string[] }) => asked.filter((one) => one.startsWith('sign'));

describe('a sign is proven by the balance of an account that holds money', () => {
  const rows = [
    ...['2026-01-02,PAYROLL,100.00,100.00', '2026-01-03,HYDRO,-60.00,40.00'],
    '2026-01-04,GROCER,-40.00,0.00',
  ];
  const signed = file('Date,Description,Amount,Balance', ...rows);

  it('which goes up with money in, also when it ends at zero', () => {
    expect(read(signed, 'cash')).toMatchObject({
      ...{ amounts: [10_000, -6000, -4000], asked: [] },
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
      ...['2026-01-02,CAFE,-3.00,94.00', '2026-01-03,DELI,tbd,90.00', '2026-01-04,E,-5.00,85.00'],
    );
    expect(read(text, 'cash')).toMatchObject({ asked: [], balances: [{ balance: 8500 }] });
  });

  it('with the dates to tell which end is the oldest when equal amounts fit both ways', () => {
    const equal = ['2026-01-06,A,-20.00,40.00', '2026-01-05,A,-20.00,60.00'];
    const text = file('Date,Description,Amount,Balance', ...equal);
    expect(read(text, 'cash')).toMatchObject({
      ...{ asked: [], balances: [{ date: '2026-01-06', balance: 4000 }] },
    });
    const sameDay = text.replace('01-06', '01-05');
    expect(read(sameDay, 'cash')).toMatchObject({
      ...{ asked: ['sign unproven: 2 of 2'], balances: [], balanceDisagrees: false },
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
      ...['2026-01-04,CAFE,Levy,8.00', '2026-01-05,DELI,Levy,9.00', '2026-01-06,E,Zelle,9.00'],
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

  it('for the oldest row, when the only minus may undo another row', () => {
    const text = file(
      ...['Date,Description,Amount,Balance', '2026-01-02,A,90.00,100.00'],
      ...['2026-01-03,B,20.00,120.00', '2026-01-04,B,-20.00,100.00'],
    );
    expect(read(text, 'cash').asked).toEqual(['sign unproven: 2 of 1']);
    const spent = text.replace('B,-20.00,100.00', 'CAFE,-30.00,90.00');
    expect(read(spent, 'cash')).toMatchObject({ amounts: [9000, 2000, -3000], asked: [] });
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
    expect(read(text, 'cash').asked).toEqual(['sign unproven: 2, 3 of 2']);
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
      'amount several: 401 of 1',
    );
    const foreign = file('Date,Name,Original amount,Size', '2026-01-02,A,-27.20,-20');
    expect(read(foreign, 'cash').asked).toContain('amount several: 2 of 1');
  });

  it('unless the balance moves by it', () => {
    const text = file(
      ...['When,What,Fee,Size,Balance', '2026-01-02,A,1.00,-20.00,80.00'],
      ...['2026-01-03,B,1.00,-30.00,50.00', '2026-01-04,CAFE,1.00,10.00,60.00'],
    );
    expect(read(text, 'cash')).toMatchObject({ amounts: [-2000, -3000, 1000], asked: [] });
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

  it('asks for the order of day and month, with a row that differs', () => {
    const text = file('Date,Name,Amount', '05/05/2026,A,-1.00', '01/02/2026,B,-1.00');
    expect(read(text).asked[0]).toBe('dateOrder unproven: 3 of 1');
    // Dates that need different orders do not settle it either.
    const torn = file('Date,Name,Amount', '13/05/2026,A,-1.00', '05/13/2026,B,-1.00');
    expect(read(torn).asked[0]).toMatch('dateOrder unproven');
  });

  it('asks whether "1.000" is one or a thousand', () => {
    const text = file('Date;Name;Amount', '2026-01-02;A;-1.000', '2026-01-03;B;-20');
    expect(read(text).asked[0]).toBe('decimal unproven: 2 of 1');
    expect(read(text.replace('-20', '-20,50')).amounts).toEqual([-100_000, -2050]);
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
      ...{ amounts, asked: [], linesLeftOut: 0, mapping: { hasHeader: true, skipRows: 0 } },
    });
    // Without names, and with a date that does not exist.
    expect(read(file(...rows), 'cash')).toMatchObject({ amounts, asked: [] });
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
    expect(ask({ dateOrder: 'DMY' })).toEqual(['dateOrder contradicted']);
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

/**
 * What is not a question has to be right, in every file. A wrong proposal is fine, but only with a
 * question about that very thing. A new way of writing a file belongs in generator.ts.
 */
it('is never wrong without asking, in thousands of files', { timeout: 60_000 }, () => {
  const random = createRandom('files');
  let [provable, asked, wrong] = [0, 0, 0];
  for (let i = 0; i < 8000; i++) {
    const written = writeFile(random);
    const { questions, silent, ...judged } = judge(written);
    expect(silent, `${JSON.stringify(questions)}\n${written.text}`).toEqual([]);
    if (judged.wrong.size > 0) wrong++;
    if (!written.isProvable) continue;
    provable++;
    if (questions.some(({ about }) => about === 'sign')) asked++;
  }
  // The files are hard enough to get wrong, and a sign that is proven is seldom a question.
  expect(wrong).toBeGreaterThan(1500);
  expect(provable).toBeGreaterThan(300);
  expect(asked / provable).toBeLessThan(0.05);
});
