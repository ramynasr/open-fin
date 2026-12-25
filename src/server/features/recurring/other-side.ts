import { and, eq, not } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import type { Db } from '../../../db/client.ts';
import { type recurringSeries, transactions } from '../../../db/schema/index.ts';
import { addDays } from '../../../shared/dates.ts';
import type { PaymentUndo } from '../../../shared/recurring.ts';
import { suggestedWithin } from '../../../shared/transfers.ts';
import { isTransfer, readCategoryTree } from '../../lib/category-tree.ts';
import { createTransaction } from '../../lib/transactions.ts';
import { isRefundCredit } from '../refunds/read.ts';
import { linkWithUndo } from '../transfers/link.ts';
import { findCandidates } from '../transfers/suggest.ts';
import { findAccount } from './series.ts';

export interface Paid {
  /** What was entered, the payment first. Rules for entries by hand are for these. */
  newIds: string[];
  /** What was there already and is linked now. */
  changedIds: string[];
  undo: PaymentUndo;
}

/**
 * Links the payment of a transfer to the side that arrives, and adds that side unless it is there
 * already. Does nothing when the money cannot arrive as it left: the account is closed, or is in
 * another currency by now. The owner did not choose the pair, so it is linked with `rule`: nothing
 * reads that as one of the rules of the owner, and what they decided about a line stays.
 */
export function payOtherSide(
  db: Db,
  payment: typeof transactions.$inferSelect,
  { toAccountId }: typeof recurringSeries.$inferSelect,
): Paid {
  const alone = { newIds: [payment.id], changedIds: [], undo: { addedIds: [], linked: null } };
  if (!toAccountId) return alone;
  const to = findAccount(db, toAccountId);
  if (to.closedAt || to.currency !== findAccount(db, payment.accountId).currency) return alone;

  const thereId = findArrived(db, payment, toAccountId);
  if (thereId) {
    const linked = link(db, [payment.id, thereId]);
    if (!linked) return alone;
    const changedIds = linked.changedIds.filter((id) => id !== payment.id);
    return { ...alone, changedIds, undo: { addedIds: [], linked: linked.undo } };
  }
  const { date, status, payeeId, categoryId } = payment;
  const added = createTransaction(
    db,
    {
      ...{ accountId: toAccountId, amount: -payment.amount },
      ...{ date, status, payeeId, categoryId, reviewed: true },
    },
    'manual',
  );
  link(db, [payment.id, added.id]);
  return { ...alone, newIds: [payment.id, added.id], undo: { addedIds: [added.id], linked: null } };
}

/**
 * A transaction in that account that a suggestion would pair with the payment. One whose category the
 * owner chose, and not one for transfers, is something else, and so is a refund they waited for.
 */
function findArrived(db: Db, payment: typeof transactions.$inferSelect, toAccountId: string) {
  const { id, accountId, amount, date } = payment;
  const tree = readCategoryTree(db);
  const query = { accountId: toAccountId, ownAccountId: accountId, amount, date, lineId: id };
  for (const side of findCandidates(db, query)) {
    const isNear =
      side.date >= addDays(date, -suggestedWithin) && side.date <= addDays(date, suggestedWithin);
    if (!isNear || side.isRejected) continue;
    const isFree = and(eq(transactions.id, side.id), not(isRefundCredit));
    const row = db.select().from(transactions).where(isFree).get();
    const isChosen = row?.categorySource === 'manual' || row?.manualFields.includes('category');
    if (row && (!isChosen || isTransfer(tree, row.categoryId))) return row.id;
  }
}

/** Null when the two cannot be linked. The payment counts all the same. */
function link(db: Db, lineIds: [string, string]) {
  try {
    return linkWithUndo(db, lineIds, 'rule');
  } catch (error) {
    if (error instanceof HTTPException && error.status === 422) return null;
    throw error;
  }
}
