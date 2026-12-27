import {
  and,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  not,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  recurringOccurrences as occurrences,
  recurringMatchRejections as rejections,
  recurringSeries as series,
  transactions,
} from '../../../db/schema/index.ts';
import type { Currency } from '../../../shared/money.ts';
import { inIds } from '../../lib/in-ids.ts';
import { linkOccurrences } from '../../lib/transactions.ts';
import { isRefundCredit } from '../refunds/read.ts';
import { forgetCredits } from '../refunds/service.ts';
import { readClosings } from './closed-accounts.ts';
import type { SeriesRow } from './generate.ts';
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
  forgetCredits(
    db,
    matches.map(({ transactionId }) => transactionId),
  );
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
 * It takes no link away while the transaction exists, whoever made it: an amount corrected by a dollar
 * must not make a paid bill overdue again. Only the owner unlinks, and deleting does. The exception is
 * a transaction that is in another currency by now, because its amount says nothing about the bill.
 *
 * Returns the ids of the transactions that it linked or let go of.
 */
export function settle(db: Db): string[] {
  return db.transaction((tx) => {
    const released = releaseOtherCurrencies(tx);
    reopenUnpaid(tx);
    // A transaction that was linked by hand, deleted and now restored. What was due after the end of
    // its series is dismissed meanwhile, and nothing else that is dismissed still has one.
    const isBack = exists(tx.select().from(transactions).where(and(pays, isLive)));
    tx.update(occurrences)
      .set({ status: 'paid' })
      .where(and(ne(occurrences.status, 'paid'), isBack))
      .run();

    const matches = matchOpen(tx, readPayments(tx));
    payOccurrences(tx, matches);
    return [...new Set([...released, ...matches.map((match) => match.transactionId)])];
  });
}

/**
 * Payments on an account in another currency than that of the series, whatever is stored about what they
 * paid: one that was restored has its link before that counts as paid again. With `next`, those to or from
 * that account once it has its new currency.
 */
function paidInOtherCurrency(db: Db, next?: Pick<typeof accounts.$inferSelect, 'id' | 'currency'>) {
  const stored = next
    ? sql`iif(${accounts.id} = ${next.id}, ${next.currency}, ${accounts.currency})`
    : accounts.currency;
  const currencyOf = (accountId: typeof series.accountId | typeof transactions.accountId) =>
    sql`(select ${stored} from ${accounts} where ${accounts.id} = ${accountId})`;
  return db
    .select({ id: transactions.id, dueDate: occurrences.dueDate, endDate: series.endDate })
    .from(occurrences)
    .innerJoin(series, eq(series.id, occurrences.seriesId))
    .innerJoin(transactions, and(pays, isLive))
    .where(
      and(
        ne(transactions.accountId, series.accountId),
        next && or(eq(transactions.accountId, next.id), eq(series.accountId, next.id)),
        sql`${currencyOf(transactions.accountId)} <> ${currencyOf(series.accountId)}`,
      ),
    )
    .all();
}

/** How many payments let go of their occurrence, which is open again, once an account has another currency. */
export const countReopened = (db: Db, accountId: string, currency: Currency): number =>
  paidInOtherCurrency(db, { id: accountId, currency }).filter(
    ({ dueDate, endDate }) => endDate === null || dueDate <= endDate,
  ).length;

/** Lets go of payments that are in another currency than their series by now. */
function releaseOtherCurrencies(db: Db): string[] {
  const released = paidInOtherCurrency(db).map(({ id }) => id);
  linkOccurrences(
    db,
    released.map((transactionId) => ({ transactionId, occurrenceId: null })),
  );
  return released;
}

/**
 * Opens what was paid by a transaction that is gone, or dismisses it after the end of its series,
 * when nothing is due any more. A deleted transaction goes on remembering what it
 * paid only when matching would not find that again by itself, so that undoing the deletion brings a
 * link made by hand back, and any other one only if it still matches.
 */
function reopenUnpaid(db: Db) {
  const paidBy = db.select().from(transactions).where(and(pays, isLive));
  const isOver = and(eq(series.id, occurrences.seriesId), lt(series.endDate, occurrences.dueDate));
  const ended = db.select().from(series).where(isOver);
  const reopened = db
    .update(occurrences)
    .set({ status: sql`case when ${exists(ended)} then 'dismissed' else 'open' end` })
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
    matchOpen(db, deleted).map((match) => [match.transactionId, match.occurrenceId]),
  );
  const foundAgain = deleted.filter(({ id, occurrenceId }) => found.get(id) === occurrenceId);
  linkOccurrences(
    db,
    foundAgain.map(({ id }) => ({ transactionId: id, occurrenceId: null })),
  );
}

/**
 * What each of these transactions pays, where matching would not find that by itself if the payment
 * came again. Such a link is gone for good with its transaction. Those that were deleted count too.
 */
export function linksToLose(db: Db, transactionIds: Iterable<string>): Map<string, string> {
  const paid = db
    .select({ ...payment, occurrenceId: sql<string>`${transactions.recurringOccurrenceId}` })
    .from(transactions)
    .where(
      and(inIds(transactions.id, transactionIds), isNotNull(transactions.recurringOccurrenceId)),
    )
    .all();
  if (paid.length === 0) return new Map();
  const ids = paid.map(({ occurrenceId }) => occurrenceId);
  const found = new Map(
    matchOpen(db, paid, ids).map((match) => [match.transactionId, match.occurrenceId]),
  );
  return new Map(
    paid.flatMap(({ id, occurrenceId }) =>
      found.get(id) === occurrenceId ? [] : [[id, occurrenceId]],
    ),
  );
}

/**
 * What is left out because an account is closed only gets what nothing else can have. `reopened` are
 * occurrences to take for open ones, unless nothing is due on them any more.
 */
function matchOpen(db: Db, payments: Payment[], reopened: string[] = []): Match[] {
  const closedFrom = readClosings(db);
  const isRefused = readRefusals(db);
  const { due = [], hidden = [] } = Object.groupBy(readOpen(db, reopened), (each) => {
    const closed = closedFrom(each);
    return closed && each.dueDate >= closed ? 'hidden' : 'due';
  });
  const matches = matchPayments(payments, due, isRefused);
  const used = new Set(matches.map(({ transactionId }) => transactionId));
  const left = payments.filter(({ id }) => !used.has(id));
  return [...matches, ...matchPayments(left, hidden, isRefused)];
}

const readOpen = (
  db: Db,
  reopened: string[],
): (OpenOccurrence & Pick<SeriesRow, 'toAccountId'>)[] =>
  db
    .select({
      id: occurrences.id,
      seriesId: series.id,
      accountId: series.accountId,
      toAccountId: series.toAccountId,
      payeeId: series.payeeId,
      dueDate: occurrences.dueDate,
      expected: expectedAmount,
      matchMode: series.matchMode,
      reach: series.matchWindowDays,
    })
    .from(occurrences)
    .innerJoin(series, eq(series.id, occurrences.seriesId))
    .where(
      and(
        or(
          eq(occurrences.status, 'open'),
          and(
            inIds(occurrences.id, reopened),
            or(isNull(series.endDate), gte(series.endDate, occurrences.dueDate)),
          ),
        ),
        isNotNull(series.payeeId),
      ),
    )
    .all();

/**
 * The transactions near an open occurrence of their payee that pay nothing yet, and are no refund the
 * owner waited for. Each occurrence looks its few days up in the index on payee and date. The `+` keeps SQLite from the one on account and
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
        not(isRefundCredit),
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
