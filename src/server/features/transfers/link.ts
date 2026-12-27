import { and, eq, isNull, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  categories,
  transactions,
  transferRejections,
  transfers,
} from '../../../db/schema/index.ts';
import type { TransferInput, TransferRejection, TransferUndo } from '../../../shared/transfers.ts';
import { isTransfer, readCategoryTree } from '../../lib/category-tree.ts';
import { fail } from '../../lib/errors.ts';
import { type ChangedBy, createTransaction, updateTransactions } from '../../lib/transactions.ts';
import { isRefundCredit } from '../refunds/read.ts';
import { forgetCredits } from '../refunds/service.ts';
import { readTransfers } from '../transactions/links.ts';

/*
 * A transfer links two lines on two accounts, one with money out and one with money in. In one
 * currency the amounts are each other's opposite. In two they are what each bank says, and nothing
 * ties one to the other.
 */

type Pair = [string, string];

/** Links what the owner chose for this line. Returns the transactions that changed. */
export const transferLine = (db: Db, lineId: string, input: TransferInput): string[] =>
  'lineId' in input
    ? linkLines(db, [lineId, input.lineId], 'manual')
    : addOtherSide(db, lineId, input.accountId, input.amount);

/**
 * Links two lines, in any order. One without a category for transfers gets the one that fits. Returns
 * the transactions to announce as changed.
 *
 * A rule or an import leaves alone what the owner decided: a category set by hand stays, also when it
 * is not one for transfers, and a pair that was turned down or unlinked is refused (`rejected_pair`).
 * For them, two lines that are linked to each other already are done, and nothing changes.
 */
export function linkLines(db: Db, lineIds: Pair, by: ChangedBy): string[] {
  return db.transaction((tx) => {
    if (by !== 'manual') {
      if (isLinked(tx, lineIds)) return [];
      if (isRejected(tx, lineIds)) refuse('rejected_pair', 'The owner said these are no transfer');
    }
    const [a, b] = [readLine(tx, lineIds[0]), readLine(tx, lineIds[1])];
    if (a.accountId === b.accountId) {
      refuse('same_account', 'The two sides of a transfer are in different accounts');
    }
    if (a.amount === 0 || b.amount === 0 || a.amount < 0 === b.amount < 0) {
      refuse('same_direction', 'One side of a transfer is money out and the other money in');
    }
    if (a.currency === b.currency && a.amount !== -b.amount) {
      refuse(
        'other_amount',
        'The two amounts differ. In one currency, the two sides of a transfer must match. Correct one of the amounts first.',
      );
    }

    const [out, into] = a.amount < 0 ? [a, b] : [b, a];
    // What is left of links with a side that is deleted, which would no longer come back.
    for (const { id } of [a, b]) tx.delete(transfers).where(isSide(id)).run();
    forgetCredits(tx, [out.transactionId, into.transactionId]);
    allowPair(tx, { outLineId: out.id, inLineId: into.id });
    tx.insert(transfers).values({ outTransactionId: out.id, inTransactionId: into.id }).run();

    const tree = readCategoryTree(tx);
    const categoryId = categoryFor(tx, into.accountKind);
    for (const side of [out, into]) {
      if (isTransfer(tree, side.categoryId)) continue;
      updateTransactions(tx, [side.id], { categoryId }, by);
    }
    return [out.transactionId, into.transactionId];
  });
}

/** So many rows go into one statement. */
const groupSize = 500;

/**
 * Links lines that were only just added, in the same database transaction, and that the caller knows to
 * be two sides as `linkLines` asks for. Nothing can know such a line yet: no other link, no refund and
 * no pair that was turned down. Their categories stay as they are.
 */
export function linkAdded(db: Db, pairs: TransferRejection[]) {
  const rows = pairs.map(({ outLineId, inLineId }) => ({
    ...{ outTransactionId: outLineId, inTransactionId: inLineId },
  }));
  for (let start = 0; start < rows.length; start += groupSize) {
    db.insert(transfers)
      .values(rows.slice(start, start + groupSize))
      .run();
  }
}

