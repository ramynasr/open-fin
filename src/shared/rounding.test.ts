import { describe, expect, it } from 'vitest';
import { divide, shareOf } from './rounding.ts';

describe('divide', () => {
  it('rounds to the nearest whole number, halves away from zero', () => {
    expect([10, 11, 13, 14].map((amount) => divide(amount, 4))).toEqual([3, 3, 3, 4]);
    expect([-10, -11, -13, -14].map((amount) => divide(amount, 4))).toEqual([-3, -3, -3, -4]);
  });

  it('never gives a negative zero', () => {
    expect(Object.is(divide(-1, 4), 0)).toBe(true);
    expect(Object.is(divide(0, 4), 0)).toBe(true);
  });
});

describe('shareOf', () => {
  it.each([
    // Rounded to hundredths first, this would be 92.45, and then 92.5.
    ['92.447%', 92_447, 100_000, 9240],
    ['26.45%', 2645, 10_000, 2650],
    ['26.4499%', 264_499, 1_000_000, 2640],
    ['0.05%', 5, 10_000, 10],
    ['0.0499%', 499, 1_000_000, 0],
    ['a third', 1, 3, 3330],
    ['two thirds', 2, 3, 6670],
    ['all of it', 7, 7, 10_000],
    ['more than all', 3, 2, 15_000],
    ['nothing', 0, 7, 0],
    ['-92.447%', -92_447, 100_000, -9240],
    ['-26.45%', -2645, 10_000, -2650],
    ['-0.05%', -5, 10_000, -10],
  ])('rounds %s once, to a tenth of a percent', (_, part, whole, share) => {
    expect(shareOf(part, whole)).toBe(share);
  });

  it('is exact for every half, where a fraction would fall on either side', () => {
    for (let tenths = 0; tenths < 1000; tenths += 1) {
      const half = tenths * 10 + 5;
      expect(shareOf(half, 10_000), `${half} of 10,000`).toBe((tenths + 1) * 10);
    }
  });

  it('is exact for amounts of billions', () => {
    expect(shareOf(924_470_000_001, 1_000_000_000_000)).toBe(9240);
    expect(shareOf(924_500_000_000, 1_000_000_000_000)).toBe(9250);
    expect(shareOf(924_499_999_999, 1_000_000_000_000)).toBe(9240);
  });
});
