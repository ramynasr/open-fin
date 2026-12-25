import { type Filter, recordFields } from '../../shared/filters.ts';
import type { CategoryTree } from './category-tree.ts';

type Parts = Record<string, unknown>;

interface Merge {
  from: string;
  to: string;
  /** The categories before the merge and after it. Tags, payees and accounts have none above them. */
  before: CategoryTree;
  after: CategoryTree;
}

/** The list of a filter that does not cover what is under its categories. */
export const ownCategories = 'ownCategoryIds' satisfies keyof Filter;

interface Named {
  field: string;
  id: string;
}
function namedIn(parts: unknown, fields: string[]): Named[] {
  return fields.flatMap((field) => {
    const ids = (parts as Parts | undefined)?.[field];
    return Array.isArray(ids) ? ids.map((id: string) => ({ field, id })) : [];
  });
}

/** Whether leaving out the first leaves out all of the second. */
const covers = (tree: CategoryTree, outer: Named, inner: Named) =>
  outer.field === ownCategories
    ? inner.field === ownCategories && inner.id === outer.id
    : inner.id === outer.id || (tree.get(inner.id)?.path.includes(outer.id) ?? false);

const without = (parts: Parts, gone: Named[]): Parts =>
  Object.fromEntries(
    Object.entries(parts).flatMap(([field, value]) => {
      if (!Array.isArray(value)) return [[field, value]];
      const rest = value.filter(
        (id) => !gone.some((item) => item.field === field && item.id === id),
      );
      return rest.length > 0 || value.length === 0 ? [[field, rest]] : [];
    }),
  );

/**
 * What a left out category covered besides what the filter asks for, once the category itself is no
 * longer left out. Only what the filter would find otherwise.
 */
function restOf(outer: Named, wanted: Named[], live: Named[], { from, to, before, after }: Merge) {
  const rest: Named[] = [];
  const isFound = (part: Named) => wanted.some((other) => covers(after, other, part));
  function visit(id: string) {
    const own = { field: ownCategories, id };
    if (id !== to && isFound(own)) rest.push(own);
    for (const [child, { path }] of after) {
      const whole = { field: 'categoryIds', id: child };
      if (path.at(-2) !== id || child === from || !covers(before, outer, whole)) continue;
      if (live.some((part) => covers(after, whole, part))) visit(child);
      else if (isFound(whole) || wanted.some((part) => covers(after, whole, part)))
        rest.push(whole);
    }
  }
  visit(outer.id === from ? to : outer.id);
  return rest;
}

/** Whether a filter leaves out every category that it asks for, wherever it is inside `value`. */
export function findsNothing(value: unknown, tree: CategoryTree): boolean {
  if (value === null || typeof value !== 'object') return false;
  const { exclude, except, uncategorised, ...parts } = value as Parts;
  const isTurned = Array.isArray(exclude) && exclude.includes('categories');
  const fields = ['categoryIds', ownCategories];
  const wanted = isTurned || uncategorised ? [] : namedIn(parts, fields);
  const leftOut = namedIn(except, fields);
  if (wanted.length > 0 && wanted.every((part) => leftOut.some((out) => covers(tree, out, part)))) {
    return true;
  }
  return Object.values(parts).some((part) => findsNothing(part, tree));
}

/**
 * Whether a merge took something from what a filter finds, wherever that is inside the values: "all but
 * Snacks" is "all but Food" once Snacks went into Food. It goes by what the filter says, not by lines.
 */
export function findsLess(next: unknown, stored: unknown, merge: Merge): boolean {
  if (stored === null || typeof stored !== 'object') return false;
  const [now, then] = [(next ?? {}) as Parts, stored as Parts];
  const { from, to, before, after } = merge;
  const isLess = Object.entries(recordFields).some(([list, names]) => {
    const isCategory = list === 'categories';
    const field = isCategory ? ownCategories : names.ids;
    return (isCategory ? [...before.keys()] : [from, to]).some(
      (id) =>
        finds(then, list, { field, id }, before) &&
        !finds(now, list, { field, id: id === from ? to : id }, after),
    );
  });
  const parts = Object.keys(then).filter((key) => key !== 'except');
  return isLess || parts.some((key) => findsLess(now[key], then[key], merge));
}