/** Adds the other side of a line to an account, on the same day, and links the two. */
function addOtherSide(db: Db, lineId: string, accountId: string, amount?: number): string[] {
  const line = readLine(db, lineId);
  const account = db.select().from(accounts).where(eq(accounts.id, accountId)).get();
  if (!account) fail(422, 'That account no longer exists');
  if (amount === undefined && account.currency !== line.currency) {
    refuse('needs_amount', `Enter the amount in ${account.currency}`);
  }
  const { date, status, payeeId } = line;
  const other = createTransaction(
    db,
    { accountId, date, status, payeeId, amount: amount ?? -line.amount, reviewed: true },
    'manual',
  );
  return linkLines(db, [lineId, other.id], 'manual');
}

/**
 * Links two lines, for the owner unless `by` says otherwise. `undo` is what `undoLink` takes to make it
 * as if that never happened.
 */
export function linkWithUndo(
  db: Db,
  lineIds: Pair,
  by: ChangedBy = 'manual',
): { changedIds: string[]; undo: TransferUndo } {
  return db.transaction((tx) => {
    const read = (id: string) => {
      const row = tx.select().from(transactions).where(eq(transactions.id, id)).get();
      return row ?? refuseMissing();
    };
    const before = [read(lineIds[0]), read(lineIds[1])] as const;
    const wasRejected = isRejected(tx, lineIds);
    const changedIds = linkLines(tx, lineIds, by);
    const lineOf = ({ id, categoryId, categorySource, manualFields }: (typeof before)[0]) => ({
      id,
      categoryId,
      chosenBy: manualFields.includes('category') ? ('manual' as const) : categorySource,
      givenId: read(id).categoryId,
    });
    const made = tx.select().from(transfers).where(isPair(transfers, lineIds)).get();
    const undo: TransferUndo = {
      transferId: made?.id ?? refuseMissing(),
      lines: [lineOf(before[0]), lineOf(before[1])],
      isRejected: wasRejected,
    };
    return { changedIds, undo };
  });
}

/**
 * Makes it as if two lines had not been linked, so they can be suggested again. A category that was
 * changed since stays: only the one that linking gave is replaced. Refuses when that link is gone, also
 * when the two have been linked again since.
 */
export function undoLink(db: Db, { transferId, lines, isRejected }: TransferUndo): string[] {
  return db.transaction((tx) => {
    const [a, b] = lines;
    const gone = tx
      .delete(transfers)
      .where(and(eq(transfers.id, transferId), isPair(transfers, [a.id, b.id])))
      .returning()
      .get();
    if (!gone) {
      fail(409, 'That link is no longer there, so there is nothing to undo', { code: 'link_gone' });
    }
    if (isRejected)
      rejectPair(tx, { outLineId: gone.outTransactionId, inLineId: gone.inTransactionId });
    const tree = readCategoryTree(tx);
    return lines.flatMap(({ id, categoryId, chosenBy, givenId }) => {
      const row = tx.select().from(transactions).where(eq(transactions.id, id)).get();
      if (!row) return [];
      const isStillThere = categoryId === null || tree.has(categoryId);
      if (isStillThere && givenId !== categoryId && row.categoryId === givenId) {
        const by = chosenBy ?? 'rule';
        updateTransactions(tx, [id], { categoryId }, by, { overwriteManual: true });
      }
      return row.parentId ?? id;
    });
  });
}

/** Makes the sides independent. They stay transfers, and are not suggested as a pair again. */
export function unlinkTransfer(db: Db, id: string): string[] {
  return db.transaction((tx) => {
    const row = tx.select().from(transfers).where(eq(transfers.id, id)).get();
    if (!row) fail(404, 'These transactions are no longer linked');
    tx.delete(transfers).where(eq(transfers.id, id)).run();
    const { outTransactionId, inTransactionId } = row;
    rejectPair(tx, { outLineId: outTransactionId, inLineId: inTransactionId });
    return tx
      .select()
      .from(transactions)
      .where(or(eq(transactions.id, outTransactionId), eq(transactions.id, inTransactionId)))
      .all()
      .map((side) => side.parentId ?? side.id);
  });
}

