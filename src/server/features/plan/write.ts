import { and, eq, gte, isNull, max } from 'drizzle-orm';
import type { z } from 'zod';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  categories,
  planMonths,
  plannedItemMonths,
  plannedItems,
  planSettings,
  transactions,
} from '../../../db/schema/index.ts';
import { addPeriods, today } from '../../../shared/dates.ts';
import { carriesOnFrom, doOverlap, type ItemMonth, type PlanItem } from '../../../shared/plan.ts';
import type {
  itemCreate,
  itemEnd,
  itemMonthUpdate,
  itemUpdate,
  markUpdate,
  monthUpdate,
  settingsUpdate,
} from '../../../shared/plan-api.ts';
import { readCategoryTree } from '../../lib/category-tree.ts';
import { fail } from '../../lib/errors.ts';
import { updateTransactions } from '../../lib/transactions.ts';
import {
  checkReach,
  itemVersion,
  monthVersion,
  readItems,
  readSettings,
  settingsVersion,
} from './read.ts';

const stamp = () => new Date().toISOString();

function refuseOutdated(actual: string, seen: string) {
  if (actual === seen) return;
  fail(409, 'The plan was changed elsewhere meanwhile', { code: 'plan_changed' });
}

/** The item as it is in a month. One that is not there in that month cannot be changed from it. */
function findItem(db: Db, id: string, month: string, version: string): PlanItem {
  const item = readItems(db).find((each) => each.id === id) ?? fail(404, 'No such planned item');
  checkReach(month, today());
  if (month < item.startMonth || (item.endMonth !== null && month > item.endMonth)) {
    fail(422, 'This is not planned in that month', { code: 'other_month' });
  }
  refuseOutdated(itemVersion(item, month), version);
  return item;
}

/** Refuses a category that is no spending, or that something else is planned for in the same months. */
function checkCategory(db: Db, item: PlanItem) {
  const tree = readCategoryTree(db);
  const kind = tree.get(item.categoryId)?.kind;
  if (!kind) fail(422, 'That category no longer exists', { code: 'unknown_category' });
  if (kind !== 'expense') {
    fail(422, 'Plan for a category of spending', { code: 'not_spending' });
  }
  const paths = new Map([...tree].map(([id, { path }]) => [id, path]));
  const other = readItems(db).find((each) => doOverlap(item, each, paths));
  if (!other) return;
  const category = db.select().from(categories).where(eq(categories.id, other.categoryId)).get();
  fail(409, `“${other.name ?? category?.name}” is planned already and covers the same spending`, {
    code: 'category_planned',
    details: { id: other.id, categoryId: other.categoryId, startMonth: other.startMonth },
  });
}

const isOwn = (id: string, month: string) =>
  and(eq(plannedItemMonths.plannedItemId, id), eq(plannedItemMonths.month, month));
const isFrom = (id: string, month: string) =>
  and(eq(plannedItemMonths.plannedItemId, id), gte(plannedItemMonths.month, month));

/** Planned for one month, and not a month of something that carries on. */
const isSingle = ({ startMonth, endMonth, rollover }: PlanItem) =>
  startMonth === endMonth && !rollover;

/** Keeps a row only for a month that is different. */
function saveMonth(db: Db, plannedItemId: string, { month, ...own }: ItemMonth) {
  db.delete(plannedItemMonths).where(isOwn(plannedItemId, month)).run();
  const { target, rolloverIn, released, skipped } = own;
  if (target === null && rolloverIn === null && !released && !skipped) return;
  db.insert(plannedItemMonths)
    .values({ plannedItemId, month, ...own })
    .run();
}

