import { and, countDistinct, eq, isNotNull, isNull, max, or, type SQL, sql } from 'drizzle-orm';
import { alias, type SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { Db } from '../../db/client.ts';
import {
  expectedRefunds,
  payees,
  plannedItems,
  recurringSeries,
  transactions,
  transactionTags,
} from '../../db/schema/index.ts';
import { nameKey } from '../../shared/names.ts';
import type { Usage } from '../../shared/records.ts';
import { fail } from './errors.ts';
import { byNameKey } from './names.ts';
import { holdsId, readableRules, rulesForPayee, type StoredUse, storedIds } from './reassign.ts';

const parent = alias(transactions, 'parent');
/** A part of a split stands for the whole transaction. */
const transactionId = sql<string>`coalesce(${transactions.parentId}, ${transactions.id})`;
const isLive = and(isNull(transactions.deletedAt), isNull(parent.deletedAt));
/** The bin has whole transactions, and their parts come back with them. */
const isInBin = or(
  and(isNull(transactions.parentId), isNotNull(transactions.deletedAt)),
  isNotNull(parent.deletedAt),
);

/** The categories of each transaction: one for each, or those of the parts of a split. */
export const transactionsByCategory = (db: Db) =>
  db
    .selectDistinct({ categoryId: transactions.categoryId, transactionId })
    .from(transactions)
    .leftJoin(parent, eq(parent.id, transactions.parentId))
    .where(isLive)
    .all();

/** How many transactions have each tag, on the whole or on a part. */
export function countByTag(db: Db): Map<string, number> {
  const rows = db
    .select({ id: transactionTags.tagId, count: countDistinct(transactionId) })
    .from(transactionTags)
    .innerJoin(transactions, eq(transactions.id, transactionTags.transactionId))
    .leftJoin(parent, eq(parent.id, transactions.parentId))
    .where(isLive)
    .groupBy(transactionTags.tagId)
    .all();
  return new Map(rows.map(({ id, count }) => [id, count]));
}

export interface PayeeUse {
  count: number;
  /** The date of the latest transaction. */
  lastUsed: string | null;
}

/** How many transactions have each payee. A split has it as a whole, so its parts do not count. */
export function countByPayee(db: Db): Map<string, PayeeUse> {
  const { payeeId, parentId, deletedAt, date } = transactions;
  const rows = db
    .select({ payeeId, count: sql<number>`count(*)`, lastUsed: max(date) })
    .from(transactions)
    .where(and(isNotNull(payeeId), isNull(parentId), isNull(deletedAt)))
    .groupBy(payeeId)
    .all();
  return new Map(rows.map(({ payeeId, ...use }) => [payeeId ?? '', use]));
}

/** How many transactions in the bin have each payee. They come back with it, so they use it too. */
export function countInBin(db: Db): Map<string, number> {
  const { payeeId, parentId, deletedAt } = transactions;
  const rows = db
    .select({ payeeId, count: sql<number>`count(*)` })
    .from(transactions)
    .where(and(isNotNull(payeeId), isNull(parentId), isNotNull(deletedAt)))
    .groupBy(payeeId)
    .all();
  return new Map(rows.map(({ payeeId, count }) => [payeeId ?? '', count]));
}

/** The ids of all payees that anything refers to, as `readUsage` counts it. */
export function usedPayees(db: Db): Set<string> {
  const ids = [transactions, recurringSeries, expectedRefunds].flatMap((table) =>
    db
      .selectDistinct({ id: table.payeeId })
      .from(table)
      .where(isNotNull(table.payeeId))
      .all()
      .map(({ id }) => id ?? ''),
  );
  const stored = storedIds
    .filter(({ countedAs }) => countedAs !== 'not counted')
    .flatMap(({ table, column }) =>
      db
        .select({ text: sql<string>`${column}` })
        .from(table)
        .all(),
    )
    .flatMap(({ text }) => text.match(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/g) ?? []);
  const byName = byNameKey(db.select().from(payees).all());
  const ruled = readableRules(db).flatMap(({ actions }) =>
    typeof actions?.payeeName === 'string'
      ? (byName.get(nameKey(actions.payeeName))?.id ?? [])
      : [],
  );
  return new Set([...ids, ...stored, ...ruled]);
}

/** What refers to a category, payee or tag, for asking before it is merged or deleted. */
export function readUsage(db: Db, kind: 'category' | 'payee' | 'tag', id: string): Usage {
  const count = (table: SQLiteTable, ...either: SQL[]) =>
    db
      .select({ value: sql<number>`count(*)` })
      .from(table)
      .where(or(...either))
      .get()?.value ?? 0;
  /** Records with the id somewhere in their JSON. */
  const storing = (use: StoredUse) => {
    const places = storedIds.filter(({ countedAs }) => countedAs === use);
    return places[0] ? count(places[0].table, ...places.map((at) => holdsId(at.column, id))) : 0;
  };

  const isCategory = kind === 'category';
  /** Records that have a category and a payee, and never a tag. */
  const using = (table: typeof recurringSeries | typeof expectedRefunds) =>
    kind === 'tag' ? 0 : count(table, eq(isCategory ? table.categoryId : table.payeeId, id));
  const payee = kind === 'payee' && db.select().from(payees).where(eq(payees.id, id)).get();
  const isUsing =
    kind === 'tag'
      ? sql`${transactions.id} in (select transaction_id from ${transactionTags} where tag_id = ${id})`
      : eq(isCategory ? transactions.categoryId : transactions.payeeId, id);
  const countWhere = (where: SQL | undefined) =>
    db
      .select({ count: countDistinct(transactionId) })
      .from(transactions)
      .leftJoin(parent, eq(parent.id, transactions.parentId))
      .where(and(where, isUsing))
      .get()?.count ?? 0;
  return {
    transactions: countWhere(isLive),
    inBin: countWhere(isInBin),
    payees: isCategory ? count(payees, eq(payees.defaultCategoryId, id)) : 0,
    rules: payee ? rulesForPayee(db, payee.name).length : storing('rules'),
    trackers: storing('trackers'),
    planned: isCategory ? count(plannedItems, eq(plannedItems.categoryId, id)) : 0,
    recurring: using(recurringSeries),
    refunds: using(expectedRefunds),
    savedFilters: storing('savedFilters'),
    savedReports: storing('savedReports'),
    notifications: storing('notifications'),
  };
}

/** Refuses to delete a record that more transactions in the bin have than the owner was told of. */
export function refuseUntold(
  kind: Parameters<typeof readUsage>[1],
  { name }: { name: string },
  { inBin }: Usage,
  toldInBin: number,
) {
  if (inBin <= toldInBin) return;
  const which = inBin === 1 ? 'a transaction' : `${inBin} transactions`;
  const message = `“${name}” has ${which} in the bin, which would come back without this ${kind}. Confirm that first.`;
  fail(409, message, { code: 'in_use' });
}
