import { describe, expect, it, vi } from 'vitest';
import { allocate, formatMoney, leadingFirst, parseMoney, toDecimal } from './money.ts';

describe('parseMoney', () => {
  it.each([
    ['12', 1200],
    ['12.5', 1250],
    ['.99', 99],
    ['$1,234.56', 123456],
    ['US$1,234.56', 123456],
    ['1 234,56 $', 123456],
    ['1\u202f234,56', 123456],
    ['1.234,56', 123456],
    ['1,234', 123400],
    ['1,234,567.8', 123456780],
    ['1 234 567', 123456700],
    ['1\u00a0234 567,89', 123456789],
    ['1.234.567,89', 123456789],
    ['0,12', 12],
    ['1234567.89', 123456789],
    ['-45.10', -4510],
    ['\u221245.10', -4510],
    ['$-45.10', -4510],
    ['(45.10)', -4510],
    ['+3', 300],
    ['-$45.10', -4510],
    ['$12.34 CAD', 1234],
    ['CAD $100', 10000],
    ['100 USD', 10000],
    ['(1 234,56 $)', -123456],
    ['0.00', 0],
  ])('reads %s as %i minor units', (text, minor) => expect(parseMoney(text)).toBe(minor));

  it.each([
    '',
    '-',
    '$',
    'abc',
    '1.234',
    '12.345',
    '1,23,4',
    '1,2345',
    '1-2',
    '5$5',
    '$$5',
    '--5',
    '(-5)',
    '5 CAD CAD',
    '99999999999999999',
    // Groups that no one writes: a lost digit or decimal point, not a large amount.
    '0,123',
    '0 123',
    '0.123,45',
    '012,345',
    '1234 567',
    '1234,567',
    '1,234 567',
    '1 234,567.89',
    '1.234 567,89',
    '1 234 56',
    'CAD US$5',
    'US$5 CAD',
  ])('rejects %j instead of guessing', (text) => expect(parseMoney(text)).toBeNull());
});

describe('parseMoney for one currency', () => {
  it.each(['50', '$50', 'CAD 50', 'CA$50', 'C$50', '50 cad'])('reads %s as CAD', (text) => {
    expect(parseMoney(text, 'CAD')).toBe(5000);
  });

  it.each(['US$50', '50 USD', 'usd 50'])('refuses %s as CAD', (text) => {
    expect(parseMoney(text, 'CAD')).toBeNull();
    expect(parseMoney(text, 'USD')).toBe(5000);
  });
});

describe('formatMoney', () => {
  it('shows each currency in the Canadian style', () => {
    expect(formatMoney(123456, 'CAD')).toBe('$1,234.56');
    expect(formatMoney(-5, 'USD')).toBe('-US$0.05');
  });

  it('can hide cents and always show the sign', () => {
    expect(formatMoney(123456, 'CAD', { cents: false })).toBe('$1,235');
    expect(formatMoney(500, 'CAD', { sign: 'always' })).toBe('+$5.00');
    expect(formatMoney(-500, 'CAD', { sign: 'never' })).toBe('$5.00');
  });

  it('has no sign on an amount that rounds to zero', () => {
    expect(formatMoney(-30, 'CAD', { cents: false })).toBe('$0');
    expect(formatMoney(0, 'CAD', { sign: 'always' })).toBe('$0.00');
  });

  it('says no currency when none is known', () => {
    expect(formatMoney(-123456, undefined)).toBe('-1,234.56');
    expect(formatMoney(500, undefined, { cents: false, sign: 'always' })).toBe('+5');
  });

  it('keeps every cent of a very large amount', () => {
    expect(formatMoney(Number.MAX_SAFE_INTEGER, 'CAD')).toBe('$90,071,992,547,409.91');
  });
});

it('makes a formatter once for each way to show an amount', () => {
  const ways = [{}, { cents: false }, { sign: 'always' }, { locale: 'fr-CA' }] as const;
  const show = () => ways.map((way) => formatMoney(123456, 'CAD', way));
  const first = show();
  expect(new Set(first).size).toBe(4);
  const made = vi.spyOn(Intl, 'NumberFormat');
  expect(show()).toEqual(first);
  expect(made).not.toHaveBeenCalled();
  made.mockRestore();
});

it('writes plain decimal text', () => {
  expect([0, 5, -5, 1200, -123456789].map(toDecimal)).toEqual([
    '0.00',
    '0.05',
    '-0.05',
    '12.00',
    '-1234567.89',
  ]);
});

describe('allocate', () => {
  it('hands the leftover cents to the largest remainders', () => {
    expect(allocate(10000, [1, 1, 1])).toEqual([3334, 3333, 3333]);
    expect(allocate(100, [1, 2, 3])).toEqual([17, 33, 50]);
  });

  it('keeps the sign of money out', () => {
    expect(allocate(-1000, [1, 1, 1])).toEqual([-334, -333, -333]);
  });

  it('gives nothing to a zero weight', () => {
    expect(allocate(5, [0, 1])).toEqual([0, 5]);
  });

  it('is exact where floating point would drift', () => {
    const parts = allocate(Number.MAX_SAFE_INTEGER, [3, 3, 1]);
    expect(parts.reduce((sum, part) => sum + BigInt(part), 0n)).toBe(9007199254740991n);
  });

  it('refuses weights that cannot share anything', () => {
    expect(() => allocate(100, [])).toThrow(RangeError);
    expect(() => allocate(100, [0, 0])).toThrow(RangeError);
    expect(() => allocate(100, [2, -1])).toThrow(RangeError);
  });
});

it('puts first the currencies with something to show, then the default one', () => {
  expect(leadingFirst(() => false)).toEqual(['CAD', 'USD']);
  expect(leadingFirst(() => true)).toEqual(['CAD', 'USD']);
  expect(leadingFirst((currency) => currency === 'USD')).toEqual(['USD', 'CAD']);
  // The default of the owner leads among equals, but never without a figure while another has one.
  expect(leadingFirst(() => true, 'USD')).toEqual(['USD', 'CAD']);
  expect(leadingFirst((currency) => currency === 'CAD', 'USD')).toEqual(['CAD', 'USD']);
});
