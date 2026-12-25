import { useState } from 'react';
import type {
  BulkTarget,
  RegisterFilter,
  TransactionRow,
  TransactionTotals,
} from '@/shared/transactions';
import { noRows, pruneSelection, type RowSelection } from '@/web/lib/row-selection';

/**
 * What is selected among the rows of one query. Another query starts with nothing selected. A row
 * that leaves the list, for example because it is now reviewed, leaves the selection too, so that
 * the next action is only for rows that can still be seen. The list may have more pages, but every
 * selected row was loaded once, and a refresh loads as many pages again. Leave out `rowIds` while the
 * rows are still those of the query before.
 */
export function useSelection(query: string, rowIds: readonly string[] | undefined) {
  const [state, setState] = useState({ query, value: noRows });
  const old = state.query === query ? state.value : noRows;
  const value = rowIds ? pruneSelection(old, rowIds) : old;
  if (state.query !== query || state.value !== value) setState({ query, value });
  return {
    value,
    set: (next: RowSelection) => setState({ query, value: next }),
    /** Selects nothing, unless something else was selected since `done` was. */
    clear: (done: RowSelection) =>
      setState((now) => (now.value === done ? { ...now, value: noRows } : now)),
  };
}

/** What an action on the selection is for. */
export interface Selected {
  target: BulkTarget;
  /** How many rows that is, once it is known. */
  count: number | undefined;
  /** How many of them are splits of which the list shows only some parts. */
  partly: number;
  /** Whether all of them are in the part of the list that is loaded. */
  isLoaded: boolean;
}

/**
 * The selection as the server takes it: ids, or the query with its exceptions. A row that shows only
 * some parts of a split stands for those parts, so it gives their ids and not that of the split.
 */
export function readSelection(
  selection: RowSelection,
  { view, ...filter }: RegisterFilter,
  rows: readonly TransactionRow[],
  totals: Pick<TransactionTotals, 'count' | 'partly'> | undefined,
): Selected {
  const shownParts = new Map(rows.map((row) => [row.id, row.matchedPartIds]));
  const named = [...(selection.kind === 'rows' ? selection.ids : selection.except)];
  const partly = named.filter((id) => shownParts.get(id)).length;
  if (selection.kind === 'rows') {
    const ids = named.flatMap((id) => shownParts.get(id) ?? id);
    return { target: { kind: 'rows', ids }, count: named.length, partly, isLoaded: true };
  }
  return {
    target: { kind: 'matching', filter, view, except: named },
    count: totals?.count,
    partly: Math.max(0, (totals?.partly ?? 0) - partly),
    isLoaded: totals !== undefined && totals.count <= rows.length,
  };
}
