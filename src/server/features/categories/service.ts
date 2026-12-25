import { and, eq, isNull, ne } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { categories } from '../../../db/schema/index.ts';
import {
  type CategoryCreate,
  type CategoryItem,
  type CategoryPlace,
  type CategoryUpdate,
  maxDepth,
  treeOf,
} from '../../../shared/categories.ts';
import { named } from '../../../shared/names.ts';
import { isUsed, type Usage } from '../../../shared/records.ts';
import type { CategoryRef } from '../../../shared/reference.ts';
import { fail } from '../../lib/errors.ts';
import { refuseTakenName } from '../../lib/names.ts';
import { reassignCategory } from '../../lib/reassign.ts';
import { readUsage, transactionsByCategory } from '../../lib/usage.ts';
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
  return readCategories(db).map((category) => ({
    ...category,
    ownColour: rows.get(category.id)?.colour ?? null,
    ownHidden: rows.get(category.id)?.hidden ?? false,
    transactionCount: found.get(category.id)?.size ?? 0,
  }));
}

const readTree = (db: Db) => treeOf(readCategories(db));
type Tree = ReturnType<typeof readTree>;

const find = ({ byId }: Tree, id: string): CategoryRef =>
  byId.get(id) ?? fail(404, 'No such category');

function refuseSystem({ name, systemKey }: CategoryRef, action: string) {
  if (!systemKey) return;
  fail(422, `Open Fin relies on “${name}”, so it cannot be ${action}`, { code: 'system_category' });
}

function checkFits(isFitting: boolean) {
  if (isFitting) return;
  fail(422, `Categories go ${maxDepth} levels deep, and this would be one more`, {
    code: 'too_deep',
  });
}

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
    checkFits(tree.depth(parentId) < maxDepth);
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
    if (name !== undefined && name !== category.name) {
      refuseSystem(category, 'renamed');
      refuseTakenName(tx, categories, name, { self: category, among: isUnder(category.parentId) });
    }
    const updatedAt = new Date().toISOString();
    tx.update(categories)
      .set({ ...changes, ...(name !== undefined && named(name)), updatedAt })
      .where(eq(categories.id, id))
      .run();
  });
}

export function placeCategory(db: Db, id: string, { parentId, beforeId }: CategoryPlace) {
  db.transaction((tx) => {
    const tree = readTree(tx);
    const category = find(tree, id);
    refuseSystem(category, 'moved');
    if (parentId !== null) checkTarget(tree, category, parentId);
    checkFits(tree.fits(id, parentId));
    if (parentId !== category.parentId) {
      refuseTakenName(tx, categories, category.name, { among: isUnder(parentId) });
    }
    const order = idsUnder(tree, parentId).filter((other) => other !== id);
    const index = beforeId === null ? order.length : order.indexOf(beforeId);
    if (index === -1) fail(422, 'The next category is not in that place', { code: 'wrong_place' });
    tx.update(categories).set({ parentId }).where(eq(categories.id, id)).run();
    setOrder(tx, order.toSpliced(index, 0, id));
  });
}

/** Whether a category may go under another one, or its records to that one. */
function checkTarget(tree: Tree, category: CategoryRef, targetId: string) {
  const target = find(tree, targetId);
  if (tree.isWithin(targetId, category.id)) {
    fail(422, `“${target.name}” is “${category.name}” or under it`, { code: 'circular' });
  }
  if (target.kind !== category.kind) {
    fail(422, 'Income, spending and transfers stay apart. Choose a category of the same kind.', {
      code: 'other_kind',
    });
  }
}

export function readCategoryUsage(db: Db, id: string): Usage {
  find(readTree(db), id);
  return readUsage(db, 'category', id);
}

/**
 * Deletes a category once `replacementId` says what its records get instead: another category, or
 * null for none. What is under it moves up into its place.
 *
 * Like `mergeCategory`, it returns the ids for `emit('transactions.changed')`.
 */
export function deleteCategory(db: Db, id: string, replacementId?: string | null): string[] {
  return db.transaction((tx) => {
    const tree = readTree(tx);
    const category = find(tree, id);
    refuseSystem(category, 'deleted');
    if (replacementId) checkTarget(tree, category, replacementId);
    const usage = readUsage(tx, 'category', id);
    if (replacementId === undefined && isUsed(usage)) {
      fail(409, `“${category.name}” is in use. Choose what takes its place.`, {
        code: 'in_use',
        details: usage,
      });
    }
    const { parentId } = category;
    const order = idsUnder(tree, parentId).flatMap((other) =>
      other === id ? idsUnder(tree, id) : other,
    );
    return replaceCategory(tx, id, { replacementId, parentId, order });
  });
}

/** Moves everything of a category to another one, with what is under it, and deletes it. */
export function mergeCategory(db: Db, id: string, toId: string): string[] {
  return db.transaction((tx) => {
    const tree = readTree(tx);
    const category = find(tree, id);
    refuseSystem(category, 'merged into another');
    checkTarget(tree, category, toId);
    checkFits(tree.depth(toId) + tree.height(id) - 1 <= maxDepth);
    const order = [...idsUnder(tree, toId).filter((other) => other !== id), ...idsUnder(tree, id)];
    return replaceCategory(tx, id, { replacementId: toId, parentId: toId, order });
  });
}

interface Replacement {
  /** What the records of the category get instead. */
  replacementId: string | null | undefined;
  /** Where the categories under it go, and the order of all that are there then. */
  parentId: string | null;
  order: string[];
}

function replaceCategory(
  db: Db,
  id: string,
  { replacementId, parentId, order }: Replacement,
): string[] {
  const isGoing = eq(categories.id, id);
  const children = db.select().from(categories).where(isUnder(id)).all();
  const own = db.select().from(categories).where(isGoing).get();
  // Its own name is free from here on, also for one under it.
  db.update(categories).set({ nameKey: id }).where(isGoing).run();
  for (const child of children) {
    refuseTakenName(db, categories, child.name, {
      among: and(isUnder(parentId), ne(categories.id, id)),
      isArriving: true,
    });
    // It keeps the look it had from the one above it.
    const look = { colour: child.colour ?? own?.colour, hidden: child.hidden || own?.hidden };
    db.update(categories)
      .set({ ...look, parentId })
      .where(eq(categories.id, child.id))
      .run();
  }
  setOrder(db, order);
  const changed = reassignCategory(db, id, replacementId ?? null);
  db.delete(categories).where(isGoing).run();
  return changed;
}
