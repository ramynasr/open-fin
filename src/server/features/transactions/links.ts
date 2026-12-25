import { eq } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { Db } from '../../../db/client.ts';
import { accounts, transactions, transfers } from '../../../db/schema/index.ts';
import type { TransferLink } from '../../../shared/transactions.ts';
import { inIds } from '../../lib/in-ids.ts';

/*
 * The two sides of a transfer are transactions or parts of splits. Deleting one side leaves the row
 * in `transfers`, so that Undo can link them again, but until then the link does not count: the
 * other side is as free as any transaction.
 */

/** Each link of these transactions or parts, seen from them. */
function linksOf(db: Db, ids: string[]) {
  const { id, outTransactionId, inTransactionId } = transfers;
  return [
    ...db
      .select({ id, ownId: outTransactionId, otherId: inTransactionId })
      .from(transfers)
      .where(inIds(outTransactionId, ids))
      .all(),
    ...db
      .select({ id, ownId: inTransactionId, otherId: outTransactionId })
      .from(transfers)
      .where(inIds(inTransactionId, ids))
      .all(),
  ];
}

/** Transactions or parts by their id. A part is deleted when its split is. */
function readSides(db: Db, ids: string[]) {
  const parent = alias(transactions, 'parent');
  const rows = db
    .select({ row: transactions, parent, currency: accounts.currency })
    .from(transactions)
    .leftJoin(parent, eq(parent.id, transactions.parentId))
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(inIds(transactions.id, ids))
    .all();
  return new Map(
    rows.map(({ row, parent, currency }) => {
      const { id, amount, accountId } = row;
      const updatedAt = [row.updatedAt, parent?.updatedAt ?? ''].toSorted().at(-1) as string;
      return [
        id,
        {
          transactionId: parent?.id ?? id,
          partId: parent ? id : null,
          amount,
          accountId,
          currency,
          updatedAt,
          deletedAt: row.deletedAt ?? parent?.deletedAt ?? null,
        },
      ];
    }),
  );
}
type Side = NonNullable<ReturnType<ReturnType<typeof readSides>['get']>>;

/** By the id of one side, the other side, unless that is deleted. */
export function readTransfers(db: Db, ids: string[]): Map<string, TransferLink> {
  const links = linksOf(db, ids);
  const sides = readSides(
    db,
    links.map(({ otherId }) => otherId),
  );
  return new Map(
    links.flatMap(({ id, ownId, otherId }) => {
      const other = sides.get(otherId);
      if (!other || other.deletedAt) return [];
      const { transactionId, partId, accountId } = other;
      return [[ownId, { id, transactionId, partId, accountId }]];
    }),
  );
}

/**
 * Removes the links that no longer hold when these transactions come back, because the other side
 * was changed meanwhile. Call it before they are restored. Gives the ids of those that lost one.
 */
export function dropStaleLinks(db: Db, ids: string[]): Set<string> {
  const comingBack = new Set(ids);
  const parts = db
    .select({ id: transactions.id })
    .from(transactions)
    .where(inIds(transactions.parentId, ids))
    .all();
  const links = linksOf(db, [...ids, ...parts.map(({ id }) => id)]);
  const sides = readSides(
    db,
    links.flatMap(({ ownId, otherId }) => [ownId, otherId]),
  );

  const stale = links.flatMap(({ id, ownId, otherId }) => {
    const [own, other] = [sides.get(ownId), sides.get(otherId)];
    if (!own?.deletedAt || !other) return [];
    // While the other side stays deleted, it is judged when that one comes back.
    if (other.deletedAt && !comingBack.has(other.transactionId)) return [];
    return stillMatch(own, other) ? [] : [{ id, transactionId: own.transactionId }];
  });
  db.delete(transfers)
    .where(
      inIds(
        transfers.id,
        stale.map(({ id }) => id),
      ),
    )
    .run();
  return new Set(stale.map(({ transactionId }) => transactionId));
}

/**
 * Whether two sides still are one move of money. Amounts in two currencies cannot be compared, so
 * there it only counts whether the other side was changed since this one was deleted.
 */
function stillMatch(own: Side, other: Side): boolean {
  if (own.accountId === other.accountId) return false;
  if (own.currency === other.currency) return own.amount === -other.amount;
  return !!other.deletedAt || other.updatedAt <= (own.deletedAt ?? '');
}
