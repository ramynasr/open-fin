/**
 * What is selected in a list that may be only partly loaded. `matching` stands for every row the
 * current query finds, loaded or not, apart from the ones taken out by hand, so the server can run
 * an action over the query. The owner of the query resets it to `noRows` when the query changes, and
 * uses `pruneSelection` when rows were removed.
 */
export type RowSelection =
  { kind: 'rows'; ids: ReadonlySet<string> } | { kind: 'matching'; except: ReadonlySet<string> };

export const noRows: RowSelection = { kind: 'rows', ids: new Set() };

export function isSelected(selection: RowSelection, id: string): boolean {
  return selection.kind === 'rows' ? selection.ids.has(id) : !selection.except.has(id);
}

export function setSelected(
  selection: RowSelection,
  ids: readonly string[],
  selected: boolean,
): RowSelection {
  const listed = new Set(selection.kind === 'rows' ? selection.ids : selection.except);
  // The set holds the selected rows in one case and the unselected ones in the other.
  const list = selected === (selection.kind === 'rows');
  for (const id of ids) {
    if (list) listed.add(id);
    else listed.delete(id);
  }
  return selection.kind === 'rows'
    ? { kind: 'rows', ids: listed }
    : { kind: 'matching', except: listed };
}

/**
 * Drops selected rows that are gone. Call it with the ids that still exist when a complete list
 * refreshes. Not with the loaded part of a longer list, where a missing row may just not be loaded.
 */
export function pruneSelection(selection: RowSelection, ids: readonly string[]): RowSelection {
  if (selection.kind === 'matching' || selection.ids.size === 0) return selection;
  const existing = new Set(ids);
  const kept = new Set([...selection.ids].filter((id) => existing.has(id)));
  return kept.size === selection.ids.size ? selection : { kind: 'rows', ids: kept };
}

/** The rows from one to the other as listed, whichever comes first. */
export function idRange(ids: readonly string[], from: string | null, to: string): string[] {
  const start = from === null ? -1 : ids.indexOf(from);
  const end = ids.indexOf(to);
  if (start === -1 || end === -1) return [to];
  return ids.slice(Math.min(start, end), Math.max(start, end) + 1);
}

export function loadedState(
  selection: RowSelection,
  loadedIds: readonly string[],
): 'none' | 'some' | 'all' {
  if (selection.kind === 'matching') return selection.except.size === 0 ? 'all' : 'some';
  if (selection.ids.size === 0) return 'none';
  if (selection.ids.size < loadedIds.length) return 'some';
  return loadedIds.every((id) => selection.ids.has(id)) ? 'all' : 'some';
}
