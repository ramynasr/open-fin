import { and, eq } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { accountBalanceAnchors as anchors } from '../../db/schema/index.ts';
import { addDays } from '../../shared/dates.ts';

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
 */
export function setOpeningBalance(db: Db, accountId: string, date: string, balance: number) {
  db.transaction((tx) => {
    tx.delete(anchors)
      .where(and(eq(anchors.accountId, accountId), eq(anchors.source, 'opening')))
      .run();
    saveAnchor(tx, { accountId, date: addDays(date, -1), balance, source: 'opening' });
  });
}
