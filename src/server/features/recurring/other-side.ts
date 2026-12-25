import { HTTPException } from 'hono/http-exception';
import type { Db } from '../../../db/client.ts';
import type { recurringSeries, transactions } from '../../../db/schema/index.ts';
import { addDays } from '../../../shared/dates.ts';
import type { PaymentUndo } from '../../../shared/recurring.ts';
import { suggestedWithin } from '../../../shared/transfers.ts';
import { isTransfer, readCategoryTree } from '../../lib/category-tree.ts';
import { createTransaction } from '../../lib/transactions.ts';
import { linkLines, readUndo } from '../transfers/link.ts';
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

  const there = findArrived(db, payment, toAccountId);
  if (there) {
    const linkedIds = link(db, [payment.id, there.id]);
    if (!linkedIds) return alone;
    const changedIds = linkedIds.filter((id) => id !== payment.id);
    return { ...alone, changedIds, undo: { addedIds: [], linked: there.undo } };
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
 * owner chose, and not one for transfers, is something else.
 */
function findArrived(db: Db, payment: typeof transactions.$inferSelect, toAccountId: string) {
  const { id, accountId, amount, date } = payment;
  const tree = readCategoryTree(db);
  const query = { accountId: toAccountId, ownAccountId: accountId, amount, date, lineId: id };
  for (const side of findCandidates(db, query)) {
    const isNear =
      side.date >= addDays(date, -suggestedWithin) && side.date <= addDays(date, suggestedWithin);
    if (!isNear || side.isRejected) continue;
    const undo = readUndo(db, [id, side.id]);
    const { chosenBy, categoryId } = undo.lines[1];
    if (chosenBy !== 'manual' || isTransfer(tree, categoryId)) return { id: side.id, undo };
  }
}

/** Null when the two cannot be linked. The payment counts all the same. */
function link(db: Db, lineIds: [string, string]): string[] | null {
  try {
    return linkLines(db, lineIds, 'rule');
  } catch (error) {
    if (error instanceof HTTPException && error.status === 422) return null;
    throw error;
  }
}
