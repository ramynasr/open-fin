import { expect, it } from 'vitest';
import {
  idRange,
  isSelected,
  loadedState,
  noRows,
  pruneSelection,
  type RowSelection,
  setSelected,
} from './row-selection';

const everything: RowSelection = { kind: 'matching', except: new Set() };

it('adds and removes rows without changing the selection it was given', () => {
  const two = setSelected(noRows, ['a', 'b'], true);
  const one = setSelected(two, ['a'], false);
  expect(noRows).toEqual({ kind: 'rows', ids: new Set() });
  expect(two).toEqual({ kind: 'rows', ids: new Set(['a', 'b']) });
  expect(one).toEqual({ kind: 'rows', ids: new Set(['b']) });
});

it('keeps covering the whole query when one row is taken out of it', () => {
  const allButB = setSelected(everything, ['b'], false);
  expect(isSelected(allButB, 'b')).toBe(false);
  expect(isSelected(allButB, 'not-loaded-yet')).toBe(true);
  expect(setSelected(allButB, ['b'], true)).toEqual(everything);
});

it('takes a range in either direction, and only the row itself without a known start', () => {
  const ids = ['a', 'b', 'c', 'd'];
  expect(idRange(ids, 'b', 'd')).toEqual(['b', 'c', 'd']);
  expect(idRange(ids, 'd', 'b')).toEqual(['b', 'c', 'd']);
  expect(idRange(ids, null, 'c')).toEqual(['c']);
  expect(idRange(ids, 'gone', 'c')).toEqual(['c']);
});

it('says whether none, some or all of the loaded rows are selected', () => {
  const loaded = ['a', 'b'];
  expect(loadedState(noRows, loaded)).toBe('none');
  expect(loadedState(setSelected(noRows, ['a'], true), loaded)).toBe('some');
  expect(loadedState(setSelected(noRows, loaded, true), loaded)).toBe('all');
  expect(loadedState(noRows, [])).toBe('none');
  // A row left out further down the query still means that not everything is selected.
  expect(loadedState(setSelected(everything, ['z'], false), loaded)).toBe('some');
});

it('forgets rows that are gone, and leaves a selection of the whole query alone', () => {
  const picked = setSelected(noRows, ['a', 'b', 'c'], true);
  expect(pruneSelection(picked, ['b', 'c', 'd'])).toEqual({
    kind: 'rows',
    ids: new Set(['b', 'c']),
  });
  expect(pruneSelection(picked, ['a', 'b', 'c'])).toBe(picked);
  expect(pruneSelection(everything, [])).toBe(everything);
});
