/**
 * What is selected in a list that may be only partly loaded. `matching` stands for every row the
 * current query finds, loaded or not, apart from the ones taken out by hand, so the server can run
 * an action over the query. The owner of the query resets it when the query changes.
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

export function selectionCount(selection: RowSelection, matchingCount: number): number {
  return selection.kind === 'rows' ? selection.ids.size : matchingCount - selection.except.size;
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
  return loadedIds.every((id) => selection.ids.has(id)) ? 'all' : 'some';
}
