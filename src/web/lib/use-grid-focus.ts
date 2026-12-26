import { type KeyboardEvent, useState } from 'react';
import { type GridPlace, gridMove } from './grid-keys';

/**
 * Makes a grid one Tab stop, with the arrow keys between its cells. Spread `stopAt` on each cell, or on
 * the button in it. `keys` are those of the rows, and `cellAt` finds a cell on the page.
 */
export function useGridFocus(
  keys: readonly string[],
  columns: number,
  cellAt: (place: GridPlace) => Element | undefined,
) {
  /** The cell that Tab stops at. It stays the same one when others come in front of it. */
  const [active, setActive] = useState({ row: '', column: 0 });
  const place = {
    row: Math.max(keys.indexOf(active.row), 0),
    column: Math.min(active.column, columns - 1),
  };
  return {
    stopAt: (row: number, column: number) => ({
      tabIndex: row === place.row && column === place.column ? 0 : -1,
      onFocus: () => setActive({ row: keys[row] ?? '', column }),
    }),
    handleKeyDown(event: KeyboardEvent) {
      const next = gridMove(event, place, { rows: keys.length, columns });
      if (!next) return;
      event.preventDefault();
      const cell = cellAt(next) as HTMLElement | undefined;
      (cell?.querySelector('button') ?? cell)?.focus();
    },
  };
}
