import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { categories, payees, rules } from '../../../db/schema/index.ts';
import {
  type CategoryCreate,
  type CategoryDelete,
  type CategoryItem,
  type CategoryPlace,
  type CategoryUpdate,
  maxDepth,
  treeOf,
} from '../../../shared/categories.ts';
import { named } from '../../../shared/names.ts';
import {
  type AdjustedFilter,
  isUsed,
  type Usage,
  type WidenedItem,
} from '../../../shared/records.ts';
import type { CategoryRef } from '../../../shared/reference.ts';
import { readCategoryTree } from '../../lib/category-tree.ts';
import { fail } from '../../lib/errors.ts';
import { refuseTakenName } from '../../lib/names.ts';
import { emptiedFilters, reassignCategory } from '../../lib/reassign.ts';
import { readUsage, refuseUntold, transactionsByCategory } from '../../lib/usage.ts';
import { widenedItems } from '../plan/after-merge.ts';
import { readItems } from '../plan/read.ts';
import { readCategories } from '../reference/service.ts';

export function listCategories(db: Db): CategoryItem[] {
  const rows = new Map(
    db
      .select()
      .from(categories)
      .all()
      .map((row) => [row.id, row]),
  );
  // Sets, because the parts of one split can be in several categories under the same one.
  const found = new Map<string, Set<string>>();
  for (const { categoryId, transactionId } of transactionsByCategory(db)) {
    for (let id = categoryId; id; id = rows.get(id)?.parentId ?? null) {
      found.set(id, (found.get(id) ?? new Set()).add(transactionId));
    }
  }
  const filedBy = countFiling(db, (id) => rows.get(id)?.parentId ?? null);
  return readCategories(db).map((category) => ({
    ...category,
    filedBy: filedBy(category.id),
    ownColour: rows.get(category.id)?.colour ?? null,
    ownHidden: rows.get(category.id)?.hidden ?? false,
    transactionCount: found.get(category.id)?.size ?? 0,
  }));
}

/** Gives what the rules and payees that name a category, or one under it, come to. */
function countFiling(db: Db, parentOf: (id: string) => string | null) {
  const found = new Map<string, CategoryItem['filedBy']>();
  const count = (use: keyof CategoryItem['filedBy'], categoryId: string | null) => {
    for (let id = categoryId; id; id = parentOf(id)) {
      const known = found.get(id) ?? { rules: 0, payees: 0 };
      found.set(id, { ...known, [use]: known[use] + 1 });
    }
  };
  const ruled = db
    .select({ id: sql<string | null>`${rules.actions} ->> '$.categoryId'` })
    .from(rules)
    .where(sql`json_valid(${rules.actions})`)
    .all();
  for (const { id } of ruled) count('rules', id);
  for (const { id } of db.select({ id: payees.defaultCategoryId }).from(payees).all()) {
    count('payees', id);
  }
  return (id: string) => found.get(id) ?? { rules: 0, payees: 0 };
}

const readTree = (db: Db) => treeOf(readCategories(db));
type Tree = ReturnType<typeof readTree>;

const find = ({ byId }: Tree, id: string): CategoryRef =>
  byId.get(id) ?? fail(404, 'No such category');

function refuseSystem({ name, systemKey }: CategoryRef, action: string) {
  if (!systemKey) return;
  fail(422, `Open Fin relies on “${name}”, so it cannot be ${action}`, { code: 'system_category' });
}

const tooDeep = `Categories go ${maxDepth} levels deep, and this would be one more`;

const isUnder = (parentId: string | null) =>
  parentId === null ? isNull(categories.parentId) : eq(categories.parentId, parentId);

const idsUnder = (tree: Tree, parentId: string | null) =>
  tree.children(parentId).map(({ id }) => id);

/** Gives siblings the order of the list. */
function setOrder(db: Db, ids: string[]) {
  for (const [sortOrder, id] of ids.entries()) {
    db.update(categories).set({ sortOrder }).where(eq(categories.id, id)).run();
  }
}

