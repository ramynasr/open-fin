import { and, eq, exists, inArray, isNotNull, isNull, notExists, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  recurringOccurrences as occurrences,
  recurringMatchRejections as rejections,
  recurringSeries as series,
  transactions,
} from '../../../db/schema/index.ts';
import { inIds } from '../../lib/in-ids.ts';
import { linkOccurrences } from '../../lib/transactions.ts';
import { type Match, matchPayments, type OpenOccurrence, type Payment } from './matching.ts';

const isLive = and(isNull(transactions.deletedAt), isNull(transactions.parentId));
const pays = eq(transactions.recurringOccurrenceId, occurrences.id);
const payment = {
  id: transactions.id,
  accountId: transactions.accountId,
  payeeId: transactions.payeeId,
  date: transactions.date,
  amount: transactions.amount,
};

/** The amount an occurrence is expected to have. */
export const expectedAmount = sql<number>`coalesce(${occurrences.amount}, ${series.amount})`;

/** Links payments to what they pay. A deleted transaction that still remembered one lets go of it. */
export function payOccurrences(db: Db, matches: Match[]) {
  if (matches.length === 0) return;
  const ids = matches.map((match) => match.occurrenceId);
  forgetPayments(db, ids);
  linkOccurrences(db, matches);
  db.update(occurrences).set({ status: 'paid' }).where(inIds(occurrences.id, ids)).run();
}

/** Takes every transaction, also deleted ones, away from these occurrences. Returns the live ones. */
export function forgetPayments(db: Db, occurrenceIds: string[]): string[] {
  const rows = db
    .select({ id: transactions.id, deletedAt: transactions.deletedAt })
    .from(transactions)
    .where(inIds(transactions.recurringOccurrenceId, occurrenceIds))
    .all();
  linkOccurrences(
    db,
    rows.map(({ id }) => ({ transactionId: id, occurrenceId: null })),
  );
  return rows.filter(({ deletedAt }) => deletedAt === null).map(({ id }) => id);
}

/**
 * Brings the occurrences in step with the transactions there are now, and links those that match.
 * It looks at everything and not only at what changed, so it can run at any time and as often as
 * needed; without anything to do it takes a few milliseconds.
 *
 * It never takes a link away while the transaction exists, whoever made it: an amount corrected by a
 * dollar must not make a paid bill overdue again. Only the owner unlinks, and deleting does.
 *
 * Returns the ids of the transactions that it linked.
 */
export function settle(db: Db): string[] {
  return db.transaction((tx) => {
    reopenUnpaid(tx);
    // A transaction that was linked by hand, deleted and now restored.
    const isBack = exists(tx.select().from(transactions).where(and(pays, isLive)));
    tx.update(occurrences)
      .set({ status: 'paid' })
      .where(and(eq(occurrences.status, 'open'), isBack))
      .run();

    const refused = readRefusals(tx);
    const matches = matchPayments(readPayments(tx), readOpen(tx), refused);
    payOccurrences(tx, matches);
    return matches.map((match) => match.transactionId);
  });
}

/**
 * Opens what was paid by a transaction that is gone. A deleted transaction goes on remembering what it
 * paid only when matching would not find that again by itself, so that undoing the deletion brings a
 * link made by hand back, and any other one only if it still matches.
 */
function reopenUnpaid(db: Db) {
  const paidBy = db.select().from(transactions).where(and(pays, isLive));
  const reopened = db
    .update(occurrences)
    .set({ status: 'open' })
    .where(and(eq(occurrences.status, 'paid'), notExists(paidBy)))
    .returning({ id: occurrences.id })
    .all()
    .map(({ id }) => id);
  if (reopened.length === 0) return;

  const deleted = db
    .select({ ...payment, occurrenceId: transactions.recurringOccurrenceId })
    .from(transactions)
    .where(inIds(transactions.recurringOccurrenceId, reopened))
    .all();
  const found = new Map(
    matchPayments(deleted, readOpen(db), readRefusals(db)).map((match) => [
      match.transactionId,
      match.occurrenceId,
    ]),
  );
  const foundAgain = deleted.filter(({ id, occurrenceId }) => found.get(id) === occurrenceId);
  linkOccurrences(
    db,
    foundAgain.map(({ id }) => ({ transactionId: id, occurrenceId: null })),
  );
}

const readOpen = (db: Db): OpenOccurrence[] =>
  db
    .select({
      id: occurrences.id,
      seriesId: series.id,
      accountId: series.accountId,
      payeeId: series.payeeId,
      dueDate: occurrences.dueDate,
      expected: expectedAmount,
      matchMode: series.matchMode,
      reach: series.matchWindowDays,
    })
    .from(occurrences)
    .innerJoin(series, eq(series.id, occurrences.seriesId))
    .where(and(eq(occurrences.status, 'open'), isNotNull(series.payeeId)))
    .all();

/**
 * The transactions near an open occurrence of their payee that pay nothing yet. Each occurrence looks
 * its few days up in the index on payee and date. The `+` keeps SQLite from the one on account and
 * date, which would give it every row of the account in those days.
 */
function readPayments(db: Db): Payment[] {
  const days = (sign: '-' | '+') =>
    sql`date(${occurrences.dueDate}, ${sign} || ${series.matchWindowDays} || ' days')`;
  return db
    .selectDistinct(payment)
    .from(occurrences)
    .innerJoin(series, eq(series.id, occurrences.seriesId))
    .innerJoin(
      transactions,
      and(
        eq(transactions.payeeId, series.payeeId),
        sql`${transactions.date} between ${days('-')} and ${days('+')}`,
        sql`+${transactions.accountId} = ${series.accountId}`,
        isNull(transactions.recurringOccurrenceId),
        isLive,
      ),
    )
    .where(eq(occurrences.status, 'open'))
    .all();
}

/** Taking a payment away from an occurrence says that it is not one of that series at all. */
function readRefusals(db: Db) {
  const refused = new Set(
    db
      .select({ transactionId: rejections.transactionId, seriesId: occurrences.seriesId })
      .from(rejections)
      .innerJoin(occurrences, eq(occurrences.id, rejections.occurrenceId))
      .all()
      .map(({ transactionId, seriesId }) => `${transactionId} ${seriesId}`),
  );
  return (transactionId: string, seriesId: string) => refused.has(`${transactionId} ${seriesId}`);
}

/** Remembers that a transaction does not belong to the series of an occurrence. */
export const refuse = (db: Db, transactionId: string, occurrenceId: string) =>
  db.insert(rejections).values({ transactionId, occurrenceId }).onConflictDoNothing().run();

/** Forgets that, because the owner linked the two after all. */
export function unrefuse(db: Db, transactionId: string, seriesId: string) {
  const ofSeries = db
    .select({ id: occurrences.id })
    .from(occurrences)
    .where(eq(occurrences.seriesId, seriesId));
  db.delete(rejections)
    .where(
      and(eq(rejections.transactionId, transactionId), inArray(rejections.occurrenceId, ofSeries)),
    )
    .run();
}
