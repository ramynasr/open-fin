import { expect, it } from 'vitest';
import { foldName, foldText, isSameName, matchText, named, nameKey } from './names.ts';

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

it('takes any space between two words for one, as a page shows it', () => {
  const ways = ['Corner Shop', 'Corner  Shop', 'Corner\tShop', ' Corner \u00a0 Shop '];
  for (const name of ways) {
    expect(named(name)).toEqual({ name: 'Corner Shop', nameKey: 'corner shop' });
    expect(foldName(name)).toBe('corner shop');
    expect(matchText(name)).toBe('corner shop');
  }
  expect(nameKey('CornerShop'), 'a space makes another name').not.toBe(nameKey('Corner Shop'));
});

it('drops case and accents from text to search in', () => {
  expect(foldText('ÉPICERIE MONTRÉAL')).toBe('epicerie montreal');
  expect(foldText('Garçon, Noël, où')).toBe('garcon, noel, ou');
});

it('takes names for alike without their accents, but not without the marks of other scripts', () => {
  for (const name of ['Été', 'ETE ', 'E\u0301te\u0301']) expect(foldName(name)).toBe('ete');
  expect(foldName('Phở'), 'two marks on one letter').toBe('pho');
  for (const [one, other] of [
    ['かき', 'かぎ'],
    ['Мои', 'Мой'],
    ['कल', 'कला'],
  ] as const) {
    expect(foldName(one)).not.toBe(foldName(other));
  }
  expect(isSameName(' ÉTÉ', 'Ete'), 'what makes a name taken').toBe(true);
  expect(isSameName('Été', 'Étés')).toBe(false);
  expect(foldName('МОЙ'), 'case').toBe(foldName('мой'));
  expect(foldText('かぎ'), 'a search still finds both').toBe(foldText('かき'));
});

it('folds alike what has the same key, also where a word ends in a sigma', () => {
  const ways = ['ΜΑΣΟΥΤΗΣ', 'Μασουτης'];
  expect(new Set(ways.map(nameKey)).size).toBe(1);
  expect(new Set(ways.map(foldText)).size).toBe(1);
  expect(foldText('Μασουτης'), 'part of a word').toContain(foldText('ΜΑΣ'));
});
