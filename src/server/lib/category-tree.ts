import type { Db } from '../../db/client.ts';
import { categories } from '../../db/schema/index.ts';
import type { CategoryKind } from '../../shared/lists.ts';

/** Every category with its path from the root, whose kind counts for all under it. */
export type CategoryTree = Map<string, { kind: CategoryKind; path: string[] }>;

export function readCategoryTree(db: Db): CategoryTree {
  const { id, parentId, kind } = categories;
  const rows = db.select({ id, parentId, kind }).from(categories).all();
  const byId = new Map(rows.map((row) => [row.id, row]));
  return new Map(
    rows.map((row) => {
      const path = [row.id];
      let root = row;
      for (let up = byId.get(root.parentId ?? ''); up; up = byId.get(up.parentId ?? '')) {
        path.unshift(up.id);
        root = up;
      }
      return [row.id, { kind: root.kind, path }];
    }),
  );
}

/**
 * The exclusions a transaction gets with its category: both for a transfer, which is neither
 * income nor spending, and none otherwise. The owner may change them afterwards.
 */
export function defaultExclusions(tree: CategoryTree, categoryId: string | null | undefined) {
  const isTransfer = !!categoryId && tree.get(categoryId)?.kind === 'transfer';
  return { excludeFromPlan: isTransfer, excludeFromReports: isTransfer };
}
