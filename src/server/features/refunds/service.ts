import { and, eq, isNull, ne, or } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  categories,
  refundRejections,
  expectedRefunds as refunds,
  transactions,
  transfers,
} from '../../../db/schema/index.ts';
import type {
  Refund,
  RefundCreate,
  RefundLink,
  RefundUnlink,
  RefundUpdate,
} from '../../../shared/refunds.ts';
import { fail } from '../../lib/errors.ts';
import { inIds } from '../../lib/in-ids.ts';
import { markAsTold } from '../../lib/notices.ts';
import { payeeIdFor } from '../../lib/payees.ts';
import { updateTransactions } from '../../lib/transactions.ts';
import { withParts } from '../transactions/links.ts';
import { refundOverdue } from './notices.ts';
import { readRefund } from './read.ts';
import { transfersAmong } from './suggest.ts';

/** Refuses a change that was made to a refund as it is no longer, which would undo what came since. */
function findAsShown(db: Db, id: string, version: string, on: string): Refund {
  const refund = readRefund(db, id, on);
  if (refund.version !== version) {
    fail(409, 'This refund was changed somewhere else in the meantime', { code: 'refund_changed' });
  }
  return refund;
}

function findExpected(db: Db, id: string, version: string, on: string): Refund {
  const refund = findAsShown(db, id, version, on);
  if (refund.status === 'received') {
    fail(409, 'This refund has arrived. Unlink its transaction first.', { code: 'is_received' });
  }
  return refund;
}

const currencyOf = (db: Db, accountId: string) =>
  (
    db.select().from(accounts).where(eq(accounts.id, accountId)).get() ??
    fail(422, 'That account no longer exists')
  ).currency;

function checkCategory(db: Db, categoryId: string | null | undefined) {
  if (!categoryId) return;
  const category = db.select().from(categories).where(eq(categories.id, categoryId)).get();
  if (!category) fail(422, 'That category no longer exists');
  if (category.kind === 'transfer') {
    fail(422, 'A refund cannot have a category for transfers', { code: 'wrong_category' });
  }
}

/** Returns its id. */
export function createRefund(db: Db, { payeeName, ...values }: RefundCreate): string {
  return db.transaction((tx) => {
    currencyOf(tx, values.accountId);
    checkCategory(tx, values.categoryId);
    const payeeId = payeeIdFor(tx, payeeName);
    return tx
      .insert(refunds)
      .values({ ...values, payeeId })
      .returning()
      .get().id;
  });
}

export function updateRefund(
  db: Db,
  id: string,
  { version, payeeName, ...changes }: RefundUpdate,
  on: string,
) {
  db.transaction((tx) => {
    const refund = findExpected(tx, id, version, on);
    const { accountId, amount, categoryId, expectedDate } = changes;
    const currency = accountId ? currencyOf(tx, accountId) : refund.currency;
    // The amount was entered in the currency of the account, and says nothing in another one.
    if (amount === undefined && currency !== refund.currency) {
      fail(422, 'That account has another currency, so enter the amount in it', {
        code: 'other_currency',
      });
    }
    checkCategory(tx, categoryId);
    const payeeId = payeeName === undefined ? undefined : payeeIdFor(tx, payeeName);
    const updatedAt = new Date().toISOString();
    tx.update(refunds)
      .set({ ...changes, payeeId, updatedAt })
      .where(eq(refunds.id, id))
      .run();
    // Like entering one: whoever moves it to a day that is over knows that it is.
    if (expectedDate && expectedDate !== refund.expectedDate && expectedDate < on) {
      markAsTold(tx, refundOverdue, { subject: id, period: expectedDate });
    }
  });
}

/** The transaction stays as it is. */
export function deleteRefund(db: Db, id: string, version: string, on: string) {
  db.transaction((tx) => {
    findAsShown(tx, id, version, on);
    tx.delete(refunds).where(eq(refunds.id, id)).run();
  });
}

