import { expect, it } from 'vitest';
import { gridMove } from './grid-keys';

const size = { rows: 31, columns: 2 };
const press = (key: string, row: number, column: number, held = {}) => {
  const keys = { key, ctrlKey: false, altKey: false, metaKey: false, ...held };
  const next = gridMove(keys, { row, column }, size);
  return next && [next.row, next.column];
};

it('moves by one cell, by a page, and to the ends of a row or of the grid', () => {
  expect(press('ArrowDown', 3, 0)).toEqual([4, 0]);
  expect(press('ArrowUp', 3, 0)).toEqual([2, 0]);
  expect(press('ArrowRight', 3, 0)).toEqual([3, 1]);
  expect(press('ArrowLeft', 3, 1)).toEqual([3, 0]);
  expect(press('PageDown', 3, 0)).toEqual([13, 0]);
  expect(press('End', 3, 0)).toEqual([3, 1]);
  expect(press('Home', 3, 1)).toEqual([3, 0]);
  expect(press('End', 3, 0, { ctrlKey: true })).toEqual([30, 1]);
  expect(press('Home', 3, 1, { ctrlKey: true })).toEqual([0, 0]);
});

it('stays inside the grid, and leaves other keys alone', () => {
  expect(press('ArrowUp', 0, 0)).toEqual([0, 0]);
  expect(press('ArrowRight', 0, 1)).toEqual([0, 1]);
  expect(press('PageDown', 28, 1)).toEqual([30, 1]);
  expect(press('PageUp', 4, 1)).toEqual([0, 1]);
  expect(press('Tab', 4, 1)).toBeNull();
  expect(press('Enter', 4, 1)).toBeNull();
  expect(press('ArrowLeft', 4, 1, { altKey: true })).toBeNull();
});
