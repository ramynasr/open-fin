import { createHash } from 'node:crypto';
import { and, asc, eq, getTableColumns, gt, isNull, type SQL, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  payees,
  expectedRefunds as refunds,
  transactions,
} from '../../../db/schema/index.ts';
import type { Refund, RefundCredit, RefundList } from '../../../shared/refunds.ts';
import { fail } from '../../lib/errors.ts';
import { inIds } from '../../lib/in-ids.ts';
import { ledgerLines } from '../../lib/ledger.ts';

const creditAccount = alias(accounts, 'credit_account');
const creditPayee = alias(payees, 'credit_payee');

const isSplit = sql<boolean>`exists (select 1 from ${transactions} as part where part.parent_id = ${transactions.id} and part.deleted_at is null)`;

/**
 * That a transaction, or the split it is a part of, is a received refund, for a query that must leave
 * it to that. It is received by the same rule as in `readRefunds`.
 */
export const isRefundCredit = sql<boolean>`(coalesce(${transactions.parentId}, ${transactions.id}) in (select credit.id from ${refunds} as refund join ${accounts} as own on own.id = refund.account_id join ${transactions} as credit on credit.id = refund.transaction_id join ${accounts} as place on place.id = credit.account_id where credit.amount > 0 and credit.deleted_at is null and place.currency = own.currency))`;

/** The refunds that name these transactions as their credit, by the id of the transaction. */
export function refundsNaming(db: Db, transactionIds: Iterable<string>): Map<string, string[]> {
  const rows = db
    .select({ id: refunds.id, transactionId: refunds.transactionId })
    .from(refunds)
    .where(inIds(refunds.transactionId, transactionIds))
    .orderBy(asc(refunds.id))
    .all();
  const byCredit = Map.groupBy(rows, ({ transactionId }) => transactionId ?? '');
  return new Map([...byCredit].map(([id, own]) => [id, own.map((refund) => refund.id)]));
}

/** What is shown of a credit. `payee` is the table that is joined for it. */
export const creditFields = (payee: typeof payees | typeof creditPayee) => ({
  id: transactions.id,
  date: transactions.date,
  amount: transactions.amount,
  accountId: transactions.accountId,
  payeeName: payee.name,
  originalDescription: transactions.originalDescription,
  categoryId: transactions.categoryId,
  isSplit: isSplit.mapWith(Boolean),
});

/** From the contents, so that two changes in one millisecond do not look the same. */
const versionOf = (contents: unknown[]) =>
  createHash('sha256').update(JSON.stringify(contents)).digest('base64url').slice(0, 20);

/** Those that are transfers, with all their parts, and that reports leave out for it. */
function leftOutTransfers(db: Db, transactionIds: string[]): Set<string> {
  if (transactionIds.length === 0) return new Set();
  const lines = ledgerLines(db, { scope: 'all', transactionIds });
  const isOut = ({ kind, countsAs }: (typeof lines)[number]) =>
    kind === 'transfer' && countsAs === null;
  const byCredit = Map.groupBy(lines, ({ transactionId }) => transactionId);
  return new Set([...byCredit].filter(([, own]) => own.every(isOut)).map(([id]) => id));
}

/**
 * Whether a refund was received is not stored but follows from its credit: one that is not deleted,
 * is still money in, and in the currency of the refund. So deleting the credit makes the refund
 * expected again, and restoring it brings the link back, without anything to keep in step.
 */
function readRefunds(db: Db, where: SQL | undefined, on: string): Refund[] {
  const rows = db
    .select({
      own: getTableColumns(refunds),
      payeeName: payees.name,
      currency: accounts.currency,
      credit: creditFields(creditPayee),
      /** Null when there is no credit that counts. */
      isThere: creditAccount.id,
    })
    .from(refunds)
    .innerJoin(accounts, eq(accounts.id, refunds.accountId))
    .leftJoin(payees, eq(payees.id, refunds.payeeId))
    .leftJoin(
      transactions,
      and(
        eq(transactions.id, refunds.transactionId),
        isNull(transactions.deletedAt),
        gt(transactions.amount, 0),
      ),
    )
    .leftJoin(
      creditAccount,
      and(
        eq(creditAccount.id, transactions.accountId),
        eq(creditAccount.currency, accounts.currency),
      ),
    )
    .leftJoin(creditPayee, eq(creditPayee.id, transactions.payeeId))
    .where(where)
    .orderBy(asc(refunds.expectedDate), asc(refunds.id))
    .all();
  const leftOut = leftOutTransfers(
    db,
    rows.flatMap(({ isThere, own }) => (isThere && own.transactionId) || []),
  );
  return rows.map(({ own, payeeName, currency, credit: found, isThere }): Refund => {
    const { id, payeeId, accountId, categoryId, amount, expectedDate, notes } = own;
    const credit = isThere ? (found as RefundCredit) : null;
    return {
      ...{ id, payeeName, accountId, currency, categoryId, amount, expectedDate, notes },
      status: credit ? 'received' : 'expected',
      overdue: !credit && expectedDate < on,
      credit,
      isLeftOut: !!credit && leftOut.has(credit.id),
      version: versionOf([
        ...[payeeId, accountId, currency, categoryId, amount, expectedDate, notes],
        credit?.id,
      ]),
    };
  });
}

/** Those still expected, the earliest first. */
export const listExpected = (db: Db, on: string): Refund[] =>
  readRefunds(db, undefined, on).filter(({ status }) => status === 'expected');

export function listRefunds(db: Db, on: string): RefundList {
  const all = readRefunds(db, undefined, on);
  const dayOf = ({ credit }: Refund) => credit?.date ?? '';
  const received = all
    .filter(({ status }) => status === 'received')
    .toSorted((a, b) => (dayOf(a) < dayOf(b) ? 1 : dayOf(a) > dayOf(b) ? -1 : 0));
  return {
    today: on,
    refunds: [...all.filter(({ status }) => status === 'expected'), ...received],
  };
}

/** What goes when this account is deleted. */
export function countRefunds(db: Db, accountId: string, on: string) {
  const all = readRefunds(db, eq(refunds.accountId, accountId), on);
  const received = all.filter(({ status }) => status === 'received').length;
  return { expected: all.length - received, received };
}

export const readRefund = (db: Db, id: string, on: string): Refund =>
  readRefunds(db, eq(refunds.id, id), on)[0] ?? fail(404, 'No such refund');
