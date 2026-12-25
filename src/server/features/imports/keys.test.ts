import { describe, expect, it } from 'vitest';
import { hideNumbers, maskNumbers, routeKey, shownKey } from './keys.ts';

describe('the number of an account', () => {
  it('is known again however it is written, and by its key', () => {
    const key = routeKey('00000-1110001');
    expect(key).toMatch(/^0001#[A-P]{3}$/);
    for (const same of ['000001110001', ' 00000 1110001 ', key, key.toLowerCase()]) {
      expect(routeKey(same)).toBe(key);
    }
    expect(shownKey(key)).toBe(key);
    // Other accounts that end in the same digits.
    expect(new Set([key, routeKey('00000-2220001'), routeKey('00001-1110001')]).size).toBe(3);
  });

  it('stays as it is when it is a name or has the last digits only', () => {
    expect([routeKey('Everyday chequing'), shownKey(' Everyday chequing ')]).toEqual([
      ...['EVERYDAYCHEQUING', 'Everyday chequing'],
    ]);
    expect(shownKey('****4242')).toBe('****4242');
    expect(routeKey('')).toBe('');
  });

  it('is cut to its last digits in the name of a file, and no other number is', () => {
    const keys = ['0000000000004242', '00000-1110001'].map(routeKey);
    for (const [name, hidden] of [
      ['0000000000004242.csv', '4242.csv'],
      ['csv 2026-03-31 0000000000004242 (2).csv', 'csv 2026-03-31 4242 (2).csv'],
      ['a_00000-1110001_0000000000004242.csv', 'a_0001_4242.csv'],
      ['download-20260331120000.qfx', 'download-20260331120000.qfx'],
      ['no number.csv', 'no number.csv'],
    ]) {
      expect(hideNumbers(name ?? '', keys)).toBe(hidden);
    }
  });

  it('is cut in a name whose accounts are not known, and days are not', () => {
    for (const [name, masked] of [
      ['4111 1111-1111 4242.csv', '4242.csv'],
      ['a_00000-1110001.csv', 'a_0001.csv'],
      ['csv 2026-03-31 0000000000004242 (2).csv', 'csv 2026-03-31 4242 (2).csv'],
      ['from 20260301 to 20260331.csv', 'from 20260301 to 20260331.csv'],
      ['20261331.csv', '1331.csv'],
      ['march 123456.csv', 'march 123456.csv'],
    ]) {
      expect(maskNumbers(name ?? '')).toBe(masked);
    }
  });
});