export function createItem(db: Db, given: z.output<typeof itemCreate>): { id: string } {
  const { once, openingRollover, startMonth, ...values } = given;
  checkReach(startMonth, today());
  return db.transaction((tx) => {
    const last = tx
      .select({ position: max(plannedItems.position) })
      .from(plannedItems)
      .get();
    const item = {
      ...{ ...values, startMonth, endMonth: once ? startMonth : null },
      openingRollover: values.rollover ? (openingRollover ?? 0) : 0,
    };
    checkCategory(tx, { ...item, id: '', months: [] });
    const { id } = tx
      .insert(plannedItems)
      .values({ ...item, position: (last?.position ?? -1) + 1 })
      .returning({ id: plannedItems.id })
      .get();
    // What the owner enters wins over what is left of an item that this one carries on from.
    const items = readItems(tx);
    const saved = items.find((each) => each.id === id);
    if (openingRollover !== undefined && saved && carriesOnFrom(saved, items)) {
      const own = { target: null, rolloverIn: openingRollover, released: false, skipped: false };
      saveMonth(tx, id, { month: startMonth, ...own });
    }
    return { id };
  });
}

/**
 * Changes an item from a month on. What it counted for in the months before must stay, so when a figure
 * changes the item ends there, and another one carries on with what is left over. A target that a later
 * month has of its own stays, and so does what was already changed from a later month on.
 */
export function updateItem(
  db: Db,
  id: string,
  { month, version, ...changes }: z.output<typeof itemUpdate>,
): { id: string } {
  return db.transaction((tx) => {
    const item = findItem(tx, id, month, version);
    const next = { ...item, ...changes };
    if (next.rollover && item.startMonth === item.endMonth && !item.rollover) {
      fail(422, 'What is planned for one month has no next month to roll over to', {
        code: 'once_only',
      });
    }
    const { name, categoryId, target, rollover } = next;
    const isMoved = categoryId !== item.categoryId;
    if (isMoved) checkCategory(tx, { ...next, startMonth: month });
    const isOther = isMoved || target !== item.target || rollover !== item.rollover;
    let ownId = id;
    if (isOther && month > item.startMonth) {
      const { currency, endMonth } = item;
      const row = tx.select().from(plannedItems).where(eq(plannedItems.id, id)).get();
      const own = { name, categoryId, target, rollover, currency, endMonth, startMonth: month };
      ownId = tx
        .insert(plannedItems)
        .values({ ...own, position: row?.position })
        .returning({ id: plannedItems.id })
        .get().id;
      tx.update(plannedItemMonths).set({ plannedItemId: ownId }).where(isFrom(id, month)).run();
      const before = { endMonth: addPeriods(month, -1), updatedAt: stamp() };
      tx.update(plannedItems).set(before).where(eq(plannedItems.id, id)).run();
    } else {
      const values = { name, categoryId, target, rollover, updatedAt: stamp() };
      tx.update(plannedItems).set(values).where(eq(plannedItems.id, id)).run();
    }
    // A target for this month alone would hide the new one in the very month it was entered in.
    const own = item.months.find((each) => each.month === month);
    if (changes.target !== undefined && own) saveMonth(tx, ownId, { ...own, target: null });
    return { id: ownId };
  });
}

/** Changes one month of an item, and no other. */
export function updateItemMonth(
  db: Db,
  id: string,
  month: string,
  { version, ...changes }: z.output<typeof itemMonthUpdate>,
) {
  db.transaction((tx) => {
    const item = findItem(tx, id, month, version);
    const { rolloverIn, released } = changes;
    if (typeof rolloverIn === 'number' && !item.rollover) {
      fail(422, 'Nothing rolls over here. Turn that on first.', { code: 'no_rollover' });
    }
    if (released && item.rollover) {
      fail(422, 'What is left here rolls over to the next month', { code: 'rolls_over' });
    }
    if (released && month > today().slice(0, 7)) {
      fail(422, 'This month has not begun. Change the target instead.', { code: 'not_begun' });
    }
    const none = { target: null, rolloverIn: null, released: false, skipped: false };
    const own = item.months.find((each) => each.month === month);
    const next = { ...none, ...own, ...changes, month };
    saveMonth(tx, id, { ...next, target: next.target === item.target ? null : next.target });
  });
}

/**
 * Takes an item out of the plan from a month on, with what carries straight on from it: a change from a
 * later month would otherwise bring it back.
 */
