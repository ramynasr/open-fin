import { describe, expect, it } from 'vitest';
import { type CsvMapping, csvMapping } from '../../../shared/imports.ts';
import { parseCsv, readTable } from './csv.ts';
import { decode } from './decode.ts';
import { detectCsv } from './detect.ts';
import { examine } from './examine.ts';
import { bytes, fixture, simpleMapping, withinTime } from './testing.ts';

const today = '2026-12-01';
const detect = (text: string, kind: 'cash' | 'credit' = 'cash') =>
  detectCsv(readText(text), today, kind);
const readText = (text: string) => decode(bytes(text)).text;
const load = (name: string) => decode(fixture(name)).text;
const parseText = (text: string, mapping: CsvMapping) =>
  parseCsv(readTable(text, mapping.delimiter), mapping);
const parseFixture = (name: string) => parseText(load(name), detectCsv(load(name), today).mapping);

describe('decoding', () => {
  it('reads UTF-8 with and without a mark, and UTF-16', () => {
    expect(decode(bytes('\ufeffDate,Café')).text).toBe('Date,Café');
    expect(decode(bytes('Date,Café')).text).toBe('Date,Café');
    const wide = new Uint8Array(new Uint16Array([0xfeff, 0x41, 0xe9]).buffer);
    expect(decode(wide).text).toBe('Aé');
  });

  it('falls back to Windows-1252', () => {
    expect(load('decimal-comma.csv')).toContain('ÉPICERIE DU CHÊNE');
  });

  it('tells the formats apart, and refuses what is neither', () => {
    expect(decode(fixture('signed.csv')).format).toBe('csv');
    expect(decode(fixture('bank-sgml.ofx')).format).toBe('ofx');
    expect(decode(fixture('card-xml.qfx')).format).toBe('ofx');
    for (const [content, message] of [
      ['%PDF-1.7 x', 'PDF'],
      ['PK\u0003\u0004 x', 'spreadsheet'],
      ['Date\u0000,Amount', 'text'],
      ['  \n ', 'empty'],
      ['<!DOCTYPE html><html>', 'web page'],
    ] as const) {
      expect(() => decode(bytes(content)), content).toThrow(message);
    }
  });
});

describe('detecting the columns', () => {
  it('reads one signed amount', () => {
    const { mapping, questions, columns } = detectCsv(load('signed.csv'), today, 'cash');
    expect(mapping).toEqual(simpleMapping({ balance: 3 }));
    // Nothing checks the oldest row.
    expect(questions).toMatchObject([{ about: 'sign', reason: 'unproven', lines: [2], rows: 1 }]);
    expect(columns[1]).toMatchObject({ index: 1, name: 'Description' });
    expect(columns[1]?.samples).toContain('TINY KETTLE CAFE #118');
  });

  it('reads debit and credit columns, day first, under some lines of text', () => {
    const text = load('debit-credit-day-first.csv');
    const { mapping, questions } = detectCsv(text, today, 'cash');
    expect(mapping).toMatchObject({
      ...{ skipRows: 3, hasHeader: true, date: 0, dateOrder: 'DMY', payee: [1], balance: 4 },
      amount: { kind: 'debitCredit', debit: 2, credit: 3 },
    });
    expect(questions).toEqual([]);
  });

  it('reads several accounts in two currencies', () => {
    expect(detectCsv(load('two-accounts.csv'), today).mapping).toMatchObject({
      ...{ date: 2, dateOrder: 'MDY', checkNumber: 3, payee: [4], memo: [5], accountKey: [1] },
      amount: { kind: 'perCurrency', columns: { CAD: 6, USD: 7 } },
    });
  });

  it('reads semicolons, decimal commas and French headers', () => {
    expect(detectCsv(load('decimal-comma.csv'), today).mapping).toMatchObject({
      ...{ delimiter: ';', decimal: ',', date: 0, payee: [1], category: 2, balance: 4 },
      amount: { kind: 'signed', column: 3 },
    });
  });

  it('reads an amount with a column for the direction', () => {
    const { mapping } = detect(
      'Posted;Merchant;Type;Amount\n2026-01-02;A;Debit;5.00\n2026-01-03;B;Credit;7.00\n',
    );
    const amount = { kind: 'typed', column: 3, type: 2, out: ['Debit'], in: ['Credit'] };
    expect(mapping).toMatchObject({ amount, payee: [1], delimiter: ';' });
  });

  it('reads files without a header by what is in the columns', () => {
    const { mapping } = detect(
      '02/13/2026,HOLLOW OAK GROCER,12.00,,88.00\n02/14/2026,PUFFIN PAYROLL,,50.00,138.00\n',
    );
    expect(mapping).toMatchObject({
      ...{ hasHeader: false, skipRows: 0, date: 0, dateOrder: 'MDY', payee: [1], balance: 4 },
      amount: { kind: 'debitCredit', debit: 2, credit: 3 },
    });
    expect(detect('20260213,00012345,CAFE NOIR LTD,-4.50\n').mapping).toMatchObject({
      ...{ hasHeader: false, date: 0, dateOrder: 'YMD', payee: [2] },
      amount: { kind: 'signed', column: 3 },
    });
  });

  it('prefers the posted date, and recognises status, ids, tags and notes', () => {
    const { mapping } = detect(
      'Transaction Date,Posting Date,Reference Number,Description,Memo,Status,Tags,Notes,Amount\n' +
        '2026-01-01,2026-01-02,R1,A,m,Posted,"x, y",n,-1.00\n' +
        '2026-01-02,2026-01-03,R2,B,m,Pending,,,2.00\n',
    );
    expect(mapping).toMatchObject({
      ...{ date: 1, externalId: 2, payee: [3], memo: [4], status: 5, tags: 6, notes: 7 },
      amount: { kind: 'signed', column: 8 },
    });
  });

  it('refuses a file without rows', () => {
    expect(() => detect('Date,Description,Amount\n')).toThrow('no transactions');
    expect(() => detect('just some words')).toThrow('no transactions');
  });

  it('takes cheques as money out, and as numbers when they are', () => {
    const rows = '2026-01-02,A,20.00,,80.00\n2026-01-03,B,,30.00,110.00\n';
    const { mapping } = detect(`Date,Description,Cheques,Deposits,Balance\n${rows}`);
    expect(mapping.amount).toEqual({ kind: 'debitCredit', debit: 2, credit: 3 });
    const numbered = 'Date,Description,Cheque,Amount\n2026-01-02,A,17,-5.00\n2026-01-03,B,,-6.00\n';
    expect(detect(numbered).mapping).toMatchObject({ checkNumber: 2, amount: { column: 3 } });
    // A column that is called a cheque and holds amounts is not a number.
    const money = numbered.replace(',17,', ',17.00,');
    expect(detect(money).mapping.checkNumber).toBeNull();
  });

  it('uses no more columns with text than a mapping can hold', () => {
    const names = Array.from({ length: 14 }, (_, i) => `Memo ${i}`).join(',');
    const { mapping } = detect(
      `Date,Payee,Amount,${names}\n2026-01-02,A,-5.00${',x'.repeat(14)}\n`,
    );
    expect(mapping.memo).toHaveLength(10);
    expect(csvMapping.safeParse(mapping).success).toBe(true);
  });

  it('names all the words of a type column, except those a mapping cannot hold', () => {
    const long = 'x'.repeat(90);
    const text = `Date,Name,Type,Amount\n2026-01-02,A,Debit,5.00\n2026-01-03,B,Credit,6.00\n2026-01-04,C,${long},7.00\n`;
    const { columns, mapping, questions } = detect(text);
    expect(mapping.amount).toMatchObject({ kind: 'typed', out: ['Debit'], in: ['Credit'] });
    expect(columns[2]?.words).toEqual(['Debit', 'Credit']);
    expect(questions).toContainEqual({ about: 'words', reason: 'unproven', lines: [4], rows: 1 });
  });

  it('gives files with the same header the same signature', () => {
    const { signature } = detectCsv(load('signed.csv'), today, 'cash');
    expect(detectCsv(load('signed-later.csv'), today).signature).toBe(signature);
    expect(detectCsv(load('pending.csv'), today).signature).not.toBe(signature);
    // A mapping counts the lines above the names.
    expect(detect(`A title\n${load('signed.csv')}`).signature).not.toBe(signature);
    expect(detect('DATE , description,Amount,Balance\n2026-01-01,A,-1.00,2.00\n').signature).toBe(
      signature,
    );
  });
});

