import { describe, expect, it } from 'vitest';
import { randomFor } from '../db/seed/index.ts';
import { foldText } from './names.ts';
import { PatternError, readPattern } from './text-pattern.ts';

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
    const start = performance.now();
    for (const text of texts) matcher.test(text);
    matcher.test(`${'a'.repeat(100_000)}!`);
    // Generous, for a busy machine: the slowest takes about a tenth of it.
    expect(performance.now() - start).toBeLessThan(10_000);
  });
});
