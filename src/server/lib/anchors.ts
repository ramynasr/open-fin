import { and, eq, ne } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { accountBalanceAnchors as anchors } from '../../db/schema/index.ts';
import { addDays, formatDate } from '../../shared/dates.ts';
import { fail } from './errors.ts';

type Anchor = Pick<typeof anchors.$inferSelect, 'accountId' | 'date' | 'balance' | 'source'>;

/**
 * Records a known balance at the end of a day, replacing the one for that day. A balance from a
 * bank holds posted money only; `accountBalance` then adds what was still pending.
 */
export function saveAnchor(db: Db, anchor: Anchor) {
  const includesPending = anchor.source === 'opening' || anchor.source === 'manual';
  const { balance, source } = anchor;
  db.insert(anchors)
    .values({ ...anchor, includesPending })
    .onConflictDoUpdate({
      target: [anchors.accountId, anchors.date],
      set: { balance, source, includesPending },
    })
    .run();
}

/**
 * Sets what an account held when `date` began, replacing an earlier opening balance. The anchor is
 * stored for the day before, so that transactions on `date` itself still change the balance.
 * A balance from the bank or the owner that is already known for that day stays, unless `replace`.
 */
export function setOpeningBalance(
  db: Db,
  accountId: string,
  date: string,
  balance: number,
  { replace = false } = {},
) {
  const day = addDays(date, -1);
  db.transaction((tx) => {
    const isSameDay = and(eq(anchors.accountId, accountId), eq(anchors.date, day));
    const known = tx
      .select()
      .from(anchors)
      .where(and(isSameDay, ne(anchors.source, 'opening')))
      .get();
    if (known && !replace) {
      fail(422, `The balance at the end of ${formatDate(day)} is already known`, {
        code: 'balance_known',
      });
    }
    tx.delete(anchors)
      .where(and(eq(anchors.accountId, accountId), eq(anchors.source, 'opening')))
      .run();
    saveAnchor(tx, { accountId, date: day, balance, source: 'opening' });
  });
}
