import { and, eq, isNull, or } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { accounts, categories, tags, transactions } from '../../../db/schema/index.ts';
import type {
  PartInput,
  TransactionCreate,
  TransactionUpdate,
} from '../../../shared/transactions.ts';
import { fail } from '../../lib/errors.ts';
import { inIds } from '../../lib/in-ids.ts';
import { payeeIdFor } from '../../lib/payees.ts';
import {
  createTransaction,
  refuseOutdated,
  setParts,
  updateTransactions,
} from '../../lib/transactions.ts';
import { dropStaleLinks, readTransfers, rememberLinks } from './links.ts';

/** Turns the name of the payee into its id, and refuses ids of records that do not exist. */
export function resolve<T extends TransactionUpdate>(db: Db, { payeeName, ...values }: T) {
  const { accountId, tagIds = [], addTagIds = [], parts = [] } = values;
  if (accountId && !db.select().from(accounts).where(eq(accounts.id, accountId)).get()) {
    fail(422, 'That account no longer exists');
  }
  const chosen = new Set([values, ...parts].flatMap(({ categoryId }) => categoryId ?? []));
  const found = db.select().from(categories).where(inIds(categories.id, chosen)).all();
  if (found.length < chosen.size) fail(422, 'That category no longer exists');
  const wanted = new Set([
    ...tagIds,
    ...addTagIds,
    ...parts.flatMap((part) => [...(part.tagIds ?? []), ...(part.addTagIds ?? [])]),
  ]);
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
    const { amountBefore, partsBefore, ...wanted } = changes;
    // First, because anything else that is wrong may come from that.
    if (amountBefore !== undefined && partsBefore) {
      refuseOutdated(tx, id, { amount: amountBefore, parts: partsBefore });
    }
    keepLinkedSides(tx, row, wanted);
    const { parts, excludeFromPlan, excludeFromReports, ...rest } = resolve(tx, wanted);
    const changed = [
      ...(parts ? replaceParts(tx, id, parts, rest.amount) : []),
      ...updateTransactions(tx, [id], rest, 'manual'),
      ...updateTransactions(tx, [id], { excludeFromPlan, excludeFromReports }, 'manual'),
    ];
    return [...new Set(changed)];
  });
}

/** The exclusions of existing parts come after their category, as in `changeTransaction`. */
function replaceParts(db: Db, id: string, parts: PartInput[], amount?: number): string[] {
  const wanted = parts.map((part) => {
    // A new part takes its exclusions along with its category, like a new transaction.
    if (!part.id) return part;
    const { excludeFromPlan: _, excludeFromReports: __, ...rest } = part;
    return rest;
  });
  setParts(db, id, wanted, 'manual', { amount });
  for (const { id: partId, excludeFromPlan, excludeFromReports } of parts) {
    if (!partId) continue;
    updateTransactions(db, [partId], { excludeFromPlan, excludeFromReports }, 'manual');
  }
  return [id];
}

/** Refuses what would make the sides of a linked transfer disagree. */
function keepLinkedSides(db: Db, row: { id: string } & MovedBy, changes: TransactionUpdate) {
  const rows = db
    .select()
    .from(transactions)
    .where(or(eq(transactions.id, row.id), eq(transactions.parentId, row.id)))
    .all();
  const linked = readTransfers(
    db,
    rows.map(({ id }) => id),
  );
  if (linked.size === 0) return;
  const isChanged = (key: keyof MovedBy) => changes[key] !== undefined && changes[key] !== row[key];
  const { parts } = changes;
  const isBroken = rows
    .filter(({ id }) => linked.has(id))
    .some(({ id, amount }) => {
      if (id === row.id) return isChanged('amount') || !!parts?.length;
      return parts && !parts.some((part) => part.id === id && part.amount === amount);
    });
  if (isBroken || isChanged('date') || isChanged('accountId')) {
    fail(422, 'The date, amount and account of a linked transfer belong to both of its sides', {
      code: 'linked_transfer',
    });
  }
}
type MovedBy = Pick<typeof transactions.$inferSelect, 'date' | 'amount' | 'accountId'>;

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
