import type { KeyboardEvent } from 'react';

export interface GridPlace {
  row: number;
  column: number;
}

const PAGE_STEP = 10;

/**
 * Where a key leads in a grid whose cells take the focus one by one, or null for a key that does not
 * move it. The place is always one the grid has.
 */
export function gridMove(
  event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'altKey' | 'metaKey'>,
  { row, column }: GridPlace,
  size: { rows: number; columns: number },
): GridPlace | null {
  if (event.altKey || event.metaKey) return null;
  const last = { row: size.rows - 1, column: size.columns - 1 };
  const moves: Record<string, GridPlace> = {
    ArrowDown: { row: row + 1, column },
    ArrowUp: { row: row - 1, column },
    ArrowRight: { row, column: column + 1 },
    ArrowLeft: { row, column: column - 1 },
    PageDown: { row: row + PAGE_STEP, column },
    PageUp: { row: row - PAGE_STEP, column },
    Home: { row: event.ctrlKey ? 0 : row, column: 0 },
    End: { row: event.ctrlKey ? last.row : row, column: last.column },
  };
  const next = moves[event.key];
  if (!next) return null;
  const within = (value: number, end: number) => Math.min(Math.max(value, 0), end);
  return { row: within(next.row, last.row), column: within(next.column, last.column) };
}
