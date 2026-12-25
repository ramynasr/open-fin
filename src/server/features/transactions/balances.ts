import { and, eq, isNull, or, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { accountBalanceAnchors as anchors, transactions } from '../../../db/schema/index.ts';
import type { Transaction } from '../../../shared/transactions.ts';
import { inIds } from '../../lib/in-ids.ts';
import { balanceSeries } from '../../lib/ledger.ts';

type Entry = Pick<Transaction, 'id' | 'date' | 'amount' | 'status'>;

const isAfter = (a: Entry, b: Entry) => (a.date === b.date ? a.id > b.id : a.date > b.date);
const sumOf = (entries: Entry[]) => entries.reduce((sum, { amount }) => sum + amount, 0);

/**
 * What an account held after each of these rows of it, in the order of the register: by date, with
 * what is still pending after everything that cleared. So each balance is the one below it plus the
 * amount of the row, and the last one is the balance of the account.
 */
export function balancesAfter(db: Db, accountId: string, rows: Entry[]): Map<string, number> {
  const { id, date, amount, status } = transactions;
  const days = [...new Set(rows.map((row) => row.date))];
  const isOwn = and(
    eq(transactions.accountId, accountId),
    isNull(transactions.parentId),
    isNull(transactions.deletedAt),
  );
  const near = db
    .select({ id, date, amount, status })
    .from(transactions)
    .where(and(isOwn, or(eq(status, 'pending'), inIds(date, days))))
    .all();
  const pending = near.filter((entry) => entry.status === 'pending');
  const clearedOn = Map.groupBy(
    near.filter((entry) => entry.status !== 'pending'),
    (entry) => entry.date,
  );

  const { lastDay } = db.get<{ lastDay: string }>(sql`
    select max(day) as lastDay from (
      select max(${date}) as day from ${transactions} where ${isOwn}
      union all
      select max(${anchors.date}) from ${anchors} where ${anchors.accountId} = ${accountId}
    )`);
  const series = balanceSeries(db, accountId, [...days, lastDay]);
  const atEndOf = new Map(series.map(({ date, balance }) => [date, balance ?? 0]));

  return new Map(
    rows.map((row) => {
      const isPending = row.status === 'pending';
      const day = isPending ? lastDay : row.date;
      const later = isPending
        ? pending.filter((entry) => isAfter(entry, row))
        : [
            ...pending.filter((entry) => entry.date <= day),
            ...(clearedOn.get(day)?.filter((entry) => isAfter(entry, row)) ?? []),
          ];
      return [row.id, (atEndOf.get(day) ?? 0) - sumOf(later)];
    }),
  );
}
