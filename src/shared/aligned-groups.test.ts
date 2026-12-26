import { expect, it } from 'vitest';
import { type AlignedGroup, alignGroups, emptyFigure } from './aligned-groups.ts';
import type { ReportGroup } from './reports.ts';

const group = (
  key: string,
  amount: number,
  children: ReportGroup[] = [],
  leftOut?: number,
): ReportGroup => ({
  key,
  name: `The ${key}`,
  colour: null,
  ...{ amount, income: 0, spending: amount, refunds: 0, count: 1 },
  ...(leftOut !== undefined && { leftOut }),
  share: 0,
  periods: [null, null],
  children,
});
const outline = ({ key, amount, others, children }: AlignedGroup): unknown[] => [
  key,
  amount,
  others.map((figure) => figure?.amount ?? null),
  ...children.map(outline),
];

it('keeps the order of the groups, and puts those of the other reports last, largest first', () => {
  const now = [group('food', 5), group('car', 3)];
  const others = [
    [group('gifts', 1), group('car', 9)],
    [group('home', 4), group('gifts', 2)],
  ];
  expect(alignGroups(now, others, 2).map(outline)).toEqual([
    ['food', 5, [null, null]],
    ['car', 3, [9, null]],
    ['home', 0, [null, 4]],
    ['gifts', 0, [1, 2]],
  ]);
});

it('puts groups that are gone in order by their exact amounts together, then by name', () => {
  // Over three periods, 101 and 102 have the same average: 34.
  const others = [
    [group('water', 101), group('fees', 101), group('gifts', 102), group('car', 102)],
    [group('home', 900)],
    [],
  ];
  const keys = (reports: ReportGroup[][]) => alignGroups([], reports, 1).map(({ key }) => key);
  expect(keys(others)).toEqual(['home', 'car', 'gifts', 'fees', 'water']);
  // Whatever order they came in.
  expect(keys(others.map((groups) => groups.toReversed()).toReversed())).toEqual(keys(others));
});

it('has the lines directly in a category as a part when any side has sub-categories', () => {
  const split = group('food', 7, [group('bread', 5), group('own_food', 2)]);
  const plain = group('food', 3);
  expect(alignGroups([plain], [[split]], 2).map(outline)).toEqual([
    ['food', 3, [7], ['own_food', 3, [2]], ['bread', 0, [5]]],
  ]);
  expect(alignGroups([split], [[plain]], 2).map(outline)).toEqual([
    ['food', 7, [3], ['bread', 5, [null]], ['own_food', 2, [3]]],
  ]);
  expect(alignGroups([], [[split]], 2).map(outline)).toEqual([
    ['food', 0, [7], ['bread', 0, [5]], ['own_food', 0, [2]]],
  ]);
  expect(alignGroups([plain], [[plain]], 2).map(outline)).toEqual([['food', 3, [3]]]);
});

it('leaves a group that only another report has empty, as long as the report is', () => {
  const [gone] = alignGroups([], [[group('food', 7, [], 1)]], 2);
  expect(gone).toEqual({
    ...{ key: 'food', name: 'The food', colour: null, share: 0, periods: [null, null] },
    ...{ amount: 0, income: 0, spending: 0, refunds: 0, count: 0, leftOut: 0 },
    others: [{ amount: 7, income: 0, spending: 7, refunds: 0, count: 1, leftOut: 1 }],
    children: [],
  });
  expect(emptyFigure()).not.toHaveProperty('leftOut');
});

it('gives a part that only another report has a share of nothing, or none where its category has none', () => {
  const shares = ({ key, share, children }: AlignedGroup): unknown[] => [
    key,
    share,
    ...children.map(shares),
  ];
  const before = [
    group('food', 7, [group('bread', 5), group('cake', 2)]),
    group('home', 4, [group('rent', 4)]),
  ];
  const food = group('food', 3, [group('bread', 3)]);
  expect(alignGroups([food], [before], 2).map(shares)).toEqual([
    ['food', 0, ['bread', 0], ['cake', 0]],
    ['home', 0, ['rent', 0]],
  ]);
  // As in a report with a main category below zero.
  const bread = { ...group('bread', 3), share: null };
  const now = [
    { ...group('food', 3, [bread]), share: null },
    { ...group('car', -1), share: null },
  ];
  expect(alignGroups(now, [before], 2).map(shares)).toEqual([
    ['food', null, ['bread', null], ['cake', null]],
    ['car', null],
    ['home', null, ['rent', null]],
  ]);
});