export function createCategory(db: Db, values: CategoryCreate): { id: string } {
  const { name, parentId, kind = 'expense', ...look } = values;
  return db.transaction((tx) => {
    const tree = readTree(tx);
    const parent = parentId === null ? null : find(tree, parentId);
    if (tree.depth(parentId) >= maxDepth) fail(422, tooDeep, { code: 'too_deep' });
    refuseTakenName(tx, categories, name, { among: isUnder(parentId) });
    const { id } = tx
      .insert(categories)
      .values({ ...named(name), ...look, parentId, kind: parent?.kind ?? kind })
      .returning()
      .get();
    setOrder(tx, [...idsUnder(tree, parentId), id]);
    return { id };
  });
}

export function updateCategory(db: Db, id: string, { name, ...changes }: CategoryUpdate) {
  db.transaction((tx) => {
    const category = find(readTree(tx), id);
    // A form sends every field, also the name of a system category as it is.
    const isOther = name !== undefined && name !== category.name;
    if (isOther) {
      refuseSystem(category, 'renamed');
      refuseTakenName(tx, categories, name, { self: category, among: isUnder(category.parentId) });
    }
    const updatedAt = new Date().toISOString();
    tx.update(categories)
      .set({ ...changes, ...(isOther && named(name)), updatedAt })
      .where(eq(categories.id, id))
      .run();
  });
}

/**
 * Gives the saved filters and reports that find nothing any more, because what they ask for is now
 * under what they leave out. Nothing in them changes: the owner can move the category back.
 */
export function placeCategory(
  db: Db,
  id: string,
  { parentId, beforeId }: CategoryPlace,
): AdjustedFilter[] {
  return db.transaction((tx) => {
    const before = readCategoryTree(tx);
    const tree = readTree(tx);
    const category = find(tree, id);
    refuseSystem(category, 'moved');
    if (parentId !== null) checkTarget(tree, category, 'move', parentId);
    if (parentId !== category.parentId) {
      refuseTakenName(tx, categories, category.name, { among: isUnder(parentId) });
    }
    const order = idsUnder(tree, parentId).filter((other) => other !== id);
    const index = beforeId === null ? order.length : order.indexOf(beforeId);
    if (index === -1) fail(422, 'The next category is not in that place', { code: 'wrong_place' });
    tx.update(categories).set({ parentId }).where(eq(categories.id, id)).run();
    setOrder(tx, order.toSpliced(index, 0, id));
    return parentId === category.parentId ? [] : emptiedFilters(tx, before);
  });
}

function checkTarget(
  tree: Tree,
  { id, name }: CategoryRef,
  action: Parameters<Tree['whyNot']>[1],
  targetId: string,
) {
  const target = find(tree, targetId);
  const code = tree.whyNot(id, action, targetId);
  if (!code) return;
  const messages = {
    circular: `“${target.name}” is “${name}”${action === 'replace' ? '' : ' or under it'}`,
    other_kind: 'Income, spending and transfers stay apart. Choose a category of the same kind.',
    too_deep: tooDeep,
  };
  fail(422, messages[code], { code });
}

export function readCategoryUsage(db: Db, id: string): Usage {
  find(readTree(db), id);
  return readUsage(db, 'category', id);
}

/**
 * Deletes a category once `replacementId` says what its records get instead: another category, or
 * null for none. What is under it moves up into its place. Transactions in the bin get the same as the
 * others, and it stays when more of them have it than the owner was told of.
 *
 * Like `mergeCategory`, it returns the ids for `emit('transactions.changed')`, and adds to `adjusted`
 * what the owner should look at.
 */
