import { and, asc, eq, gt, isNull, lt, not, or, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  recurringOccurrences as occurrences,
  payees,
  recurringSeries as series,
  transactions,
} from '../../../db/schema/index.ts';
import { daysInRange } from '../../../shared/dates.ts';
import { foldText } from '../../../shared/names.ts';
import {
  directionOf,
  type Occurrence,
  type PaymentCandidate,
  type TransactionLinks,
} from '../../../shared/recurring.ts';
import { fail } from '../../lib/errors.ts';
import { isRefundCredit } from '../refunds/read.ts';
import { readOccurrences } from './read.ts';

/* What the owner can choose from when linking by hand. `linkTransaction` accepts all of it. */

const shownAtOnce = 30;
/** How many days nearer one of another payee has to be to come first. */
const payeeCounts = 30;

/** The transactions that could pay an occurrence, the nearest first. Those of its payee go ahead. */
export function findPayments(db: Db, occurrenceId: string, text = ''): PaymentCandidate[] {
  const { dueDate, of, currency } =
    db
      .select({ dueDate: occurrences.dueDate, of: series, currency: accounts.currency })
      .from(occurrences)
      .innerJoin(series, eq(series.id, occurrences.seriesId))
      .innerJoin(accounts, eq(accounts.id, series.accountId))
      .where(eq(occurrences.id, occurrenceId))
      .get() ?? fail(404, 'No such occurrence');
  const { amount, originalDescription: description, notes } = transactions;
  const wanted = foldText(text.trim());
  return db
    .select({
      id: transactions.id,
      date: transactions.date,
      amount,
      accountId: transactions.accountId,
      name: sql<string | null>`coalesce(${payees.name}, ${description})`,
    })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .leftJoin(payees, eq(payees.id, transactions.payeeId))
    .where(
      and(
        isNull(transactions.deletedAt),
        isNull(transactions.parentId),
        isNull(transactions.recurringOccurrenceId),
        not(isRefundCredit),
        eq(accounts.currency, currency),
        directionOf(of.kind) > 0 ? gt(amount, 0) : lt(amount, 0),
        wanted === ''
          ? undefined
          : or(
              ...[payees.name, description, notes].map(
                (column) => sql`instr(fold(${column}), ${wanted}) > 0`,
              ),
            ),
      ),
    )
    .orderBy(
      sql`abs(julianday(${transactions.date}) - julianday(${dueDate}))
        + iif(${transactions.payeeId} is ${of.payeeId}, 0, ${payeeCounts})`,
      asc(transactions.id),
    )
    .limit(shownAtOnce)
    .all();
}

const distance = (a: string, b: string) =>
  daysInRange(a < b ? { from: a, to: b } : { from: b, to: a });

/** What a transaction pays, or else the open occurrence of each series nearest to it. */
export function findOccurrences(db: Db, transactionId: string, on: string): TransactionLinks {
  const { row, currency, isRefund } =
    db
      .select({
        ...{ row: transactions, currency: accounts.currency },
        isRefund: isRefundCredit.mapWith(Boolean),
      })
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .where(
        and(
          eq(transactions.id, transactionId),
          isNull(transactions.deletedAt),
          isNull(transactions.parentId),
        ),
      )
      .get() ?? fail(404, 'No such transaction');
  if (row.recurringOccurrenceId) {
    const isPaid = eq(occurrences.id, row.recurringOccurrenceId);
    return { paid: readOccurrences(db, isPaid, on)[0] ?? null, open: [] };
  }

  if (isRefund) return { paid: null, open: [] };

  const isIncome = eq(series.kind, 'income');
  const open = readOccurrences(
    db,
    and(
      eq(occurrences.status, 'open'),
      eq(accounts.currency, currency),
      row.amount > 0 ? isIncome : sql`not (${isIncome})`,
    ),
    on,
  );
  const nearest = new Map<string, Occurrence>();
  for (const each of open) {
    const best = nearest.get(each.seriesId);
    if (!best || distance(each.dueDate, row.date) < distance(best.dueDate, row.date)) {
      nearest.set(each.seriesId, each);
    }
  }
  const samePayee = new Set(
    db
      .select({ id: series.id })
      .from(series)
      .where(row.payeeId ? eq(series.payeeId, row.payeeId) : sql`false`)
      .all()
      .map(({ id }) => id),
  );
  const rank = ({ seriesId, dueDate }: Occurrence) =>
    (samePayee.has(seriesId) ? 0 : 1_000_000) + distance(dueDate, row.date);
  return { paid: null, open: [...nearest.values()].sort((a, b) => rank(a) - rank(b)) };
}
