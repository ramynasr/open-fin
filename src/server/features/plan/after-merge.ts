import type { Db } from '../../../db/client.ts';
import { categories } from '../../../db/schema/index.ts';
import { carriesOnFrom, doOverlap, type PlanItem } from '../../../shared/plan.ts';
import type { WidenedItem } from '../../../shared/records.ts';
import { type CategoryTree, readCategoryTree } from '../../lib/category-tree.ts';
import { readItems } from './read.ts';

/** What the plan was before one category takes the place of another. */
export interface PlanBefore {
  items: PlanItem[];
  tree: CategoryTree;
}

/**
 * The planned items that cover more once `toId` has taken the place of `fromId`: those that moved along,
 * those that covered only one of the two, and those that go on from an item that had ended. An item is in several rows after it was changed from a
 * month on, and is named once.
 */
export function widenedItems(
  db: Db,
  { items, tree }: PlanBefore,
  fromId: string,
  toId: string,
): WidenedItem[] {
  const categoryBefore = new Map(items.map(({ id, categoryId }) => [id, categoryId]));
  const isCoveredBefore = (itemId: string, id: string) =>
    tree.get(id)?.path.includes(categoryBefore.get(itemId) ?? '') ?? false;
  const after = readCategoryTree(db);
  const paths = new Map([...after].map(([id, { path }]) => [id, path]));
  const now = readItems(db);
  const names = new Map(
    db
      .select({ id: categories.id, name: categories.name })
      .from(categories)
      .all()
      .map(({ id, name }) => [id, name]),
  );
  const byId = new Map(items.map((item) => [item.id, item]));
  const doesCarryOn = (item: PlanItem) => {
    const from = carriesOnFrom(item, now);
    const old = byId.get(item.id);
    return from !== undefined && from.id !== (old && carriesOnFrom(old, items))?.id;
  };
  const widened = now
    .map((item) => ({
      ...{ item, carriesOn: doesCarryOn(item) },
      coversMore:
        paths.get(toId)?.includes(item.categoryId) &&
        !(isCoveredBefore(item.id, fromId) && isCoveredBefore(item.id, toId)),
    }))
    .filter(({ carriesOn, coversMore }) => carriesOn || coversMore)
    .map(({ item, carriesOn }) => ({
      name: item.name ?? names.get(item.categoryId) ?? '',
      overlaps: now.some((other) => doOverlap(item, other, paths)),
      carriesOn,
    }));
  return [...Map.groupBy(widened, ({ name }) => name)].map(([name, rows]) => ({
    name,
    overlaps: rows.some(({ overlaps }) => overlaps),
    carriesOn: rows.some(({ carriesOn }) => carriesOn),
  }));
}