/** Whether a filter lets through what is directly in one record, as far as this list decides. */
function finds(parts: Parts, list: string, record: Named, tree: CategoryTree): boolean {
  const names = Object.values(recordFields[list as keyof typeof recordFields]) as string[];
  const fields = names.filter((name) => name.endsWith('Ids'));
  const isTurned = Array.isArray(parts.exclude) && parts.exclude.includes(list);
  const [main, apart] = [namedIn(parts, fields), namedIn(parts.except, fields)];
  const isIn = (all: Named[]) => all.some((part) => covers(tree, part, record));
  if (isIn(apart) || (isTurned && isIn(main))) return false;
  return isTurned || !names.some((name) => parts[name]) || isIn(main);
}

/**
 * "Food but not Snacks" becomes "Food but not Food" when Snacks goes into Food, and that finds nothing.
 * So the filter then leaves nothing out that it asks for. Where it also asks for more around that, as
 * in "all of Food, and Snacks, but not Groceries" with Snacks going into Groceries, what it asks for
 * goes instead, so that it never finds what it still leaves out. What contradicted itself before stays.
 * What was under a part that goes was left out with it, and stays so by its own name: "Food but not
 * Chips", when Chips was under Snacks. Only the lines directly in `to` can no longer be told apart.
 *
 * Gives null when there is nothing to change. `stored` is the filter as it was, and `next` the same with
 * the new id in place of the old one.
 */
export function withoutConflicts(next: Parts, stored: Parts, merge: Merge): Parts | null {
  if (!next.except || !stored.except) return null;
  const { from, to, before, after } = merge;
  const moved = ({ field, id }: Named): Named => ({ field, id: id === from ? to : id });
  const isSame = (a: Named, b: Named) => a.field === b.field && a.id === b.id;
  const turned = Array.isArray(next.exclude) ? next.exclude : [];
  const goneWanted: Named[] = [];
  const goneLeftOut: Named[] = [];
  const stillLeftOut: Named[] = [];
  for (const [list, names] of Object.entries(recordFields)) {
    if (turned.includes(list)) continue;
    const fields = Object.values(names).filter((name) => name.endsWith('Ids'));
    const wanted = namedIn(stored, fields);
    const leftOut = namedIn(stored.except, fields);
    const wasDead = (inner: Named) => leftOut.some((outer) => covers(before, outer, inner));
    const isLeftOut = (a: Named) => leftOut.some((b) => isSame(a, b));
    // "Food, but not what is directly in it" can be meant, so that only goes when nobody said it.
    // Said of what goes into Food, it was not said of Food, which the filter found until now.
    const isUnsaid = (a: Named, b: Named) =>
      moved(a).id === moved(b).id &&
      ((a.id === from && b.id === to && !wasDead(b) && !isLeftOut({ ...a, id: to })) ||
        !leftOut.some((x) =>
          wanted.some(
            (y) => x.id === y.id && isSame(moved(x), moved(a)) && isSame(moved(y), moved(b)),
          ),
        ));
    for (const outer of leftOut) {
      const hit = wanted.filter((inner) =>
        covers(after, moved(outer), moved(inner)) ? !wasDead(inner) : isUnsaid(outer, inner),
      );
      if (hit.length === 0) continue;
      const isInMore = wanted.some(
        (around) =>
          !covers(after, moved(outer), moved(around)) &&
          moved(around).id !== moved(outer).id &&
          covers(after, moved(around), moved(outer)),
      );
      if (isInMore) goneWanted.push(...hit.map(moved));
      else {
        goneLeftOut.push(moved(outer));
        if (outer.field === 'categoryIds') {
          const live = wanted.filter((inner) => !wasDead(inner)).map(moved);
          stillLeftOut.push(...restOf(outer, wanted.map(moved), live, merge));
        }
      }
    }
  }
  if (goneWanted.length + goneLeftOut.length === 0) return null;
  const { except, ...asked } = next;
  const rest = without(except as Parts, goneLeftOut);
  for (const { field, id } of stillLeftOut) {
    const ids = (rest[field] ?? []) as string[];
    if (!ids.includes(id)) rest[field] = [...ids, id];
  }
  return { ...without(asked, goneWanted), ...(Object.keys(rest).length > 0 && { except: rest }) };
}