export function endItem(db: Db, id: string, { month, version }: z.output<typeof itemEnd>) {
  db.transaction((tx) => {
    const item = findItem(tx, id, month, version);
    const items = readItems(tx);
    let { endMonth } = item;
    while (endMonth !== null) {
      const next = addPeriods(endMonth, 1);
      const later = items.find(
        ({ startMonth, categoryId, currency }) =>
          startMonth === next && categoryId === item.categoryId && currency === item.currency,
      );
      if (!later || isSingle(item) || isSingle(later)) break;
      tx.delete(plannedItems).where(eq(plannedItems.id, later.id)).run();
      endMonth = later.endMonth;
    }
    if (month <= item.startMonth) {
      tx.delete(plannedItems).where(eq(plannedItems.id, id)).run();
      return;
    }
    const values = { endMonth: addPeriods(month, -1), updatedAt: stamp() };
    tx.update(plannedItems).set(values).where(eq(plannedItems.id, id)).run();
    tx.delete(plannedItemMonths).where(isFrom(id, month)).run();
  });
}

export function updateMonth(
  db: Db,
  month: string,
  { currency, version, customIncome }: z.output<typeof monthUpdate>,
) {
  checkReach(month, today());
  db.transaction((tx) => {
    const isMonth = and(eq(planMonths.month, month), eq(planMonths.currency, currency));
    const row = tx.select().from(planMonths).where(isMonth).get();
    refuseOutdated(monthVersion(row?.customIncome ?? null), version);
    tx.insert(planMonths)
      .values({ month, currency, customIncome })
      .onConflictDoUpdate({
        target: [planMonths.month, planMonths.currency],
        set: { customIncome, updatedAt: stamp() },
      })
      .run();
  });
}

export function updateSettings(db: Db, { version, ...settings }: z.output<typeof settingsUpdate>) {
  db.transaction((tx) => {
    refuseOutdated(settingsVersion(readSettings(tx, settings.currency)), version);
    tx.insert(planSettings)
      .values(settings)
      .onConflictDoUpdate({
        target: planSettings.currency,
        set: { ...settings, updatedAt: stamp() },
      })
      .run();
  });
}

/**
 * Counts a transaction as income or as a bill although it belongs to no series, or takes that back. It is
 * for the whole of a split: a mark of one of its parts goes. Returns the ids for
 * `emit('transactions.changed')`.
 */
export function markTransaction(
  db: Db,
  id: string,
  { section, before }: z.output<typeof markUpdate>,
): string[] {
  return db.transaction((tx) => {
    const { parentId, deletedAt } = transactions;
    const found = tx
      .select({ row: transactions, isAccountOut: accounts.excludeFromPlan })
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .where(and(eq(transactions.id, id), isNull(parentId), isNull(deletedAt)))
      .get();
    if (!found) return fail(404, 'No such transaction');
    const { row, isAccountOut } = found;
    if (row.planSection !== before) refuseOutdated('now', 'before');
    if (section !== null) {
      if (row.recurringOccurrenceId) {
        fail(422, 'This pays something that repeats, and counts with that', { code: 'in_series' });
      }
      if (row.excludeFromPlan || isAccountOut) {
        fail(422, 'This is left out of the plan. Count it in the plan first.', {
          code: 'left_out',
        });
      }
      if (section === 'income' ? row.amount <= 0 : row.amount >= 0) {
        const message = section === 'income' ? 'Income is money in' : 'A bill is money out';
        fail(422, message, { code: 'wrong_direction' });
      }
    }
    const parts = tx
      .select({ id: transactions.id })
      .from(transactions)
      .where(and(eq(parentId, id), isNull(deletedAt)))
      .all()
      .map((part) => part.id);
    const changed = [
      ...updateTransactions(tx, [id], { planSection: section }, 'manual'),
      ...updateTransactions(tx, parts, { planSection: null }, 'manual'),
    ];
    return [...new Set(changed)];
  });
}
