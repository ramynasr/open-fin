import { expect, it } from 'vitest';
import { currenciesIn, detectDateOrder, detectDecimal, parseAmount, parseDate } from './values.ts';

it.each([
  ['2026-03-05', 'YMD', '2026-03-05'],
  ['2026/3/5', 'YMD', '2026-03-05'],
  ['20260305', 'YMD', '2026-03-05'],
  ['2026-03-05T10:31:00Z', 'YMD', '2026-03-05'],
  ['3/5/2026', 'MDY', '2026-03-05'],
  ['3/5/2026', 'DMY', '2026-05-03'],
  ['05.03.26', 'DMY', '2026-03-05'],
  ['05/03/98', 'DMY', '1998-03-05'],
  ['26-01-14', 'YMD', '2026-01-14'],
  ['2026-01-2014', 'YMD', null],
  ['24 Dec 2026', 'YMD', '2026-12-24'],
  ['Dec 24, 2026', 'DMY', '2026-12-24'],
  ['24-DEC-26 18:05', 'MDY', '2026-12-24'],
  ['2 févr. 2026', 'DMY', '2026-02-02'],
  ['1 juil. 2026', 'DMY', '2026-07-01'],
  ['1 juin 2026', 'DMY', '2026-06-01'],
  ['31/02/2026', 'DMY', null],
  ['13/13/2026', 'MDY', null],
  ['Total', 'YMD', null],
  ['', 'YMD', null],
  ['12.50', 'DMY', null],
  ['99999999', 'YMD', null],
] as const)('reads the date %j as %s', (text, order, expected) => {
  expect(parseDate(text, order)).toBe(expected);
});

it.each([
  ['12.5', '.', 1250],
  ['-1,234.56', '.', -123_456],
  ['1 234,56', ',', 123_456],
  ['1\u202f234,56 $', ',', 123_456],
  ['-1.234,56', ',', -123_456],
  ['(45.00)', '.', -4500],
  ['45.00-', '.', -4500],
  ['\u221245.00', '.', -4500],
  ['$1,000', '.', 100_000],
  ['-$5.00', '.', -500],
  ['US$5.00', '.', 500],
  ['12.50 CR', '.', 1250],
  ['12.50 DR', '.', -1250],
  ['.75', '.', 75],
  ['12.5000', '.', 1250],
  ['0.00', '.', 0],
  ['-0.00', '.', 0],
  ['12.345', '.', null],
  ['1,23', '.', null],
  ['12.50.1', '.', null],
  ['', '.', null],
  ['-', '.', null],
  ['12 apples', '.', null],
  ['1e5', '.', null],
  ['99999999999999999999', '.', null],
] as const)('reads the amount %j with "%s"', (text, decimal, expected) => {
  expect(parseAmount(text, decimal)).toBe(expected);
});

it.each([
  ['USD 12.34', ['USD']],
  ['-US$5.00', ['USD']],
  ['5,00 $ usd', ['USD']],
  ['CAD $5.00', ['CAD']],
  ['(CA$5.00)', ['CAD']],
  ['C$5.00', ['CAD']],
  ['5.00 CAD DR', ['CAD']],
  ['USD 5.00 CAD', ['USD', 'CAD']],
  ['$5.00', []],
  ['5.00 CR', []],
  ['', []],
])('finds in %j the currencies %j', (text, expected) => {
  expect([...currenciesIn(text)]).toEqual(expected);
});

it('finds the decimal mark from the whole column', () => {
  expect(detectDecimal(['1,234', '12.50'])).toEqual({ decimal: '.', sure: true });
  expect(detectDecimal(['1.234', '12,50'])).toEqual({ decimal: ',', sure: true });
  expect(detectDecimal(['12', '1 200'])).toEqual({ decimal: '.', sure: true });
  // One, or a thousand.
  expect(detectDecimal(['1.000', '20'])).toEqual({ decimal: '.', sure: false });
});

it('finds the order of a date from the whole column', () => {
  const on = '2026-12-01';
  expect(detectDateOrder(['01/02/2026', '03/14/2026'], on)).toEqual({ order: 'MDY', sure: true });
  expect(detectDateOrder(['01/02/2026', '14/03/2026'], on)).toEqual({ order: 'DMY', sure: true });
  expect(detectDateOrder(['2026-01-02'], on)).toEqual({ order: 'YMD', sure: true });
  expect(detectDateOrder(['5 Jan 2026'], on)?.sure).toBe(true);
  expect(detectDateOrder(['nothing', 'here'], on)).toBeNull();
});

it('says so when both orders are possible, and guesses the likelier one', () => {
  const on = '2026-12-01';
  // Days that follow each other as day first would be months apart as month first.
  const daily = ['03/04/2026', '04/04/2026', '06/04/2026'];
  expect(detectDateOrder(daily, on)).toEqual({ order: 'DMY', sure: false });
  expect(detectDateOrder(['04/03/2026', '04/04/2026', '04/06/2026'], on)).toEqual({
    order: 'MDY',
    sure: false,
  });
  // With two digits, the year could come first too.
  expect(detectDateOrder(['26-01-14', '26-01-15', '26-01-17'], on)).toEqual({
    order: 'YMD',
    sure: false,
  });
  // The other order would lie in the future.
  expect(detectDateOrder(['02/05/2026'], '2026-03-01')).toEqual({ order: 'MDY', sure: false });
  // Equal numbers read the same either way.
  expect(detectDateOrder(['05/05/2026'], on)?.sure).toBe(true);
});
