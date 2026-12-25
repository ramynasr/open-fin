import { expect, it } from 'vitest';
import { foldText, named, nameKey } from './names.ts';

it('gives names that differ only in case or in how accents are stored one key', () => {
  expect(nameKey('ÉTÉ')).toBe(nameKey('été'));
  expect(nameKey('E\u0301te\u0301')).toBe(nameKey('Été'));
  expect(nameKey('Ete'), 'an accent makes another name').not.toBe(nameKey('Été'));
});

it('ignores the space around a name', () => {
  expect(nameKey('CORNER SHOP  ')).toBe(named('Corner Shop').nameKey);
});

it('keeps the name as it was typed, without the space around it', () => {
  expect(named('  Café du Coin ')).toEqual({ name: 'Café du Coin', nameKey: 'café du coin' });
});

it('drops case and accents from text to search in', () => {
  expect(foldText('ÉPICERIE MONTRÉAL')).toBe('epicerie montreal');
  expect(foldText('Garçon, Noël, où')).toBe('garcon, noel, ou');
});
