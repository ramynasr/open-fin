import { expect, it } from 'vitest';
import { foldGroups, keysOutside, OTHER_KEY } from './chart-groups';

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

it('keeps the order of groups of one size', () => {
  const { shown, other } = foldGroups([group('a', 5), group('b', -5), group('c', 2, 3)], 1);
  expect(shown.map(({ key }) => key)).toEqual(['a']);
  expect(other?.members).toEqual(['b', 'c']);
});

it('names the groups that are not folded', () => {
  const groups = [group('a', 1), group('b', 50), group('c', 4)];
  const { other } = foldGroups(groups, 1);
  expect(other && keysOutside(other, groups)).toEqual(['b']);
});

it('adds up the periods of each of 2,000 groups once to rank them', () => {
  const values = Array.from({ length: 120 }, (_, period) => period);
  let reads = 0;
  const groups = Array.from({ length: 2000 }, (_, index) => {
    const own = values.map((value) => (value * (index * 7919)) % 1009);
    // Counts what is read of the history, beside the 120 that the group of the rest adds up.
    const counted = new Proxy(own, {
      get(target, key) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1;
        return Reflect.get(target, key);
      },
    });
    return { key: `${index}`, label: `${index}`, values: counted };
  });
  foldGroups(groups, 7);
  expect(reads).toBeLessThanOrEqual(2 * 2000 * 120 + 120);
});
