import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { Db } from '../../../db/client.ts';
import { transactions, transfers } from '../../../db/schema/index.ts';
import type { TransferLink } from '../../../shared/transactions.ts';
import { inIds } from '../../lib/in-ids.ts';

/*
 * The two sides of a transfer are transactions or parts of splits. Deleting one side leaves the row
 * in `transfers`, so that Undo can link them again, but until then the link does not count: the
 * other side is as free as any transaction. The row keeps the amounts there were, because in two
 * currencies they do not tell by themselves whether they still belong together.
 */

/** Each link of these transactions or parts, seen from them, with the amounts it remembers. */
function linksOf(db: Db, ids: string[]) {
  const { id, outTransactionId, inTransactionId, outAmount, inAmount } = transfers;
  const out = { sideId: outTransactionId, amount: outAmount };
  const into = { sideId: inTransactionId, amount: inAmount };
  const seenFrom = (own: typeof out | typeof into, other: typeof out | typeof into) =>
    db
      .select({
        id,
        ownId: own.sideId,
        ownAmount: own.amount,
        otherId: other.sideId,
        otherAmount: other.amount,
      })
      .from(transfers)
      .where(inIds(own.sideId, ids))
      .all();
  return [...seenFrom(out, into), ...seenFrom(into, out)];
}

/** Transactions or parts by their id. A part is deleted when its split is. */
function readSides(db: Db, ids: string[]) {
  const splits = db
    .select({ id: transactions.parentId })
    .from(transactions)
    .where(and(inIds(transactions.parentId, ids), isNull(transactions.deletedAt)))
    .all();
  const splitIds = new Set(splits.map(({ id }) => id));
  const parent = alias(transactions, 'parent');
  const rows = db
    .select({ row: transactions, parent })
    .from(transactions)
    .leftJoin(parent, eq(parent.id, transactions.parentId))
    .where(inIds(transactions.id, ids))
    .all();
  return new Map(
    rows.map(({ row: { id, amount, accountId, deletedAt }, parent }) => [
      id,
      {
        transactionId: parent?.id ?? id,
        partId: parent ? id : null,
        amount,
        accountId,
        isSplit: splitIds.has(id),
        isDeleted: !!(deletedAt ?? parent?.deletedAt),
      },
    ]),
  );
}

/** These transactions and the parts of those that are split. */
function withParts(db: Db, ids: string[]): string[] {
  const parts = db
    .select({ id: transactions.id })
    .from(transactions)
    .where(inIds(transactions.parentId, ids))
    .all();
  return [...ids, ...parts.map(({ id }) => id)];
}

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
      if (!other || other.isDeleted) return [];
      const { transactionId, partId, accountId } = other;
      return [[ownId, { id, transactionId, partId, accountId }]];
    }),
  );
}

/** Keeps the amounts of both sides. Call it before these transactions are deleted. */
export function rememberLinks(db: Db, ids: string[]) {
  const all = withParts(db, ids);
  const { outTransactionId, inTransactionId, outAmount } = transfers;
  const amountOf = (sideId: typeof outTransactionId | typeof inTransactionId) =>
    sql<number>`(select side.amount from ${transactions} as side where side.id = ${sideId})`;
  db.update(transfers)
    .set({ outAmount: amountOf(outTransactionId), inAmount: amountOf(inTransactionId) })
    .where(
      and(
        or(inIds(outTransactionId, all), inIds(inTransactionId, all)),
        // Those of when the first side was deleted stay: the second may have changed since.
        isNull(outAmount),
      ),
    )
    .run();
}

/**
 * Removes the links that no longer hold when these transactions come back, because the other side
 * has another amount by now, is split or is in the same account. Call it before they are restored.
 * Gives the ids of those that lost one.
 */
export function dropStaleLinks(db: Db, ids: string[]): Set<string> {
  const comingBack = new Set(ids);
  const links = linksOf(db, withParts(db, ids));
  const sides = readSides(
    db,
    links.flatMap(({ ownId, otherId }) => [ownId, otherId]),
  );

  const stale: { id: string; transactionId: string }[] = [];
  const kept: string[] = [];
  for (const { id, ownId, ownAmount, otherId, otherAmount } of links) {
    const [own, other] = [sides.get(ownId), sides.get(otherId)];
    if (!own?.isDeleted || !other) continue;
    // While the other side stays deleted, the link is judged when that one comes back.
    if (other.isDeleted && !comingBack.has(other.transactionId)) continue;
    const isSame =
      own.accountId !== other.accountId &&
      !own.isSplit &&
      !other.isSplit &&
      own.amount === (ownAmount ?? own.amount) &&
      other.amount === (otherAmount ?? other.amount);
    if (isSame) kept.push(id);
    else stale.push({ id, transactionId: own.transactionId });
  }
  const staleIds = stale.map(({ id }) => id);
  db.delete(transfers).where(inIds(transfers.id, staleIds)).run();
  const forgotten = { outAmount: null, inAmount: null };
  db.update(transfers).set(forgotten).where(inIds(transfers.id, kept)).run();
  return new Set(stale.map(({ transactionId }) => transactionId));
}
