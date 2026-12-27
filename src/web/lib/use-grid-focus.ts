import { type KeyboardEvent, useLayoutEffect, useRef, useState } from 'react';
import { type GridPlace, gridMove } from './grid-keys';

/**
 * Makes a grid one Tab stop, with the arrow keys between its cells. Spread `stopAt` on each cell, or on
 * the button in it, or work it out from `place` and tell `setPlace` where the focus is. `keys` are those
 * of the rows, and `cellAt` finds a cell on the page. A grid that draws only some of its rows always
 * draws that of `place`: a key can lead to one that is not there yet.
 */
export function useGridFocus(
  keys: readonly string[],
  columns: number,
  cellAt: (place: GridPlace) => Element | null | undefined,
) {
  /** The cell that Tab stops at. It stays the same one when others come in front of it. */
  const [active, setActive] = useState({ row: '', column: 0 });
  const place = {
    row: Math.max(keys.indexOf(active.row), 0),
    column: Math.min(active.column, columns - 1),
  };
  const setPlace = ({ row, column }: GridPlace) => setActive({ row: keys[row] ?? '', column });
  const isWaiting = useRef(false);
  function focus(next: GridPlace) {
    const cell = cellAt(next) as HTMLElement | null | undefined;
    (cell?.querySelector('button') ?? cell)?.focus();
    return Boolean(cell);
  }
  useLayoutEffect(() => {
    if (isWaiting.current && focus(place)) isWaiting.current = false;
  });
  return {
    place,
    setPlace,
    stopAt: (row: number, column: number) => ({
      tabIndex: row === place.row && column === place.column ? 0 : -1,
      onFocus: () => setPlace({ row, column }),
    }),
    handleKeyDown(event: KeyboardEvent) {
      const next = gridMove(event, place, { rows: keys.length, columns });
      if (!next) return;
      event.preventDefault();
      isWaiting.current = !focus(next);
      if (isWaiting.current) setPlace(next);
    },
  };
}