/** Remembers that these two do not belong together. */
export function rejectPair(db: Db, { outLineId, inLineId }: TransferRejection) {
  for (const id of [outLineId, inLineId]) {
    if (!db.select().from(transactions).where(eq(transactions.id, id)).get()) {
      fail(404, 'One of the transactions no longer exists');
    }
  }
  db.insert(transferRejections)
    .values({ outTransactionId: outLineId, inTransactionId: inLineId })
    .onConflictDoNothing()
    .run();
}

export function allowPair(db: Db, { outLineId, inLineId }: TransferRejection) {
  db.delete(transferRejections)
    .where(isPair(transferRejections, [outLineId, inLineId]))
    .run();
}

/** In either order, because the amounts of two lines may have changed sign since. */
const isPair = (
  { outTransactionId, inTransactionId }: typeof transfers | typeof transferRejections,
  [a, b]: Pair,
) =>
  or(
    and(eq(outTransactionId, a), eq(inTransactionId, b)),
    and(eq(outTransactionId, b), eq(inTransactionId, a)),
  );

const isRejected = (db: Db, pair: Pair) =>
  !!db.select().from(transferRejections).where(isPair(transferRejections, pair)).get();

/** To each other, and neither of them is deleted. */
const isLinked = (db: Db, pair: Pair) =>
  !!db.select().from(transfers).where(isPair(transfers, pair)).get() &&
  readTransfers(db, pair).size === 2;

/**
 * Puts the outgoing side first again after both amounts changed sign. The columns are unique, so the
 * row is written anew under its own id.
 */
export function turnTransfer(db: Db, id: string) {
  const row = db.delete(transfers).where(eq(transfers.id, id)).returning().get();
  if (!row) return;
  const { outTransactionId, inTransactionId } = row;
  db.insert(transfers)
    .values({ ...row, outTransactionId: inTransactionId, inTransactionId: outTransactionId })
    .run();
}

const isSide = (id: string) =>
  or(eq(transfers.outTransactionId, id), eq(transfers.inTransactionId, id));

/** The codes are in "Linking from an import" in `docs/ARCHITECTURE.md`. */
function refuse(code: string, message: string): never {
  return fail(422, message, { code });
}

function refuseMissing(): never {
  return refuse('missing_side', 'One of the transactions no longer exists');
}

/** A line that can become a side: it is there, is not split, is not linked and is no refund. */
function readLine(db: Db, id: string) {
  const parent = alias(transactions, 'parent');
  const found = db
    .select({
      ...{ row: transactions, parent, account: accounts },
      isRefund: isRefundCredit.mapWith(Boolean),
    })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .leftJoin(parent, eq(parent.id, transactions.parentId))
    .where(and(eq(transactions.id, id), isNull(transactions.deletedAt), isNull(parent.deletedAt)))
    .get();
  if (!found) refuseMissing();
  const { row, parent: whole, account } = found;
  if (db.select().from(transactions).where(eq(transactions.parentId, id)).get()) {
    refuse('split_side', 'Link one part of a split, not the whole');
  }
  if (readTransfers(db, [id]).size > 0) {
    refuse('already_linked', 'It is linked to a transfer already. Unlink that one first.');
  }
  if (found.isRefund) {
    refuse('is_refund', 'It is a refund you waited for. Unlink it from that first.');
  }
  const { accountId, amount, date, categoryId } = row;
  // A part has neither of its own.
  const { status, payeeId } = whole ?? row;
  return {
    ...{ id, accountId, amount, date, status, payeeId, categoryId },
    transactionId: row.parentId ?? id,
    currency: account.currency,
    accountKind: account.kind,
  };
}

/** Money into a card or a credit line pays it off. */
function categoryFor(db: Db, intoKind: string | null): string {
  const keyed = (key: 'card_payment' | 'transfer') =>
    db.select().from(categories).where(eq(categories.systemKey, key)).get();
  const found = (intoKind === 'credit' && keyed('card_payment')) || keyed('transfer');
  // It cannot be deleted, and every database starts with it.
  if (!found) throw new Error('The category for transfers is missing');
  return found.id;
}
