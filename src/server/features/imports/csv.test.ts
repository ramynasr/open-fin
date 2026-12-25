import { describe, expect, it } from 'vitest';
import type { CsvMapping } from '../../../shared/imports.ts';
import { parseCsv, readTable } from './csv.ts';
import { decode } from './decode.ts';
import { detectCsv } from './detect.ts';
import { bytes, fixture, simpleMapping } from './testing.ts';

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
    expect(questions).toEqual([]);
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

  it('gives files with the same header the same signature', () => {
    const { signature } = detectCsv(load('signed.csv'), today, 'cash');
    expect(detectCsv(load('signed-later.csv'), today).signature).toBe(signature);
    expect(detectCsv(load('pending.csv'), today).signature).not.toBe(signature);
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
      ...{ line: 3, accountKey: '00000-1110001', currency: 'CAD', date: '2026-03-14' },
      ...{ amount: -30_000, description: 'Cheque', checkNumber: '17', pending: false },
    });
    expect(rows[3]).toMatchObject({
      ...{ accountKey: '00000-2220002', currency: 'USD', amount: -1840 },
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
    const rows = (first: string, second: string) =>
      `Date,Name,Amount\n2026-01-01,${first},-5.00\n2026-01-02,${second},-6.00\n2026-01-03,C,-7.00\n`;
    expect(() => readTable(rows('"5" PIPE', '"B"'), ',')).toThrow('quote in line 2');
    expect(() => readTable(rows('"5 PIPE', 'CAFE 3"'), ',')).toThrow('quote in line 2');
    // Text over two lines is fine, and so is a quote that harms nothing.
    expect(readTable(rows('"PIPE\nWORKS"', 'B'), ',')).toHaveLength(5);
    expect(readTable(rows('5" PIPE', 'B'), ',')).toHaveLength(5);
  });
});
