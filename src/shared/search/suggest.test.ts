import { expect, it } from 'vitest';
import { searchNames } from './names.ts';
import { parseSearch } from './parse.ts';
import { suggest } from './suggest.ts';

const id = (number: number) => `01890000-0000-7000-8000-${String(number).padStart(12, '0')}`;
const category = {
  kind: 'expense',
  colour: null,
  icon: null,
  hidden: false,
  systemKey: null,
} as const;
const names = searchNames({
  accounts: [],
  categories: [
    { ...category, id: id(1), name: 'Food', parentId: null },
    { ...category, id: id(2), name: 'Groceries', parentId: id(1) },
    { ...category, id: id(3), name: 'Fast food', parentId: id(1) },
    { ...category, id: id(4), name: 'Fondue', parentId: id(1), hidden: true },
  ],
  tags: ['Trip', 'Trip'].map((name, index) => ({ id: id(10 + index), name, colour: null })),
  payees: Array.from({ length: 20 }, (_, index) => ({
    id: id(20 + index),
    name: `Épicerie ${index}`,
    usageCount: 1,
    defaultCategoryId: null,
  })),
});
const today = '2026-07-15';
/** What is offered at the mark `|`, and the search that taking it gives. */
const offered = (marked: string) => {
  const text = marked.replace('|', '');
  return suggest(text, marked.indexOf('|'), { names, today }).map(
    ({ label, text: next, caret }) => [label, `${next.slice(0, caret)}|${next.slice(caret)}`],
  );
};

it.each([
  ['ca|', [['category:', 'category:|']]],
  ['tea pend|', [['is:pending', 'tea is:pending |']]],
  [
    'category:foo|',
    [
      ['Food', 'category:Food |'],
      ['Fast food', 'category:"Fast food" |'],
    ],
  ],
  ['category:gr| tea', [['Groceries', 'category:Groceries |tea']]],
  ['category:gr|,food tea', [['Groceries', 'category:Groceries|,food tea']]],
  ['category:food,=gro|', [['Groceries', 'category:food,=Groceries |']]],
  ['category:"fast|', [['Fast food', 'category:"Fast food" |']]],
  ['category:food>g|', [['Groceries', 'category:Groceries |']]],
  [
    'tag:trip|',
    [
      ['Trip', `tag:#${id(10)} |`],
      ['Trip', `tag:#${id(11)} |`],
    ],
  ],
  ['date:last-m|', [['last-month', 'date:last-month |']]],
  ['kind:sp|', [['spending', 'kind:spending |']]],
  ['not:pend|', [['pending', 'not:pending |']]],
  ['ha|', [['has:', 'has:|']]],
  ['-has:|', [['file', '-has:file |']]],
  // Complete already, although another name goes on from it.
  ['category:food|', []],
  ['is:in|', []],
  ['not:ref|', []],
  ['amount:5|', []],
  ['nothing:x|', []],
  ['"ca|"', []],
  ['|', []],
])('offers at %s', (marked, expected) => {
  expect(offered(marked)).toEqual(expected);
});

it('finds names without accents, and offers only a few', () => {
  expect(offered('payee:epi|')).toHaveLength(8);
});

it('only offers what the parser takes', () => {
  const starts = [
    'is:',
    'not:',
    'has:',
    'kind:',
    'date:',
    'category:',
    'payee:',
    'tag:',
    'category:=',
  ];
  for (const start of starts) {
    const suggestions = suggest(start, start.length, { names, today });
    expect(suggestions.length).toBeGreaterThan(0);
    for (const { text } of suggestions) {
      expect(parseSearch(text, { names, today }).problems, text).toEqual([]);
    }
  }
});

it('does not offer accounts on the page of one', () => {
  const labels = (isOneAccount: boolean) =>
    suggest('a', 1, { names, today, isOneAccount }).map(({ label }) => label);
  expect(labels(false)).toEqual(['account:', 'amount:']);
  expect(labels(true)).toEqual(['amount:']);
});