describe('reading the rows', () => {
  it('keeps the text, the accounts and the currencies apart', () => {
    const { rows, balances } = parseFixture('two-accounts.csv');
    expect(rows).toHaveLength(5);
    expect(rows[1]).toMatchObject({
      ...{ line: 3, accountKey: '0001#OBO', currency: 'CAD', date: '2026-03-14' },
      ...{ amount: -30_000, description: 'Cheque', checkNumber: '17', pending: false },
    });
    expect(rows[3]).toMatchObject({
      ...{ accountKey: '0002#OOD', currency: 'USD', amount: -1840 },
      description: 'Contactless purchase - 0000 HARBOUR OTTER DINER',
    });
    expect(balances).toEqual([]);
  });

  it('reads sizes in two columns, newest first, and leaves the totals out', () => {
    const { rows, balances, linesLeftOut } = parseFixture('debit-credit-day-first.csv');
    expect(rows.map(({ date, amount }) => [date, amount])).toEqual([
      ['2026-04-28', -8815],
      ['2026-04-14', -4500],
      ['2026-04-09', 120_000],
      ['2026-04-03', -5500],
    ]);
    expect(linesLeftOut).toBe(1);
    expect(balances).toEqual([
      { accountKey: '', currency: null, date: '2026-04-28', balance: 151_185 },
    ]);
  });

  it('reads decimal commas and categories', () => {
    const { rows, balances } = parseFixture('decimal-comma.csv');
    expect(rows[1]).toMatchObject({ amount: -108_417, category: 'Food and drink > Groceries' });
    expect(balances[0]).toMatchObject({ date: '2026-02-07', balance: 206_108 });
  });

  it('knows pending rows by their status', () => {
    expect(parseFixture('pending.csv').rows.map(({ pending }) => pending)).toEqual([
      ...[false, true, true],
    ]);
  });

  it('turns the amounts round, and the balance with them where it says what is owed', () => {
    const owed = 'Date,Name,Amount,Balance\n2026-01-02,A,5.00,105.00\n2026-01-03,B,7.00,112.00\n';
    const mapping = simpleMapping({ balance: 3, negate: true });
    const { rows, balances } = parseText(owed, mapping);
    expect(rows.map(({ amount }) => amount)).toEqual([-500, -700]);
    expect(balances[0]?.balance).toBe(-11_200);
    const held = owed.replace('105.00', '95.00').replace('112.00', '88.00');
    expect(parseText(held, mapping).balances[0]?.balance).toBe(8800);
  });

  it('does not trust a balance that disagrees with the amounts', () => {
    const text = 'Date,Name,Amount,Balance\n2026-01-02,A,5.00,1.00\n2026-01-03,B,7.00,2.00\n';
    const { balances, balanceDisagrees } = parseText(text, simpleMapping({ balance: 3 }));
    expect(balances).toEqual([]);
    expect(balanceDisagrees).toBe(true);
  });

  it('keeps what it cannot read as rows without a date or amount', () => {
    const text = 'Date,Name,Amount\n2026-02-30,A,1.00\n2026-01-03,B,x\n2026-01-04\n\n';
    const { rows } = parseText(text, simpleMapping());
    expect(rows).toMatchObject([
      { line: 2, date: null, amount: 100, description: 'A' },
      { line: 3, date: '2026-01-03', amount: null },
      { line: 4, date: '2026-01-04', amount: null, description: null },
    ]);
  });

  it('leaves an amount with "CR" or "DR" as it is, in every kind of mapping', () => {
    const text =
      'Date,Name,Debit,Credit\n2026-01-02,A,5.00 DR,\n2026-01-03,B,7.00 CR,\n2026-01-04,C,,9.00 CR\n2026-01-05,D,4.00,\n';
    const pair = { kind: 'debitCredit', debit: 2, credit: 3 } as const;
    const amountsOf = (...debits: string[]) =>
      parseText(
        `Date,Name,Debit,Credit\n${debits.map((debit) => `2026-01-02,A,${debit},\n`).join('')}`,
        simpleMapping({ amount: pair }),
      ).rows.map(({ amount }) => amount);
    // What a mark says about one amount goes for no other.
    expect(amountsOf('5.00 DR', '6.00 DR', '4.00')).toEqual([-500, -600, -400]);
    const signed = { kind: 'signed', column: 2 } as const;
    const typed = { kind: 'typed', column: 2, type: 1, out: ['A', 'B'], in: ['D'] } as const;
    const amounts = (mapping: Partial<CsvMapping>) =>
      parseText(text, simpleMapping(mapping)).rows.map(({ amount }) => amount);
    expect(amounts({ amount: pair })).toEqual([-500, 700, 900, -400]);
    expect(amounts({ amount: pair, negate: true })).toEqual([-500, 700, 900, 400]);
    expect(amounts({ amount: signed })).toEqual([-500, 700, null, 400]);
    expect(amounts({ amount: signed, negate: true })).toEqual([-500, 700, null, -400]);
    const words = { ...typed, out: [...typed.out], in: [...typed.in] };
    expect(amounts({ amount: words })).toEqual([-500, 700, null, 400]);
    expect(amounts({ amount: words, negate: true })).toEqual([-500, 700, null, -400]);
  });

  it('takes debits that all have a minus as money out, and refuses two amounts in a row', () => {
    const text = '2026-01-02,A,-5.00,\n2026-01-03,B,,7.00\n2026-01-04,C,-1.00,2.00\n';
    const amount = { kind: 'debitCredit', debit: 2, credit: 3 } as const;
    const { rows } = parseText(text, simpleMapping({ hasHeader: false, amount }));
    expect(rows.map((row) => row.amount)).toEqual([-500, 700, null]);
    // Some files write 0.00 in the other column.
    const zeros = parseText(
      '2026-01-02,A,5.00,0.00\n',
      simpleMapping({ hasHeader: false, amount }),
    );
    expect(zeros.rows[0]?.amount).toBe(-500);
  });

  it('does not read a zero for an amount it cannot read', () => {
    const amount = { kind: 'debitCredit', debit: 2, credit: 3 } as const;
    const text = '2026-01-02,A,12.345,0.00\n2026-01-03,B,5.00,-\n2026-01-03,C,0.00,0.00\n';
    const { rows } = parseText(text, simpleMapping({ hasHeader: false, amount }));
    expect(rows.map((row) => row.amount)).toEqual([null, -500, 0]);
    const perCurrency = { kind: 'perCurrency', columns: { CAD: 2, USD: 3 } } as const;
    const two = parseText(text, simpleMapping({ hasHeader: false, amount: perCurrency }));
    expect(two.rows.map((row) => row.amount)).toEqual([null, 500, null]);
  });

  describe('knows the currency that an amount names', () => {
    const read = (lines: string[], mapping: Partial<CsvMapping> = {}) =>
      parseText(`${lines.join('\n')}\n`, simpleMapping({ hasHeader: false, ...mapping }));
    const seen = (lines: string[], mapping?: Partial<CsvMapping>) =>
      read(lines, mapping).rows.map(({ currency, amount }) => [currency, amount]);

    it('in every kind of mapping, and a plain "$" names none', () => {
      const pair = { kind: 'debitCredit', debit: 2, credit: 3 } as const;
      const typed = { kind: 'typed', column: 2, type: 3, out: ['out'], in: ['in'] } as const;
      const words = { ...typed, out: [...typed.out], in: [...typed.in] };
      expect(seen(['2026-01-02,A,USD 12.34'])).toEqual([['USD', 1234]]);
      expect(seen(['2026-01-02,A,-C$12.34'])).toEqual([['CAD', -1234]]);
      expect(seen(['2026-01-02,A,$12.34'])).toEqual([[null, 1234]]);
      expect(seen(['2026-01-02,A,,US$5.00'], { amount: pair })).toEqual([['USD', 500]]);
      expect(seen(['2026-01-02,A,US$5.00,out'], { amount: words })).toEqual([['USD', -500]]);
    });

    it('and cannot read a row that names two', () => {
      const lines = [
        '2026-01-02,A,USD 1.00,CAD',
        '2026-01-03,B,USD 2.00,USD',
        '2026-01-04,C,3.00,CAD',
        '2026-01-05,D,CAD 4.00,US$',
        '2026-01-06,E,USD 5.00 CAD,',
        '2026-01-07,F,USD 6.00,EUR',
      ];
      expect(seen(lines, { currency: 3 })).toEqual([
        ...[
          ['CAD', null],
          ['USD', 200],
          ['CAD', 300],
          ['US$', null],
          [null, null],
        ],
        ['EUR', null],
      ]);
      const perCurrency = { kind: 'perCurrency', columns: { CAD: 2, USD: 3 } } as const;
      expect(
        seen(['2026-01-02,A,USD 1.00,', '2026-01-03,B,,US$2.00'], { amount: perCurrency }),
      ).toEqual([
        ['CAD', null],
        ['USD', 200],
      ]);
    });

    it('also from its balance, which has to be in the same one', () => {
      const lines = ['2026-01-02,A,-5.00,USD 60.00', '2026-01-03,B,-10.00,USD 50.00'];
      const { rows, balances } = read(lines, { balance: 3 });
      expect(rows.map(({ currency }) => currency)).toEqual(['USD', 'USD']);
      expect(balances).toMatchObject([{ currency: 'USD', balance: 5000 }]);
      const others = lines.map((line) => line.replace(',-', ',CAD -'));
      expect(read(others, { balance: 3 })).toMatchObject({
        rows: [{ amount: null }, { amount: null }],
        balances: [],
      });
    });

    it('and lets the balance of the other rows run on past it', () => {
      const lines = (...amounts: string[]) =>
        amounts.map((amount, i) => `2026-01-0${i + 2},A,${amount}`);
      const { balances, balanceDisagrees } = read(
        lines('-5.00,95.00', '-US$5.00,90.00', '-10.00,80.00', '30.00,110.00'),
        { balance: 3 },
      );
      expect(balanceDisagrees).toBe(false);
      expect(balances).toMatchObject([{ currency: null, date: '2026-01-05', balance: 11_000 }]);
      const last = read(lines('-5.00,95.00', '-10.00,85.00', '-US$5.00,80.00'), { balance: 3 });
      expect(last).toMatchObject({
        balanceDisagrees: false,
        balances: [{ currency: null, date: '2026-01-03', balance: 8500 }],
      });
    });

    it('for its own row and no other', () => {
      expect(seen(['2026-01-02,A,US$5.00', '2026-01-03,B,C$6.00', '2026-01-03,C,7.00'])).toEqual([
        ...[
          ['USD', 500],
          ['CAD', 600],
        ],
        [null, 700],
      ]);
    });
  });

  it('gives no closing balance when the newest row cannot be read', () => {
    const rows = ['2026-01-02,A,-5.00,60.00', '2026-01-03,B,-10.00,50.00'];
    const read = (last: string) =>
      parseText(
        `Date,Name,Amount,Balance\n${rows.join('\n')}\n${last}\n`,
        simpleMapping({ balance: 3 }),
      );
    expect(read('2026-01-04,E,-10.00,40.00').balances).toMatchObject([{ balance: 4000 }]);
    for (const last of [
      '2026-01-04,E,tbd,40.00',
      '2026-02-30,E,-10.00,40.00',
      '2026-01-04,E,-10.00,',
    ]) {
      expect(read(last), last).toMatchObject({ balances: [], balanceDisagrees: false });
    }
    // The newest row of a second currency does not count for the first.
    const amount = { kind: 'perCurrency', columns: { CAD: 2, USD: 3 } } as const;
    const text = '2026-01-02,A,-5.00,,60.00\n2026-01-03,B,-10.00,,50.00\n2026-01-04,E,,9.00,9.00\n';
    const mapping = simpleMapping({ hasHeader: false, amount, balance: 4 });
    expect(parseText(text, mapping).balances).toMatchObject([{ currency: 'CAD', balance: 5000 }]);
    const unread = text.replace(',9.00,9.00', 'tbd,,9.00');
    expect(parseText(unread, mapping).balances).toEqual([]);
  });

  it('does not take a zero in one column for an amount it cannot read in the other', () => {
    const amount = { kind: 'debitCredit', debit: 2, credit: 3 } as const;
    const text = '2026-01-02,A,0.00,tbd\n2026-01-03,B,tbd,0.00\n2026-01-03,C,0.00,6.00\n';
    const { rows } = parseText(text, simpleMapping({ hasHeader: false, amount }));
    expect(rows.map((row) => row.amount)).toEqual([null, null, 600]);
  });

  it('reads a file with Windows line ends whose last line has none, after a cell in quotes', () => {
    const text = 'Date,Name,Amount\r\n2026-01-02,"A","-5.00"\r\n2026-01-03,"B","-6.00"\n';
    expect(readTable(text, ',')).toEqual([
      ...[
        ['Date', 'Name', 'Amount'],
        ['2026-01-02', 'A', '-5.00'],
        ['2026-01-03', 'B', '-6.00'],
      ],
      [''],
    ]);
  });

  it('refuses a quote that is never closed', () => {
    expect(() => readTable('Date,Name\n2026-01-01,"A\n2026-01-02,B\n', ',')).toThrow('quot');
  });

  it('refuses a quote that makes one cell of several rows', () => {
    const rows = (first: string, second: string, day = '2026-01-0') =>
      `Date,Name,Amount\n${day}1,${first},-5.00\n${day}2,${second},-6.00\n${day}3,C,-7.00\n`;
    expect(() => readTable(rows('"5" PIPE', '"B"'), ',')).toThrow('quote in line 2');
    expect(() => readTable(rows('"5 PIPE', 'CAFE 3"'), ',')).toThrow('quote in line 2');
    // Also with the days in words, or none that can be read.
    for (const day of ['Jan 2026 1', '2 Jan 202', 'Pending ']) {
      expect(() => readTable(rows('"5 PIPE', 'CAFE 3"', day), ','), day).toThrow('quote in line 2');
    }
    // And without an amount to go by.
    const tbd = rows('"5 PIPE', 'CAFE 3"').replaceAll('-5.00', 'tbd');
    expect(() => readTable(tbd, ',')).toThrow('quote in line 2');
    // Text over two lines is fine, and so is a quote that harms nothing.
    expect(readTable(rows('"PIPE\nWORKS, LOWER"', 'B'), ',')).toHaveLength(5);
    expect(readTable(rows('5" PIPE', 'B'), ',')).toHaveLength(5);
  });

  it('refuses files with too many columns or lines before it reads them', () => {
    withinTime(2000, () => {
      expect(() => detect(`Date,Name,Amount\n${','.repeat(10_000_000)}\n`)).toThrow('columns');
      expect(() => detect(`Date,Name,Amount\n${'\n'.repeat(10_000_000)}`)).toThrow(
        'too many lines',
      );
    });
    withinTime(500, () => {
      expect(() => readTable(`Date,Name,Amount\n${'\r'.repeat(10_000_000)}`, ',')).toThrow(
        'too many lines',
      );
    });
    // Two characters can be one line end.
    expect(() => readTable('\r\n'.repeat(300_000), ',')).toThrow('more than 50,000 lines');
  });

  it('counts the text in quotes as one cell, however many commas it has', () => {
    for (const note of ['a,'.repeat(6000), `${'a,'.repeat(3000)}""b"",${'a,'.repeat(6000)}`]) {
      const text = `Date,Name,Amount\n2026-01-02,"${note}",-5.00\n2026-01-03,B,-6.00\n`;
      expect(readTable(text, ',')[1]).toHaveLength(3);
      expect(parseText(text, detect(text).mapping).rows).toMatchObject([
        { amount: -500 },
        { amount: -600 },
      ]);
    }
    // With another mark between the cells, commas are only text.
    const text = `Date;Name;Amount\n2026-01-02;${'a,'.repeat(6000)};-5.00\n`;
    expect(detect(text).mapping).toMatchObject({ delimiter: ';' });
    expect(() => readTable(text, ',')).toThrow('too many columns');
    // A quote within a cell does not open one.
    expect(() => readTable(`A" ${'a,'.repeat(6000)}"\n`, ',')).toThrow('too many columns');
  });

  it('reads as many rows as the limit says, and not one more', () => {
    const rows = (count: number) =>
      `Date,Name,Amount\n${'2026-01-02,A,-5.00\n'.repeat(count)}\nTotal,,-5.00\n`;
    expect(parseText(rows(50_000), simpleMapping()).rows).toHaveLength(50_000);
    expect(() => parseText(rows(50_001), simpleMapping())).toThrow('more than 50,000 lines');
    expect(() => detect(rows(50_001))).toThrow('more than 50,000 lines');
  });

  it('follows the balance of each account in time that grows with the rows', () => {
    // Letters are kept as they are, so no two of these can end up as one account.
    const letters = (i: number) =>
      [...`${i}`.padStart(5, '0')].map((digit) => 'ABCDEFGHIJ'[Number(digit)]).join('');
    const rows = Array.from(
      { length: 40_000 },
      (_, i) => `2026-01-02,A,-5.00,${letters(i)},100.00`,
    );
    const text = `Date,Name,Amount,Account Number,Balance\n${rows.join('\n')}\n`;
    expect(withinTime(8000, () => detect(text)).questions).toHaveLength(40_000);
  });
});

