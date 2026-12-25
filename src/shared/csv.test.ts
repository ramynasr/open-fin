import Papa from 'papaparse';
import { describe, expect, it } from 'vitest';
import { csvLine, csvStart, readCsvText, toCsv } from './csv.ts';

describe('toCsv', () => {
  it('starts with a byte-order mark and ends each line with CRLF', () => {
    expect(
      toCsv([
        ['Épicerie', 'Lines'],
        ['a', 2],
      ]),
    ).toBe('\uFEFFÉpicerie,Lines\r\na,2\r\n');
  });

  it('writes the same bit by bit', () => {
    const rows = [
      ['Épicerie', '-Fees'],
      [{ amount: -5 }, null],
    ];
    expect(csvStart + rows.map(csvLine).join('')).toBe(toCsv(rows));
  });

  it('writes amounts with a dot and without separators, and leaves an empty cell for nothing', () => {
    const row = [{ amount: 123456789 }, { amount: -1205 }, { amount: 7 }, { amount: 0 }, null];
    expect(toCsv([row])).toBe('\uFEFF1234567.89,-12.05,0.07,0.00,\r\n');
  });

  it('quotes what holds a comma, a quote or a line break', () => {
    const cells = ['Fern, Moss & Co', 'The "Old" Mill', 'two\nlines', 'plain'];
    const text = toCsv([cells]);
    expect(text).toContain('"The ""Old"" Mill"');
    expect(Papa.parse(text.slice(1).trimEnd()).data).toEqual([cells]);
  });

  it('quotes a lone carriage return, and protects text that starts with a line break', () => {
    expect(csvLine(['old\rMac', '\r=1+1', '\n=1+1', '\r\n'])).toBe(
      `"old\rMac","'\r=1+1","'\n=1+1","'\r\n"\r\n`,
    );
  });

  it('gives back exactly what there was, whatever it starts with', () => {
    expect(['-Fees', "'-Fees", "''=1", "'tis", "'", '-'].map((cell) => csvLine([cell]))).toEqual(
      ["'-Fees", "''-Fees", "'''=1", "'tis", "'", "'-"].map((cell) => `${cell}\r\n`),
    );
    let state = 7;
    const below = (count: number) => {
      state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
      return Math.floor((state / 2 ** 32) * count);
    };
    const signs = [
      "'",
      "'",
      '=',
      '+',
      '-',
      '@',
      '\t',
      '\r',
      '\n',
      '"',
      ',',
      ';',
      ' ',
      'é',
      '1',
      'a',
    ];
    const text = () => Array.from({ length: below(7) }, () => signs[below(signs.length)]).join('');
    const rows = Array.from({ length: 5000 }, () => ['x', text(), text(), text()]);
    const { data } = Papa.parse<string[]>(toCsv(rows).slice(1), {
      delimiter: ',',
      newline: '\r\n',
      skipEmptyLines: true,
    });
    // No spreadsheet sees a formula in any of them.
    expect(data.flat().filter((cell) => /^[=+\-@\t\r\n]/.test(cell))).toEqual([]);
    expect(data.map((row) => row.map(readCsvText))).toEqual(rows);
  });

  it('keeps text that looks like a formula from running, and negative amounts as they are', () => {
    const names = ['=1+1', '+1 555', '-10% Shop', '@home', '\tTab', '=HYPERLINK("x","y")'];
    const [cells] = Papa.parse<string[]>(toCsv([names]).slice(1).trimEnd()).data;
    expect(cells).toEqual(names.map((name) => `'${name}`));
    expect(toCsv([[{ amount: -500 }, 'A-B', '1=1']])).toBe('\uFEFF-5.00,A-B,1=1\r\n');
  });
});
