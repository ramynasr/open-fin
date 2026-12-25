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
 * "Food but not Snacks" becomes "Food but not Food" when Snacks goes into Food, and that finds nothing.
 * So the filter then leaves nothing out that it asks for. Where it also asks for more around that, as
 * in "all of Food, and Snacks, but not Groceries" with Snacks going into Groceries, what it asks for
 * goes instead, so that it never finds what it still leaves out. What contradicted itself before stays.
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
  for (const [list, names] of Object.entries(recordFields)) {
    if (turned.includes(list)) continue;
    const fields = Object.values(names).filter((name) => name.endsWith('Ids'));
    const wanted = namedIn(stored, fields);
    const leftOut = namedIn(stored.except, fields);
    const wasDead = (inner: Named) => leftOut.some((outer) => covers(before, outer, inner));
    // "Food, but not what is directly in it" can be meant, so that only goes when nobody said it.
    const isUnsaid = (a: Named, b: Named) =>
      moved(a).id === moved(b).id &&
      !leftOut.some((x) =>
        wanted.some(
          (y) => x.id === y.id && isSame(moved(x), moved(a)) && isSame(moved(y), moved(b)),
        ),
      );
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
      else goneLeftOut.push(moved(outer));
    }
  }
  if (goneWanted.length + goneLeftOut.length === 0) return null;
  const { except, ...asked } = next;
  const rest = without(except as Parts, goneLeftOut);
  return { ...without(asked, goneWanted), ...(Object.keys(rest).length > 0 && { except: rest }) };
}
