import { describe, expect, it } from 'vitest';
import { randomFor } from '../db/seed/index.ts';
import { foldText } from './names.ts';
import { PatternError, readPattern, readPatterns } from './text-pattern.ts';

const finds = (pattern: string, text: string) => readPattern(pattern).test(foldText(text));

it.each([
  ['lun', 'BAKERY LUNE', true],
  ['^lun', 'BAKERY LUNE', false],
  ['^bakery .* 12$', 'Bakery Lune 12', true],
  ['caf[eé]', 'CAFÉ 4', true],
  ['CAFÉ', 'cafe 4', true],
  ['[A-C]{3}\\d+', 'xabc12', true],
  ['[^A-C]', 'abc', false],
  ['\\bpark\\b', 'PARKING', false],
  ['\\bpark\\b', 'the park 3', true],
  ['\\Bing\\b', 'parking', true],
  ['a|b|', '', true],
  ['(?:ab){2,3}$', 'xabab', true],
  ['^(?:ab){2,3}$', 'abababab', false],
  ['a{2}', 'aba', false],
  ['1\\.5\\*', 'x1.5*', true],
  ['[\\d\\-x]+$', 'a-', true],
  ['[a-]b', '-b', true],
  ['^가+$', '가가', true],
  ['()*x', 'x', true],
  ['[É]', 'ete', true],
  ['[^-~ ]', 'Ж', true],
])('%s in %s: %s', (pattern, text, expected) => {
  expect(finds(pattern, text)).toBe(expected);
});

it.each([
  '(a',
  'a)',
  '[a',
  '*a',
  'a**',
  'a{3,2}',
  'a{51}',
  'x{a}',
  '(a)\\1',
  '(?=a)b',
  '(?<!a)b',
  '(?<name>a)',
  '[b-a]',
  '[a-\\d]',
  '\\q',
  'a\\',
  '^*',
  '((a{40}){40}){40}',
  '((((){50}){50}){50}){50}',
  'a'.repeat(121),
  // Folded text has none of these, so they would never be found, or always with ^.
  '[가]',
  '[^가]',
  '[가-힣]',
  '[À-Ö]',
])('refuses %s', (pattern) => {
  expect(() => readPattern(pattern)).toThrow(PatternError);
});

it('finds what RegExp finds', () => {
  const random = randomFor('patterns');
  const pick = <T>(items: T[]) => items[Math.floor(random() * items.length)] as T;
  const make = (depth: number): string => {
    const one = () =>
      depth > 0 && random() < 0.4
        ? `(?:${make(depth - 1)})`
        : pick(['a', 'b', '1', ' ', '.', '[ab]', '[^a]', '\\d', '\\w', '\\W']);
    const parts = Array.from({ length: 1 + Math.floor(random() * 3) }, () =>
      random() < 0.15 ? pick(['^', '$', '\\b', '\\B']) : one() + pick(['', '', '*', '+?', '{1,2}']),
    );
    return parts.join('') + (random() < 0.2 ? `|${one()}` : '');
  };
  for (let count = 0; count < 3000; count++) {
    const pattern = make(2);
    const [own, theirs] = [readPattern(pattern), new RegExp(pattern)];
    for (let index = 0; index < 8; index++) {
      const length = Math.floor(random() * 8);
      const text = Array.from({ length }, () => pick(['a', 'b', '1', ' '])).join('');
      expect(own.test(text), `${pattern} in "${text}"`).toBe(theirs.test(text));
    }
  }
});

describe('patterns made to take forever', () => {
  // Each of these would keep RegExp busy for longer than anybody waits, on one of these texts.
  it.each([
    '(a+)+$',
    '(a|a)*$',
    '(a|aa)+$',
    '(.*a){12}$',
    'a*a*a*a*a*a*a*a*a*b',
    '(a|b)*a[ab]{50}[ab]{50}$',
    '(\\w+\\s?)*$x',
    '((a*)*)*b',
  ])('%s', (pattern) => {
    const random = randomFor(pattern);
    const texts = Array.from({ length: 2000 }, () =>
      Array.from({ length: 60 }, () => (random() < 0.7 ? 'a' : 'b'))
        .join('')
        .concat('!'),
    );
    const matcher = readPattern(pattern);
    const costOf = (text: string) => {
      const work = { done: 0 };
      matcher.test(text, work);
      return work.done;
    };
    for (const text of texts) expect(costOf(text)).toBeLessThan(200_000);
    // It grows with the text and no faster, or this would never end.
    const [short, long] = [1000, 100_000].map((length) => costOf(`${'a'.repeat(length)}!`));
    expect(long).toBeLessThan((short ?? 0) * 110);
  });
});

describe('several patterns together', () => {
  it('find what any one of them finds', () => {
    const { test } = readPatterns(['^lune', 'park$', '\\bcafe\\b']);
    const texts = ['lune 4', 'the park', 'le cafe 2', 'the lune', 'parking', 'cafeteria'];
    expect(texts.filter((text) => test(text))).toEqual(['lune 4', 'the park', 'le cafe 2']);
  });

  it('are refused when they are too large, though each of them would do', () => {
    const large = '\\w(?:[^!]{50}){3}!';
    expect(() => readPattern(large)).not.toThrow();
    expect(() => readPatterns(Array(50).fill(large))).toThrow(PatternError);
    const usual = Array.from({ length: 50 }, (_, index) => `^shop ${index}`);
    expect(() => readPatterns(usual)).not.toThrow();
  });

  it('say what they cost, which is the same every time and more for a longer text', () => {
    const costOf = (length: number) => {
      const work = { done: 0 };
      readPattern('[a-m].{25}!').test('a'.repeat(length), work);
      return work.done;
    };
    expect(costOf(200)).toBe(costOf(200));
    expect(costOf(200)).toBeGreaterThan(costOf(50));
    expect(costOf(20_000)).toBeLessThan(costOf(2000) * 11);
  });
});
