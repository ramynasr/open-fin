import { and, eq, isNull, or } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { accounts, categories, tags, transactions } from '../../../db/schema/index.ts';
import type { TransactionCreate, TransactionUpdate } from '../../../shared/transactions.ts';
import { fail } from '../../lib/errors.ts';
import { inIds } from '../../lib/in-ids.ts';
import { payeeIdFor } from '../../lib/payees.ts';
import { createTransaction, updateTransactions } from '../../lib/transactions.ts';
import { dropStaleLinks, readTransfers, rememberLinks } from './links.ts';

/** Turns the name of the payee into its id, and refuses ids of records that do not exist. */
export function resolve<T extends TransactionUpdate>(db: Db, { payeeName, ...values }: T) {
  const { accountId, categoryId, tagIds = [], addTagIds = [] } = values;
  if (accountId && !db.select().from(accounts).where(eq(accounts.id, accountId)).get()) {
    fail(422, 'That account no longer exists');
  }
  if (categoryId && !db.select().from(categories).where(eq(categories.id, categoryId)).get()) {
    fail(422, 'That category no longer exists');
  }
  const wanted = new Set([...tagIds, ...addTagIds]);
  if (db.select().from(tags).where(inIds(tags.id, wanted)).all().length < wanted.size) {
    fail(422, 'One of the tags no longer exists');
  }
  const payeeId = payeeName && payeeIdFor(db, payeeName);
  return { ...values, ...(payeeId !== undefined && { payeeId }) };
}

/** Adds what the owner entered and returns its id. */
export const addTransaction = (db: Db, values: TransactionCreate): string =>
  db.transaction((tx) => {
    const { date, accountId, amount } = values;
    const given = { reviewed: true, ...resolve(tx, values), date, accountId, amount };
    return createTransaction(tx, given, 'manual').id;
  });

/**
 * Makes the owner's changes to one transaction. All values are taken as they should end up, so an
 * exclusion sent together with a transfer category wins over the one that the category brings.
 */
export function changeTransaction(db: Db, id: string, changes: TransactionUpdate): string[] {
  return db.transaction((tx) => {
    const row = findTransaction(tx, id);
    const moves = (['date', 'amount', 'accountId'] as const).some(
      (key) => changes[key] !== undefined && changes[key] !== row[key],
    );
    if (moves && isLinked(tx, id)) {
      fail(422, 'The date, amount and account of a linked transfer belong to both of its sides', {
        code: 'linked_transfer',
      });
    }
    const { excludeFromPlan, excludeFromReports, ...rest } = resolve(tx, changes);
    const changed = [
      ...updateTransactions(tx, [id], rest, 'manual'),
      ...updateTransactions(tx, [id], { excludeFromPlan, excludeFromReports }, 'manual'),
    ];
    return [...new Set(changed)];
  });
}

/** The parts of a split stay as they are: they do not count while the split is deleted. */
export function removeTransaction(db: Db, id: string): string[] {
  findTransaction(db, id);
  return db.transaction((tx) => {
    rememberLinks(tx, [id]);
    return updateTransactions(tx, [id], { deletedAt: new Date().toISOString() }, 'manual');
  });
}

/**
 * Brings back deleted transactions. `unlinkedIds` names those that come back without their transfer,
 * because its sides no longer belong together.
 */
export function restoreTransactions(
  db: Db,
  ids: string[],
): { changedIds: string[]; unlinkedIds: string[] } {
  return db.transaction((tx) => {
    const unlinked = dropStaleLinks(tx, ids);
    const changedIds = updateTransactions(tx, ids, { deletedAt: null }, 'manual');
    return { changedIds, unlinkedIds: [...unlinked] };
  });
}

function findTransaction(db: Db, id: string) {
  const { deletedAt, parentId } = transactions;
  return (
    db
      .select()
      .from(transactions)
      .where(and(eq(transactions.id, id), isNull(parentId), isNull(deletedAt)))
      .get() ?? fail(404, 'No such transaction')
  );
}

/** Whether it, or a part of it, is one side of a transfer. */
function isLinked(db: Db, id: string): boolean {
  const sides = db
    .select({ id: transactions.id })
    .from(transactions)
    .where(or(eq(transactions.id, id), eq(transactions.parentId, id)))
    .all();
  return (
    readTransfers(
      db,
      sides.map((side) => side.id),
    ).size > 0
  );
}
