import { and, asc, eq, gt, isNull, lt, or, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  recurringOccurrences as occurrences,
  payees,
  recurringSeries as series,
  transactions,
} from '../../../db/schema/index.ts';
import { foldText } from '../../../shared/names.ts';
import { directionOf, type PaymentCandidate } from '../../../shared/recurring.ts';
import { fail } from '../../lib/errors.ts';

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
