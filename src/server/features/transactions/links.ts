import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { Db } from '../../../db/client.ts';
import { accounts, transactions, transfers } from '../../../db/schema/index.ts';
import type { Currency } from '../../../shared/money.ts';
import type { TransferLink } from '../../../shared/transactions.ts';
import { inIds } from '../../lib/in-ids.ts';

/*
 * The two sides of a transfer are transactions or parts of splits. Deleting one side leaves the row
 * in `transfers`, so that Undo can link them again, but until then the link does not count: the
 * other side is as free as any transaction. The row keeps the amounts and currencies there were,
 * because in two currencies they do not tell by themselves whether they still belong together.
 */

/** Each link of these transactions or parts, seen from them, with the worth it remembers. */
function linksOf(db: Db, ids: string[]) {
  const { id, outTransactionId, inTransactionId, outAmount, inAmount } = transfers;
  const { outCurrency, inCurrency } = transfers;
  const out = { sideId: outTransactionId, amount: outAmount, currency: outCurrency };
  const into = { sideId: inTransactionId, amount: inAmount, currency: inCurrency };
  const seenFrom = (own: typeof out | typeof into, other: typeof out | typeof into) =>
    db
      .select({
        id,
        ownId: own.sideId,
        ownWorth: { amount: own.amount, currency: own.currency },
        otherId: other.sideId,
        otherWorth: { amount: other.amount, currency: other.currency },
      })
      .from(transfers)
      .where(inIds(own.sideId, ids))
      .all();
  return [...seenFrom(out, into), ...seenFrom(into, out)];
}

/** Transactions or parts by their id. A part is deleted when its split is. */
export function readSides(db: Db, ids: string[]) {
  const splits = db
    .select({ id: transactions.parentId })
    .from(transactions)
    .where(and(inIds(transactions.parentId, ids), isNull(transactions.deletedAt)))
    .all();
  const splitIds = new Set(splits.map(({ id }) => id));
  const parent = alias(transactions, 'parent');
  const rows = db
    .select({ row: transactions, parent, currency: accounts.currency })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .leftJoin(parent, eq(parent.id, transactions.parentId))
    .where(inIds(transactions.id, ids))
    .all();
  return new Map(
    rows.map(({ row: { id, amount, accountId, deletedAt }, parent, currency }) => [
      id,
      {
        transactionId: parent?.id ?? id,
        partId: parent ? id : null,
        amount,
        currency,
        accountId,
        isSplit: splitIds.has(id),
        isDeleted: !!(deletedAt ?? parent?.deletedAt),
      },
    ]),
  );
}

/** These transactions and the parts of those that are split. */
export function withParts(db: Db, ids: string[]): string[] {
  const parts = db
    .select({ id: transactions.id })
    .from(transactions)
    .where(inIds(transactions.parentId, ids))
    .all();
  return [...ids, ...parts.map(({ id }) => id)];
}

/** By the id of one side, the other side, unless that is deleted and `withDeleted` is not set. */
export function readTransfers(
  db: Db,
  ids: string[],
  { withDeleted = false } = {},
): Map<string, TransferLink> {
  const links = linksOf(db, ids);
  const sides = readSides(
    db,
    links.flatMap(({ ownId, otherId }) => [ownId, otherId]),
  );
  return new Map(
    links.flatMap(({ id, ownId, otherId }) => {
      const [own, other] = [sides.get(ownId), sides.get(otherId)];
      if (!own || !other || (other.isDeleted && !withDeleted)) return [];
      const { transactionId, partId, accountId } = other;
      // An account can get another currency while its transactions are linked.
      const mirrorsAmount = own.currency === other.currency && own.amount === -other.amount;
      return [[ownId, { id, transactionId, partId, accountId, mirrorsAmount }]];
    }),
  );
}

/** Which of these transactions are linked, as a whole or by a part. See `readTransfers`. */
export function readLinked(db: Db, ids: string[], options?: { withDeleted: boolean }): Set<string> {
  const links = readTransfers(db, withParts(db, ids), options);
  const own = readSides(db, [...links.keys()]);
  return new Set([...own.values()].map(({ transactionId }) => transactionId));
}

/** Keeps what both sides are worth. Call it before these transactions are deleted. */
export function rememberLinks(db: Db, ids: string[]) {
  const all = withParts(db, ids);
  const { outTransactionId, inTransactionId, outAmount } = transfers;
  type SideId = typeof outTransactionId | typeof inTransactionId;
  const amountOf = (sideId: SideId) =>
    sql<number>`(select side.amount from ${transactions} as side where side.id = ${sideId})`;
  const currencyOf = (sideId: SideId) =>
    sql<Currency>`(select a.currency from ${transactions} as side join ${accounts} as a on a.id = side.account_id where side.id = ${sideId})`;
  db.update(transfers)
    .set({
      outAmount: amountOf(outTransactionId),
      inAmount: amountOf(inTransactionId),
      outCurrency: currencyOf(outTransactionId),
      inCurrency: currencyOf(inTransactionId),
    })
    .where(
      and(
        or(inIds(outTransactionId, all), inIds(inTransactionId, all)),
        // Those of when the first side was deleted stay: the second may have changed since.
        isNull(outAmount),
      ),
    )
    .run();
}

/** How many of these transactions are linked to one that is not among them. */
export function countLinkedElsewhere(db: Db, ids: string[]): number {
  const among = new Set(ids);
  const links = [...readTransfers(db, withParts(db, ids))];
  const own = readSides(
    db,
    links.map(([id]) => id),
  );
  const linked = links.filter(([, { transactionId }]) => !among.has(transactionId));
  return new Set(linked.map(([id]) => own.get(id)?.transactionId)).size;
}

interface Worth {
  amount: number;
  currency: Currency;
}
/** A link from before the amounts or the currencies were kept does not say what they were. */
const isWorth = (now: Worth, then: { [key in keyof Worth]: Worth[key] | null }) =>
  now.amount === (then.amount ?? now.amount) && now.currency === (then.currency ?? now.currency);

/**
 * Removes the links that no longer hold when these transactions come back, because the other side
 * has another amount or currency by now, is split or is in the same account. Call it before they are
 * restored. Gives the ids of those that lost one.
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
  for (const { id, ownId, ownWorth, otherId, otherWorth } of links) {
    const [own, other] = [sides.get(ownId), sides.get(otherId)];
    if (!own?.isDeleted || !other) continue;
    // While the other side stays deleted, the link is judged when that one comes back.
    if (other.isDeleted && !comingBack.has(other.transactionId)) continue;
    const isSame =
      own.accountId !== other.accountId &&
      !own.isSplit &&
      !other.isSplit &&
      isWorth(own, ownWorth) &&
      isWorth(other, otherWorth);
    if (isSame) kept.push(id);
    else stale.push({ id, transactionId: own.transactionId });
  }
  const staleIds = stale.map(({ id }) => id);
  db.delete(transfers).where(inIds(transfers.id, staleIds)).run();
  const forgotten = { outAmount: null, inAmount: null, outCurrency: null, inCurrency: null };
  db.update(transfers).set(forgotten).where(inIds(transfers.id, kept)).run();
  return new Set(stale.map(({ transactionId }) => transactionId));
}