/** A transaction that can be the refund: a whole one with money in, that is nothing else yet. */
function findCredit(db: Db, id: string) {
  const row =
    db
      .select()
      .from(transactions)
      .where(and(eq(transactions.id, id), isNull(transactions.deletedAt)))
      .get() ?? fail(422, 'That transaction no longer exists');
  if (row.parentId) fail(422, 'Link the whole transaction instead of one part of it');
  if (row.amount <= 0) fail(422, 'A refund is money in', { code: 'wrong_direction' });
  if (row.recurringOccurrenceId) {
    fail(409, 'That transaction already pays something that repeats', { code: 'already_linked' });
  }
  if (transfersAmong(db, [row]).size > 0) {
    fail(422, 'That is a transfer between your accounts, not a refund', { code: 'is_transfer' });
  }
  return row;
}

/**
 * Links a credit by hand, whatever its payee, date, amount and account. Nothing in it changes, but
 * for a category where it has none and the owner asked for that. Returns the ids for
 * `emit('transactions.changed')`.
 */
export function linkCredit(
  db: Db,
  id: string,
  { transactionId, version, fileCredit }: RefundLink,
  on: string,
): string[] {
  return db.transaction((tx) => {
    const refund = findExpected(tx, id, version, on);
    const row = findCredit(tx, transactionId);
    if (currencyOf(tx, row.accountId) !== refund.currency) {
      fail(422, 'That transaction is in another currency', { code: 'wrong_currency' });
    }
    const isOfAnother = and(eq(refunds.transactionId, transactionId), ne(refunds.id, id));
    for (const other of tx.select().from(refunds).where(isOfAnother).all()) {
      if (readRefund(tx, other.id, on).status === 'received') {
        fail(409, 'That transaction is another refund already', { code: 'already_linked' });
      }
    }
    // One that only remembers it, from when it was in another currency, must not claim it back later.
    tx.update(refunds).set({ transactionId: null }).where(isOfAnother).run();
    // The same goes for a transfer whose other side is deleted, and could come back.
    const lineIds = withParts(tx, [transactionId]);
    const { outTransactionId, inTransactionId } = transfers;
    tx.delete(transfers)
      .where(or(inIds(outTransactionId, lineIds), inIds(inTransactionId, lineIds)))
      .run();

    const updatedAt = new Date().toISOString();
    tx.update(refunds).set({ transactionId, updatedAt }).where(eq(refunds.id, id)).run();
    const { categoryId } = refund;
    if (!fileCredit || !categoryId || row.categoryId || isSplit(tx, transactionId)) return [];
    return updateTransactions(tx, [transactionId], { categoryId }, 'manual');
  });
}

/** A split has no category of its own: its parts do. */
const isSplit = (db: Db, id: string) =>
  db
    .select()
    .from(transactions)
    .where(and(eq(transactions.parentId, id), isNull(transactions.deletedAt)))
    .get() !== undefined;

/**
 * For what makes these transactions something else. A refund that only remembers one of them, from when
 * its amount or a currency was another, must not claim it back later.
 */
export function forgetCredits(db: Db, transactionIds: string[]) {
  const isTheirs = inIds(refunds.transactionId, transactionIds);
  db.update(refunds).set({ transactionId: null }).where(isTheirs).run();
}

/**
 * The refund is expected again, and the credit is not suggested for it any more, unless this only
 * undoes the link. The credit keeps everything, also a category it got with the link.
 */
export function unlinkCredit(db: Db, id: string, { version, isUndo }: RefundUnlink, on: string) {
  db.transaction((tx) => {
    const { credit } = findAsShown(tx, id, version, on);
    if (!credit) fail(409, 'This refund has not arrived yet', { code: 'is_expected' });
    const updatedAt = new Date().toISOString();
    tx.update(refunds).set({ transactionId: null, updatedAt }).where(eq(refunds.id, id)).run();
    if (isUndo) return;
    const refused = { refundId: id, transactionId: credit.id };
    tx.insert(refundRejections).values(refused).onConflictDoNothing().run();
  });
}
