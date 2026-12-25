import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  recurringOccurrences as occurrences,
  recurringSeries as series,
  transactions,
} from '../../../db/schema/index.ts';
import {
  directionOf,
  type OccurrencePayment,
  type OccurrenceStatus,
  type OccurrenceUpdate,
} from '../../../shared/recurring.ts';
import { fail } from '../../lib/errors.ts';
import { createTransaction } from '../../lib/transactions.ts';
import { isRefundCredit } from '../refunds/read.ts';
import { isWhileClosed } from './closed-accounts.ts';
import { isAfterEnd, isOver, type SeriesRow } from './generate.ts';
import { type Paid, payOtherSide } from './other-side.ts';
import { findAccount, transferCategory } from './series.ts';
import { forgetPayments, payOccurrences, refuse, settle, unrefuse } from './settle.ts';

/* These return the ids for `emit('transactions.changed')`, as those in series.ts do. */

const refusals: Record<OccurrenceStatus, string> = {
  open: 'This one is not paid or dismissed',
  paid: 'This one is paid. Unlink its transaction first.',
  dismissed: 'This one is dismissed. Restore it first.',
};

function read(db: Db, id: string) {
  return (
    db
      .select({ occurrence: occurrences, of: series })
      .from(occurrences)
      .innerJoin(series, eq(series.id, occurrences.seriesId))
      .where(eq(occurrences.id, id))
      .get() ?? fail(404, 'No such occurrence')
  );
}

function find(db: Db, id: string, status: OccurrenceStatus) {
  const found = read(db, id);
  const actual = found.occurrence.status;
  if (actual !== status) fail(409, refusals[actual], { code: `is_${actual}` });
  return found;
}

function checkDirection(kind: typeof series.$inferSelect.kind, amount: number) {
  if (Math.sign(amount) === directionOf(kind)) return;
  const message = kind === 'income' ? 'Income is above zero' : 'Money going out is below zero';
  fail(422, message, { code: 'wrong_direction' });
}

const setStatus = (db: Db, id: string, status: OccurrenceStatus) =>
  db.update(occurrences).set({ status }).where(eq(occurrences.id, id)).run();

/** Changes this one alone. It then keeps its values when the series changes. */
export function updateOccurrence(db: Db, id: string, changes: OccurrenceUpdate): string[] {
  return db.transaction((tx) => {
    const { of } = find(tx, id, 'open');
    const { amount, excludeFromPlan, ...others } = changes;
    if (amount) checkDirection(of.kind, amount);
    // What the series has is nothing of its own, so a form can send what it showed.
    const own = {
      ...(amount !== undefined && {
        amount: amount === of.amount ? null : amount,
        amountIsKept: false,
      }),
      ...(excludeFromPlan !== undefined && {
        excludeFromPlan: excludeFromPlan === of.excludeFromPlan ? null : excludeFromPlan,
      }),
    };
    const updatedAt = new Date().toISOString();
    tx.update(occurrences)
      .set({ ...others, ...own, updatedAt })
      .where(eq(occurrences.id, id))
      .run();
    return settle(tx);
  });
}

export function dismissOccurrence(db: Db, id: string) {
  db.transaction((tx) => {
    find(tx, id, 'open');
    // A deleted transaction may remember it, and must not come back as its payment.
    forgetPayments(tx, [id]);
    setStatus(tx, id, 'dismissed');
  });
}

export function restoreOccurrence(db: Db, id: string): string[] {
  return db.transaction((tx) => {
    const { occurrence, of } = find(tx, id, 'dismissed');
    if (isOver(occurrence, of)) {
      fail(409, 'The series ends before this date', { code: 'after_end' });
    }
    if (isWhileClosed(tx, occurrence.dueDate, of)) {
      fail(409, 'An account of the series is closed', { code: 'account_closed' });
    }
    setStatus(tx, id, 'open');
    return settle(tx);
  });
}

/**
 * Adds the transaction that pays it, as if the owner had entered it by hand. A transfer also arrives.
 */