describe('every line with money is read or named', () => {
  const unread = (
    text: string,
    change: Partial<CsvMapping> = {},
    kind: 'cash' | 'credit' = 'cash',
  ) => {
    const mapping = { ...detect(text, kind).mapping, ...change };
    const table = readTable(text, mapping.delimiter);
    const { questions } = examine(table, mapping, today, kind);
    const { rows, linesLeftOut } = parseCsv(table, mapping);
    const question = questions.find(({ about }) => about === 'rows');
    return {
      ...{ lines: question?.lines ?? [], count: question?.rows ?? 0, linesLeftOut },
      amounts: rows.map(({ amount }) => amount),
    };
  };
  const file = (...lines: string[]) => `${lines.join('\n')}\n`;

  it('when a comma without quotes moves the cells', () => {
    const rows = ['2026-01-02,A,,-5.00', '2026-01-03,SHOP, INC,1002,-20.00', '2026-01-04,C,,-6.00'];
    const text = file('Date,Description,Cheque,Amount', ...rows);
    expect(unread(text)).toMatchObject({ amounts: [-500, null, -600], lines: [3], count: 1 });
    // Nor is the balance in such a row one.
    const held = ['2026-01-02,A,-5.00,95.00', '2026-01-03,SHOP, INC,-20.00,75.00'];
    const balanced = file('Date,Name,Amount,Balance', ...held, '2026-01-04,C,-6.00,69.00');
    expect(unread(balanced)).toMatchObject({ lines: [3], amounts: [-500, null, -600] });
    expect(detect(balanced).questions.map(({ reason }) => reason)).toEqual(['unread', 'unproven']);
    // They say nothing about the columns either, however many there are.
    const most = held
      .slice(1)
      .concat('2026-01-05,SHOP, LTD,-1.00,68.00', '2026-01-06,D,-2.00,66.00');
    expect(detect(file('Date,Name,Paid,Balance', ...most)).mapping).toMatchObject({
      ...{ payee: [1], balance: 3, amount: { kind: 'signed', column: 2 } },
    });
    // A decimal comma does so in every row.
    const commas = file('Date,Name,Amount', '2026-01-02,A,-12,50', '2026-01-03,B,-7,25');
    expect(unread(commas)).toMatchObject({ amounts: [null, null], lines: [2, 3], count: 2 });
    // With an empty cell at the end nothing stands beyond the names, and the column is a question.
    const blank = file('Date,Name,Cheque,Amount,Notes', '2026-01-02,SHOP, INC,1002,-20.00,');
    const { questions, mapping } = detect(blank);
    expect(mapping.amount).toMatchObject({ kind: 'signed' });
    expect(questions).toContainEqual(expect.objectContaining({ about: 'amount', lines: [2] }));
    // Without names, the other rows say how many there are.
    const plain = ['2026-01-02,A,-5.00', '2026-01-03,SHOP, INC,-20.00', '2026-01-04,C,-6.00'];
    expect(unread(file(...plain))).toMatchObject({ amounts: [-500, null, -600], lines: [2] });
  });

  it('when a quote joins cells', () => {
    const rows = ['2026-01-02,"A,-5.00,"95.00"', '2026-01-03,B,-7.00,88.00'];
    expect(unread(file('Date,Name,Amount,Balance', ...rows))).toMatchObject({ lines: [2] });
    const wider = rows.map((row, i) => (i === 0 ? `${row},,` : row));
    expect(unread(file('Date,Name,Amount,Balance', ...wider))).toMatchObject({ lines: [2] });
    // Or when one is missing.
    const short = file('Date,Name,Amount,Balance', '2026-01-02,20', ...rows.slice(1));
    expect(unread(short)).toMatchObject({ lines: [2] });
    // Such a row, taken for the names, has as many cells as the next one like it.
    const joined = ['2026-01-02,"A,"-5.00",95.00', '2026-01-03,"B,"-7.00",88.00'];
    const torn = file('Date,Name,Paid,Balance', ...joined, '2026-01-04,CAFE,-8.00,80.00');
    const mapping = { ...detect(torn).mapping, skipRows: 1 };
    expect(examine(readTable(torn, ','), mapping, today, 'cash').questions).toMatchObject([
      { about: 'rows', lines: [2, 4] },
      { about: 'amount', reason: 'contradicted', lines: [3] },
      { about: 'sign' },
    ]);
  });

  it('when a decimal comma tears a number in brackets', () => {
    const rows = ['02/01/2026,OTTER 12,(12,00),,x', '03/01/2026,PUFFIN,(642,91),"3.170,32",x'];
    const text = file('Date,Name,Size,Then,Way', ...rows);
    const read = simpleMapping({
      ...{ skipRows: 1, hasHeader: false, dateOrder: 'DMY', decimal: ',' },
      amount: { kind: 'signed', column: 4 },
    });
    const { questions } = examine(readTable(text, ','), read, today, 'cash');
    expect(questions).toContainEqual({ about: 'rows', reason: 'unread', lines: [2], rows: 1 });
    expect(questions).toContainEqual({
      ...{ about: 'amount', reason: 'contradicted', lines: [3], rows: 1 },
    });
  });

  it('when a quote joins a name with a number that has a decimal comma', () => {
    const { mapping, questions } = detect(',"15/12/2024","HOLLOW OAK,"277,60 CR","695,40"\n');
    expect(mapping.amount).toEqual({ kind: 'signed', column: 3 });
    expect(questions).toContainEqual(
      expect.objectContaining({ about: 'amount', reason: 'contradicted', lines: [1] }),
    );
    // Not for a name that only has quotes in it.
    const named = file('Date,Name,Amount', '2026-01-02,"5 ""PIPE"", INC",-5.00');
    expect(detect(named).questions.map(({ about }) => about)).toEqual(['sign']);
  });

  it('when it was taken for a title, whatever else is in the cell', () => {
    const rows = [
      '2024-02-10,"OAK,Pending,20.00,"0.00",,',
      '2024-02-08,ELM,Posted,1.00,0.00,1.00,',
    ];
    expect(detect(file(...rows)).mapping.skipRows).toBe(1);
    expect(unread(file(...rows))).toMatchObject({ lines: [1] });
  });

  it('when its amount is a word, or stands where the day is looked for', () => {
    const rows = ['2026-01-02,A,,12.00', '2026-01-03,B,1.50,13.00', '2026-01-04,C,1.50,tbd'];
    const table = readTable(file('Date,Name,Fee,Came', ...rows), ',');
    const ask = (changes: object) => {
      const mapping = simpleMapping({ amount: { kind: 'signed', column: 3 }, ...changes });
      return examine(table, mapping, today, 'cash').questions;
    };
    const fee = ask({ amount: { kind: 'signed', column: 2 } });
    expect(fee).toContainEqual({ about: 'rows', reason: 'unread', lines: [2], rows: 1 });
    expect(fee).toContainEqual({ about: 'amount', reason: 'several', lines: [3, 4], rows: 2 });
    const late = file('Date,Name,Fee,Came', ...rows)
      .replace('12.00', 'x')
      .replace('tbd', '9.00');
    const { questions } = examine(
      readTable(late, ','),
      {
        ...simpleMapping({ amount: { kind: 'signed', column: 2 } }),
      },
      today,
      'cash',
    );
    expect(questions).toContainEqual({ about: 'rows', reason: 'unread', lines: [2], rows: 1 });
    expect(ask({ date: 3, amount: { kind: 'signed', column: 2 } })).toContainEqual(
      expect.objectContaining({ about: 'rows', lines: [2, 3, 4] }),
    );
    // A row that is short a cell has it there, and nowhere else.
    const short = ['1/3/2026,A,Posted,1/2/2026,-5.00', '1/4/2026,B,Posted,1/3/2026,-6.00'];
    const moved = file(...short, 'Pending,C,Posted,400.00');
    const mapping = simpleMapping({
      ...{ hasHeader: false, date: 3, dateOrder: 'MDY', amount: { kind: 'signed', column: 4 } },
    });
    expect(examine(readTable(moved, ','), mapping, today, 'cash').questions).toContainEqual({
      ...{ about: 'rows', reason: 'unread', lines: [3], rows: 1 },
    });
  });

  it('when an amount and its balance change places and still add up', () => {
    const rows = [
      '2026-01-02|CAFE|400.00|469.06|89.25|',
      '2026-01-03|SHOP| INC|336.88|132.18|612.67|',
    ];
    const text = file('Date|Name|Money out|Balance|Original amount|Notes', ...rows);
    const amount = { kind: 'signed', column: 4 } as const;
    const mapping = { ...detect(text).mapping, amount, balance: 3 };
    const about = (some: string) =>
      examine(readTable(some, '|'), mapping, today, 'cash').questions.filter(
        (question) => question.about === 'amount' && question.lines.includes(3),
      );
    expect(about(text).map(({ reason }) => reason)).toContain('contradicted');
    // One more mark at the end of every row moves nothing.
    const longer = ['2026-01-02|CAFE||469.06|89.25||', '2026-01-03|SHOP||336.88|132.18||'];
    expect(about(file(text.split('\n')[0] ?? '', ...longer))).toEqual([]);
  });

  it('when another column holds it', () => {
    // Cheques as numbers, a type that is not given, and a word for an amount.
    const cheques = ['2026-01-02,A,20,,80', '2026-01-03,B,,30,110', '2026-01-04,C,,5,115'];
    const deposits = { amount: { kind: 'signed', column: 3 }, checkNumber: 2 } as const;
    const text = file('Date,Description,Cheque,Deposits,Balance', ...cheques);
    expect(unread(text, deposits)).toMatchObject({ amounts: [null, 3000, 500], lines: [2] });
    const typed = ['2026-01-02,A,Debit,5.00', '2026-01-03,B,,6.00', '2026-01-04,C,Credit,7.00'];
    expect(unread(file('Date,Name,Type,Amount', ...typed))).toMatchObject({ lines: [3], count: 1 });
    const words = ['2026-01-02,A,tbd', '2026-01-03,B,6.00', '2026-01-04,C,'];
    expect(unread(file('Date,Name,Amount', ...words))).toMatchObject({ lines: [2, 4], count: 2 });
  });

  it('when the cell with the amount is damaged, whatever its column is called', () => {
    for (const cell of ['tbd', 'N/A', '#REF!', '?', 'unknown', '1.2.3']) {
      const rows = [
        `2026-01-02,A,${cell},,`,
        `2026-01-03,B,${cell},,1097.46`,
        '2026-01-04,C,,541.94,',
      ];
      // No name says that the third column has money too.
      for (const text of [file(...rows), file('When,What,Gone,Came,Then', ...rows)]) {
        const first = text.startsWith('2026') ? 1 : 2;
        const found = unread(text);
        expect(found.lines, text).toContain(first);
        expect(found.amounts[0], text).toBeNull();
      }
      // Most of them can be damaged, and the balance is the only number then.
      const most = [
        `2026-01-05,A,#REF!,75.00`,
        `2026-01-04,B,${cell},80.00`,
        '2026-01-03,C,-4.00,',
      ];
      const { questions } = detect(file('When,What,Size,After', ...most));
      const named = questions.filter(({ about }) => about === 'amount' || about === 'rows');
      expect(named.flatMap(({ lines }) => lines)).toEqual(expect.arrayContaining([2, 3]));
    }
  });

  it('or the whole column is, and the balance is the only number', () => {
    const several = (text: string, change: Partial<CsvMapping> = {}) => {
      const mapping = { ...detect(text).mapping, ...change };
      const { questions } = examine(readTable(text, ','), mapping, today, 'cash');
      return questions.find(({ about }) => about === 'amount')?.reason;
    };
    const all = ['2026-01-05,A,#REF!,75.00', '2026-01-04,B,#REF!,80.00'];
    expect(several(file(...all))).toBe('several');
    expect(several(file('When,What,Size,After', ...all))).toBe('several');
    // The balance can even be called an amount, next to columns with a few numbers.
    const rows = ['2026-01-05,A,0.00,1250.00,', '2026-01-04,B,x,x,3921.80', '2026-01-03,C,x,x,'];
    expect(several(file('When,What,Left,Came,Amount', ...rows))).toBe('several');
    // Or to one above the start.
    const above = ['2026-01-05,A,-5.00,75.00', '2026-01-04,B,tbd,80.00', '2026-01-03,C,tbd,82.00'];
    const value = file('When,What,Reference,Value', ...above);
    expect(several(value, { skipRows: 1, amount: { kind: 'signed', column: 3 } })).toBe('several');
    // Where that column has nothing, the balance is still not what the row moved.
    const half = ['2026-01-05,A,,75.00', '2026-01-04,B,-5.00,'];
    const then = { amount: { kind: 'signed', column: 3 }, balance: null } as const;
    expect(several(file('When,What,Size,After', ...half), then)).toBe('several');
    // The only column with numbers is the one, when every other column has a use.
    expect(several(file('When,What,Size', '2026-01-05,A,5.00', '2026-01-04,B,6.00'))).toBe(
      undefined,
    );
  });

  it('when a row with a day has no amount at all, but for a balance', () => {
    const rows = ['2026-01-02,A,-5.00,95.00', '2026-01-03,B,,', '2026-01-04,Interest,-,95.00'];
    const text = file(
      ...['Date,Name,Amount,Balance', '2026-01-01,Opening balance,,100.00', ...rows],
      ...['2026-01-05,BALANCE FORWARD,,95.00', '2026-01-05,Closing balance,,95.00'],
    );
    expect(unread(text)).toMatchObject({ lines: [4, 5], count: 2, linesLeftOut: 0 });
    // Also when the day does not exist, or not in the order that was chosen.
    expect(unread(text.replace('01-03', '02-30'))).toMatchObject({ lines: [4, 5] });
    expect(unread(text, { dateOrder: 'DMY' }).lines).toContain(4);
    // The days can be words, and other texts can come first.
    const worded = text.replaceAll('2026-01-0', 'Jan 0').replaceAll(/^(Jan 0\d)/gm, 'Main,$1 2026');
    expect(unread(worded.replace('Date', 'Branch,Date'))).toMatchObject({ lines: [4, 5] });
  });

  it('when another column than the one with the days was chosen', () => {
    const rows = ['2026-01-02,PUFFIN 12,n.a.,,Credit', '2026-01-03,CAFE,,-5.00,Credit'];
    const text = file('Date,Name,Spent,Amount,Type', ...rows, 'As of,,,,');
    const amount = { kind: 'signed', column: 3 } as const;
    for (const date of [1, 4]) expect(unread(text, { date, amount }).lines).toEqual([2, 3]);
  });

  it('when the first row of a file without names has no day', () => {
    const rows = ['2026-01-03,B,-6.00', '2026-01-04,C,-7.00'];
    for (const first of ['tbd,A,-5.00', ',A,-5.00', 'tbd,SHOP, INC,-5.00', 'A,-5.00']) {
      const text = file('Statement of transactions', first, ...rows);
      expect(unread(text), first).toMatchObject({ lines: [2], amounts: [-600, -700] });
    }
    // Two of them, or one whose amount is damaged as well.
    const two = file('tbd,SHOP, INC,-5.00', 'tbd,SHOP, INC,-4.00', ...rows);
    expect(unread(two)).toMatchObject({ lines: [1, 2] });
    const both = file('3 May 2026,"SHOP, INC",N/A', '3 May 2026,SHOP, INC,N/A', ...rows);
    expect(unread(both)).toMatchObject({ lines: [1, 2] });
    // What is no day is no second one either.
    expect(unread(both.replaceAll('N/A', '1.2.3'))).toMatchObject({ lines: [1, 2] });
    expect(unread(file('From,2026-01-01,to,2026-01-31', ...rows))).toMatchObject({ lines: [] });
    expect(unread(file('For the owner,2026', 'Statement', ...rows))).toMatchObject({ lines: [] });
  });

  it('when only the name of a column says that it holds the money', () => {
    // Commas without quotes move the cells of all other rows, so words stand under "Amount".
    const moved = ['1,50,2026-01-04,A,Purchase,12,00', '0,00,2026-01-03,B,Deposit,99,00'];
    const text = file('Fee,Date,Name,Type,Amount', '"1,00",2026-01-05,C,Purchase,tbd', ...moved);
    const typed: CsvMapping['amount'] = {
      kind: 'typed',
      column: 0,
      type: 3,
      out: ['Purchase'],
      in: ['Deposit'],
    };
    const mapping = simpleMapping({ date: 1, payee: [2], amount: typed, decimal: ',' });
    expect(examine(readTable(text, ','), mapping, today).questions).toContainEqual(
      expect.objectContaining({ about: 'amount', reason: 'several', lines: [2] }),
    );
    const perCurrency = ['2026-01-05,C,tbd,', '2026-01-04,A,12,00,', '2026-01-03,B,99,00,'];
    const amount = { kind: 'perCurrency', columns: { USD: 3 } } as const;
    expect(unread(file('Date,Name,CAD,USD', ...perCurrency), { amount }).lines).toContain(2);
    // Where the name says nothing either, the rows that are out of their places do.
    const strange = ['16/01/2026,A,tbd,-,"961,97"', '15/01/2026,B,5,00,-,966,97'];
    const last = '14/01/2026,C,400,00,-,971,97';
    const column = simpleMapping({ dateOrder: 'DMY', decimal: ',' });
    const left = { ...column, amount: { kind: 'signed', column: 4 } } as const;
    expect(
      examine(readTable(file('When,What,Left,Came,Then', ...strange, last), ','), left, today)
        .questions,
    ).toContainEqual(expect.objectContaining({ about: 'amount', reason: 'several', lines: [2] }));
    // The word for a direction is not an amount that is missing.
    const bill: CsvMapping['amount'] = { kind: 'typed', column: 3, type: 2, out: ['Bill'], in: [] };
    const placed = file('Date,Name,Debit or credit,Amount', '2026-01-05,C,Bill,5.00');
    const asked = examine(readTable(placed, ','), simpleMapping({ amount: bill }), today).questions;
    expect(asked.map(({ about }) => about)).toEqual(['sign']);
    const words = file('Date,Name,Debit or credit,Amount', '2026-01-05,C,Debit,5.00');
    const plain = simpleMapping({ amount: { kind: 'signed', column: 3 } });
    expect(examine(readTable(words, ','), plain, today).questions).not.toContainEqual(
      expect.objectContaining({ about: 'amount' }),
    );
  });

  it('when there is no day', () => {
    const rows = [
      ...['2026-01-02,A,-5.00', 'Pending,B,-6.00', '2026-02-30,C,-7.00', ',D,-8.00'],
      ...['2026-01-03,E,-5.00', '2026-01-04,F,-5.00'],
    ];
    const text = file('Date,Name,Amount', ...rows, 'Remark,,', 'Total,,-26.00');
    expect(unread(text)).toMatchObject({ lines: [3, 4, 5], linesLeftOut: 4 });
    // A column of text was chosen for the days.
    expect(unread(text, { date: 1 })).toMatchObject({ lines: [2, 3, 4, 5, 6, 7], amounts: [] });
    // Without any, the question about the column names the lines.
    const mapping = simpleMapping({ date: null });
    expect(examine(readTable(text, ','), mapping, today).questions).toContainEqual(
      expect.objectContaining({ about: 'date', reason: 'missing', lines: [2, 3] }),
    );
  });

  it('when a mapping counts too many lines above the rows', () => {
    const text = file('Date,Name,Amount', '2026-01-02,A,-5.00', '2026-01-03,B,-6.00');
    expect(unread(text, { skipRows: 1 })).toMatchObject({ lines: [2], linesLeftOut: 1 });
    expect(unread(text, { skipRows: 2 })).toMatchObject({ lines: [2, 3], linesLeftOut: 2 });
    const only = file('Date,Name,Amount,Fee', '2026-01-02,A,,5.00');
    expect(unread(only, { skipRows: 1 })).toMatchObject({ lines: [2], amounts: [] });
    for (const day of ['Jan 5, 2026', '"January 5, 2026"', '2026-01-02 14:05', '5-Jan-2026']) {
      const written = text.replace(
        '2026-01-02',
        day.includes(', ') ? `"${day.replaceAll('"', '')}"` : day,
      );
      expect(unread(written, { skipRows: 1 }), day).toMatchObject({ lines: [2], linesLeftOut: 1 });
    }
    // Damaged rows are named too, whether they stand in for the names or above those.
    for (const row of ['2026-01-02,A,tbd', 'tbd,A,-5.00', ',A,-5.00']) {
      const damaged = file('Date,Name,Amount', row, '2026-01-03,B,-6.00', '2026-01-04,C,-7.00');
      expect(unread(damaged, { skipRows: 1 }).lines, row).toEqual([2]);
      const wider = damaged.replaceAll('\n', ',x\n');
      expect(unread(wider, { skipRows: 2 }).lines, row).toEqual([2, 3]);
    }
    // Rows that are out of their places are as wide as no other.
    const torn = file('Date,Name,Amount', 'tbd,SHOP, INC,-5.00', '2026-01-03,B,-6.00');
    expect(unread(torn, { skipRows: 1 }).lines).toEqual([2]);
    for (const cell of ['5', 'tbd']) {
      const text = file(
        'Date,Name,Amount',
        `"Jan 2, 2026",SHOP, INC,${cell}`,
        'Jan 3 2026,B,-6.00',
      );
      expect(unread(text, { skipRows: 2, hasHeader: false }).lines, cell).toEqual([2]);
    }
    const twice = file(
      ...['Date,Posted,Name,Amount', '2026-01-02,2026-01-03,A,tbd', '2026-01-03,2026-01-04,B,tbd'],
      ...['2026-01-04,2026-01-05,C,-6.00', '2026-01-05,2026-01-06,D,-7.00'],
      '2026-01-06,2026-01-07,E,-8.00',
    );
    expect(unread(twice, { skipRows: 2 }).lines).toEqual([2, 3]);
    const plain = file('Date,Name,Amount,Fee', '?,A,400,1', '2026-01-03,B,500,1');
    expect(unread(plain, { skipRows: 1 }).lines).toEqual([2]);
    // Titles are not rows, and neither is a period.
    const titled = file(
      'Period,2026-01-01,2026-01-31',
      'For the owner',
      ...text.trim().split('\n'),
    );
    expect(unread(titled)).toMatchObject({ lines: [], linesLeftOut: 0 });
  });

  it('naming the first fifty', () => {
    const rows = Array.from({ length: 60 }, () => '2026-01-02,A,tbd');
    const { lines, count } = unread(file('Date,Name,Amount', ...rows, '2026-01-02,A,5.00'), {
      amount: { kind: 'signed', column: 2 },
    });
    expect([lines.length, count]).toEqual([50, 60]);
  });
});
