import { expect, it } from 'vitest';
import { foldGroups, OTHER_KEY } from './chart-groups';

const group = (key: string, ...values: (number | null)[]) => ({ key, label: key, values });

it('keeps the largest groups and adds up the rest, period by period', () => {
  const groups = [group('a', 1, 2), group('b', 50, 60), group('c', 4, null), group('d', 20, 5)];
  const { shown, other } = foldGroups(groups, 2);
  expect(shown.map(({ key }) => key)).toEqual(['b', 'd']);
  expect(other).toEqual({
    key: OTHER_KEY,
    label: 'Everything else',
    values: [5, 2],
    members: ['c', 'a'],
  });
});

it('ranks a large refund by its size, not below everything', () => {
  const { shown } = foldGroups([group('a', 5), group('refunds', -90), group('b', 10)], 1);
  expect(shown.map(({ key }) => key)).toEqual(['refunds']);
});

it('folds nothing when every group fits', () => {
  expect(foldGroups([group('a', 1), group('b', 2)], 2).other).toBeUndefined();
});