export function payOccurrence(db: Db, id: string, { date, amount }: OccurrencePayment): Paid {
  return db.transaction((tx) => {
    const { occurrence, of } = find(tx, id, 'open');
    checkDirection(of.kind, amount);
    const { accountId, payeeId, kind, toAccountId } = of;
    const categoryId =
      of.categoryId ?? (kind === 'transfer' ? transferCategory(tx, toAccountId) : null);
    // Left out unless they are set, because a transfer brings its own.
    const isOut = occurrence.excludeFromPlan ?? of.excludeFromPlan;
    const transaction = createTransaction(
      tx,
      {
        ...{ accountId, date, amount, payeeId, categoryId, reviewed: true },
        notes: occurrence.notes,
        ...(isOut && { excludeFromPlan: true }),
        ...(of.excludeFromReports && { excludeFromReports: true }),
      },
      'manual',
    );
    payOccurrences(tx, [{ transactionId: transaction.id, occurrenceId: id }]);
    return payOtherSide(tx, transaction, of);
  });
}

/** Its series ends before that day, or an account of it is closed by then. */
const isNeverDue = (db: Db, dueDate: string, of: SeriesRow) =>
  isAfterEnd(dueDate, of) || isWhileClosed(db, dueDate, of);

/**
 * Links a transaction by hand, whatever its payee, date, amount and account. A date on which nothing is
 * due any more can get its payment back too, although it is dismissed and cannot be restored.
 */
export function linkTransaction(db: Db, id: string, transactionId: string): string[] {
  return db.transaction((tx) => {
    const { occurrence, of } = read(tx, id);
    if (!isNeverDue(tx, occurrence.dueDate, of) || occurrence.status === 'paid') {
      find(tx, id, 'open');
    }
    const row =
      tx
        .select()
        .from(transactions)
        .where(and(eq(transactions.id, transactionId), isNull(transactions.deletedAt)))
        .get() ?? fail(422, 'That transaction no longer exists');
    if (row.parentId) fail(422, 'Link the whole transaction instead of one part of it');
    if (row.recurringOccurrenceId) {
      fail(409, 'That transaction already pays something else', { code: 'already_linked' });
    }
    const isRefund = and(eq(transactions.id, transactionId), isRefundCredit);
    if (tx.select().from(transactions).where(isRefund).get()) {
      fail(409, 'That transaction is a refund already', { code: 'already_linked' });
    }
    if (findAccount(tx, row.accountId).currency !== findAccount(tx, of.accountId).currency) {
      fail(422, 'That transaction is in another currency', { code: 'wrong_currency' });
    }
    checkDirection(of.kind, row.amount);
    unrefuse(tx, transactionId, of.id);
    payOccurrences(tx, [{ transactionId, occurrenceId: id }]);
    return [transactionId];
  });
}

/**
 * Takes the payment away and remembers that it is not one of this series. After the end of the series,
 * or once an account is closed, nothing is due, so there it does not ask for another payment. With
 * `transactionId` it refuses when something else pays it by now.
 */
export function unlinkTransaction(db: Db, id: string, transactionId?: string): string[] {
  return db.transaction((tx) => {
    const { occurrence, of } = find(tx, id, 'paid');
    if (transactionId && !isPaidBy(tx, id, transactionId)) {
      fail(409, 'Another transaction pays this by now', { code: 'other_payment' });
    }
    const released = forgetPayments(tx, [id]);
    for (const transactionId of released) refuse(tx, transactionId, id);
    setStatus(tx, id, isNeverDue(tx, occurrence.dueDate, of) ? 'dismissed' : 'open');
    return [...new Set([...released, ...settle(tx)])];
  });
}

const isPaidBy = (db: Db, id: string, transactionId: string) =>
  !!db
    .select({ id: transactions.id })
    .from(transactions)
    .where(
      and(
        eq(transactions.id, transactionId),
        eq(transactions.recurringOccurrenceId, id),
        isNull(transactions.deletedAt),
      ),
    )
    .get();
