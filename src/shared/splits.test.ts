import { describe, expect, it } from 'vitest';
import { restOf, shareRest, withRest } from './splits.ts';

const sum = (amounts: (number | null)[]) =>
  amounts.reduce<number>((total, amount) => total + (amount ?? 0), 0);

describe('the rest of a split', () => {
  it('is what the parts leave of the amount, also when some go the other way', () => {
    expect(restOf(-1000, [-400, null])).toBe(-600);
    expect(restOf(-1000, [-1200, 200])).toBe(0);
    expect(restOf(300_000, [450_000, -120_000, -25_000])).toBe(-5000);
    expect(restOf(-1000, [])).toBe(-1000);
    expect(Object.is(restOf(-10, [-10]), 0)).toBe(true);
  });

  it('is shared among the empty parts to the cent', () => {
    expect(shareRest(-1000, [-1, null, null, null])).toEqual([-1, -333, -333, -333]);
    expect(shareRest(1000, [null, null, null])).toEqual([334, 333, 333]);
    expect(shareRest(-1000, [-1500, null])).toEqual([-1500, 500]);
  });

  it('never leaves an empty part at zero, nor changes one that has an amount', () => {
    expect(shareRest(-2, [null, null, null])).toEqual([-1, -1, null]);
    expect(shareRest(-5, [-5, null])).toEqual([-5, null]);
    // The owner typed that zero.
    expect(shareRest(-5, [0, null])).toEqual([0, -5]);
    expect(shareRest(-5, [-3, -1])).toEqual([-3, -1]);
  });

  it('goes on top of what a part has', () => {
    expect(withRest(-1000, [-400, -500], 1)).toBe(-600);
    expect(withRest(-1000, [-400, null], 1)).toBe(-600);
    expect(withRest(-1000, [-1300, 100], 0)).toBe(-1100);
    // There is no rest, or it would leave the part with nothing.
    expect(withRest(-1000, [-400, -600], 0)).toBeNull();
    expect(withRest(-1000, [-1000, -200], 1)).toBeNull();
  });

  it('always adds up exactly', () => {
    let seed = 3;
    const random = (below: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % below;
    };
    for (let round = 0; round < 500; round += 1) {
      const amount = random(9_000_001) - 4_500_000;
      const parts = Array.from({ length: 2 + random(6) }, () =>
        random(3) === 0 ? null : random(2_000_001) - 1_000_000,
      );
      const shared = shareRest(amount, parts);
      const empty = parts.filter((part) => part === null).length;
      if (empty > 0 && Math.abs(restOf(amount, parts)) >= empty) expect(sum(shared)).toBe(amount);
      expect(shared.every((part, index) => parts[index] === null || part === parts[index])).toBe(
        true,
      );
      const index = random(parts.length);
      const one = withRest(amount, parts, index);
      if (one !== null) expect(sum(parts.with(index, one))).toBe(amount);
    }
  });
});