export function deleteCategory(
  db: Db,
  id: string,
  { replacementId, inBin = 0 }: CategoryDelete,
  adjusted: AdjustedFilter[] = [],
  planned: WidenedItem[] = [],
): string[] {
  return db.transaction((tx) => {
    const tree = readTree(tx);
    const category = find(tree, id);
    refuseSystem(category, 'deleted');
    if (replacementId) checkTarget(tree, category, 'replace', replacementId);
    const usage = readUsage(tx, 'category', id);
    if (replacementId === undefined && isUsed(usage)) {
      fail(409, `“${category.name}” is in use. Choose what takes its place.`, {
        code: 'in_use',
        details: usage,
      });
    }
    refuseUntold('category', category, usage, inBin);
    if (replacementId === null && category.kind === 'transfer' && isUsed(usage)) {
      fail(422, 'Without it, transfers would count as income and spending. Choose another one.', {
        code: 'transfer_needed',
      });
    }
    // An import that is not saved yet is no use of it, but its rows must stay transfers too.
    const standIn =
      category.kind === 'transfer'
        ? [...tree.byId.values()].find(({ systemKey }) => systemKey === 'transfer')
        : undefined;
    const toId = replacementId ?? standIn?.id ?? null;
    const { parentId } = category;
    const rising = idsUnder(tree, id);
    const order = idsUnder(tree, parentId).flatMap((other) => (other === id ? rising : other));
    // Under a replacement that is above it, they stay covered.
    const released = toId && tree.isWithin(parentId, toId) ? [] : rising;
    return replaceCategory(tx, tree, id, {
      ...{ replacementId: toId, parentId, order, released, adjusted, planned },
    });
  });
}

/** Moves everything of a category to another one, with what is under it, and deletes it. */
export function mergeCategory(
  db: Db,
  id: string,
  toId: string,
  adjusted: AdjustedFilter[] = [],
  planned: WidenedItem[] = [],
): string[] {
  return db.transaction((tx) => {
    const tree = readTree(tx);
    const category = find(tree, id);
    refuseSystem(category, 'merged into another');
    checkTarget(tree, category, 'merge', toId);
    const order = [...idsUnder(tree, toId).filter((other) => other !== id), ...idsUnder(tree, id)];
    return replaceCategory(tx, tree, id, {
      ...{ replacementId: toId, parentId: toId, order, adjusted, planned },
    });
  });
}

interface Replacement {
  /** What the records of the category get instead. */
  replacementId: string | null;
  /** Where the categories under it go, and the order of all that are there then. */
  parentId: string | null;
  order: string[];
  /** Those of them that do not go under the replacement, so that filters name them as well. */
  released?: string[];
  adjusted: AdjustedFilter[];
  planned: WidenedItem[];
}

function replaceCategory(
  db: Db,
  tree: Tree,
  id: string,
  { replacementId, parentId, order, released, adjusted, planned }: Replacement,
): string[] {
  const isGoing = eq(categories.id, id);
  const parent = parentId === null ? null : find(tree, parentId);
  const before = readCategoryTree(db);
  const planBefore = { items: readItems(db), tree: before };
  // Its own name is free from here on, also for one under it.
  db.update(categories).set({ nameKey: id }).where(isGoing).run();
  for (const child of tree.children(id)) {
    refuseTakenName(db, categories, child.name, {
      among: and(isUnder(parentId), ne(categories.id, id)),
      isArriving: true,
    });
    // It keeps the look it had from the ones above it where the new one gives another. But in a merge
    // one that had no colour takes that of the target, and one under a hidden target is hidden too.
    const look = {
      ...(child.colour !== (parent?.colour ?? null) && { colour: child.colour }),
      ...(child.hidden && !parent?.hidden && { hidden: true }),
    };
    db.update(categories)
      .set({ ...look, parentId })
      .where(eq(categories.id, child.id))
      .run();
  }
  setOrder(db, order);
  const changed = reassignCategory(db, id, replacementId, released, { adjusted, before });
  db.delete(categories).where(isGoing).run();
  if (replacementId) planned.push(...widenedItems(db, planBefore, id, replacementId));
  return changed;
}
