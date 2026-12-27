import { useMemo, useState } from 'react';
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
  const value = useMemo(() => (rowIds ? pruneSelection(old, rowIds) : old), [old, rowIds]);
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
  /** The lines, when it is exactly two that are loaded, and so could be linked as a transfer. */
  pair: [string, string] | null;
  /** Whether one that is loaded is linked to a transaction that is not selected. */
  leavesSides: boolean;
}

/** Whether a transaction, or a part of it, is a side of a transfer whose other side is not here. */
function isLinkedElsewhere(rows: TransactionRow[]): boolean {
  const ids = new Set(rows.map(({ id }) => id));
  return rows
    .flatMap((row) => [row, ...row.parts])
    .some(({ transfer }) => transfer && !ids.has(transfer.transactionId));
}

const pairOf = ([first, second, ...others]: string[]): Selected['pair'] =>
  first && second && others.length === 0 ? [first, second] : null;

/**
 * The selection as the server takes it: ids, or the query with its exceptions. A row that shows only
 * some parts of a split stands for those parts, so it gives their ids and not that of the split.
 */
export function readSelection(
  selection: RowSelection,
  { view, ...filter }: RegisterFilter,
  loaded: readonly TransactionRow[],
  totals: Pick<TransactionTotals, 'count' | 'partly'> | undefined,
): Selected {
  // With nothing selected there is nothing to look up, in what can be thousands of rows.
  const rows = selection.kind === 'rows' && selection.ids.size === 0 ? [] : loaded;
  const shownParts = new Map(rows.map((row) => [row.id, row.matchedPartIds]));
  const named = [...(selection.kind === 'rows' ? selection.ids : selection.except)];
  const partly = named.filter((id) => shownParts.get(id)).length;
  const linesOf = (rowIds: string[]) => rowIds.flatMap((id) => shownParts.get(id) ?? id);
  if (selection.kind === 'rows') {
    const ids = linesOf(named);
    return {
      target: { kind: 'rows', ids },
      count: named.length,
      partly,
      isLoaded: true,
      pair: pairOf(ids),
      leavesSides: isLinkedElsewhere(rows.filter(({ id }) => selection.ids.has(id))),
    };
  }
  const isLoaded = totals !== undefined && totals.count <= rows.length;
  const others = isLoaded ? rows.filter(({ id }) => !selection.except.has(id)) : [];
  return {
    target: { kind: 'matching', filter, view, except: named },
    count: totals?.count,
    partly: Math.max(0, (totals?.partly ?? 0) - partly),
    isLoaded,
    pair: pairOf(linesOf(others.map(({ id }) => id))),
    leavesSides: isLinkedElsewhere(others),
  };
}
