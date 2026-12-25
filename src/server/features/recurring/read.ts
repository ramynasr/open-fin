import { and, asc, eq, getTableColumns, gte, isNull, lte, or, type SQL } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  recurringOccurrences as occurrences,
  payees,
  recurringSeries as series,
  transactions,
} from '../../../db/schema/index.ts';
import { currencies } from '../../../shared/money.ts';
import { nextOccurrences } from '../../../shared/recurrence.ts';
import {
  type KindTotals,
  type Occurrence,
  type OccurrenceQuery,
  type RecurringList,
  type Series,
  seriesKinds,
  totalRanges,
} from '../../../shared/recurring.ts';
import { fail } from '../../lib/errors.ts';
import { expectedAmount } from './settle.ts';

const { compare } = new Intl.Collator('en-CA', { numeric: true });

/** In the order they are due. */
function readOccurrences(db: Db, where: SQL | undefined, on: string): Occurrence[] {
  const own = getTableColumns(occurrences);
  return db
    .select({
      own,
      expected: expectedAmount,
      of: series,
      currency: accounts.currency,
      payment: transactions,
    })
    .from(occurrences)
    .innerJoin(series, eq(series.id, occurrences.seriesId))
    .innerJoin(accounts, eq(accounts.id, series.accountId))
    .leftJoin(
      transactions,
      and(eq(transactions.recurringOccurrenceId, occurrences.id), isNull(transactions.deletedAt)),
    )
    .where(where)
    .orderBy(asc(occurrences.dueDate), asc(series.name), asc(occurrences.id))
    .all()
    .map(({ own, expected, of, currency, payment }) => {
      const { id, seriesId, status, scheduledDate, dueDate, notes } = own;
      const { name, kind, accountId, toAccountId, categoryId } = of;
      return {
        ...{ id, seriesId, name, kind, accountId, toAccountId, categoryId, currency },
        ...{ status, scheduledDate, dueDate, expected, notes },
        amount: payment?.amount ?? expected,
        overdue: status === 'open' && dueDate < on,
        edited:
          own.amount !== null ||
          own.excludeFromPlan !== null ||
          notes !== null ||
          dueDate !== scheduledDate,
        excludeFromPlan: own.excludeFromPlan ?? of.excludeFromPlan,
        transaction: payment && {
          id: payment.id,
          date: payment.date,
          amount: payment.amount,
          accountId: payment.accountId,
        },
      };
    });
}

export const listOccurrences = (
  db: Db,
  { from, to, settledFrom, status, seriesId }: OccurrenceQuery,
  on: string,
): Occurrence[] =>
  readOccurrences(
    db,
    and(
      from ? gte(occurrences.dueDate, from) : undefined,
      to ? lte(occurrences.dueDate, to) : undefined,
      settledFrom
        ? or(eq(occurrences.status, 'open'), gte(occurrences.dueDate, settledFrom))
        : undefined,
      status && eq(occurrences.status, status),
      seriesId ? eq(occurrences.seriesId, seriesId) : undefined,
    ),
    on,
  );

export const readOccurrence = (db: Db, id: string, on: string): Occurrence =>
  readOccurrences(db, eq(occurrences.id, id), on)[0] ?? fail(404, 'No such occurrence');

const sum = (list: Occurrence[]) => list.reduce((total, { amount }) => total + amount, 0);
const inRange = (list: Occurrence[], { from, to }: { from: string; to: string }) =>
  list.filter(({ dueDate }) => dueDate >= from && dueDate <= to);

export function listSeries(db: Db, on: string): RecurringList {
  const { month, year } = totalRanges(on);
  // What is overdue can be from any time before, and everything else that is shown is from now on.
  const open = listOccurrences(db, { status: 'open', to: year.to }, on);
  const paid = listOccurrences(db, { status: 'paid', from: month.from, to: year.to }, on);
  const counted = [...open, ...paid];
  const bySeries = Map.groupBy(counted, ({ seriesId }) => seriesId);

  const rows = db
    .select({
      row: series,
      payeeName: payees.name,
      currency: accounts.currency,
      closedAt: accounts.closedAt,
    })
    .from(series)
    .innerJoin(accounts, eq(accounts.id, series.accountId))
    .leftJoin(payees, eq(payees.id, series.payeeId))
    .all()
    .map(({ row, payeeName, currency, closedAt }): Series => {
      const { matchWindowDays: _, createdAt, updatedAt, ...details } = row;
      const own = bySeries.get(row.id) ?? [];
      const next = own.find(({ status, dueDate }) => status === 'open' && dueDate >= on);
      return {
        ...details,
        payeeName,
        currency,
        ended: !next && nextOccurrences(row, on, 1).length === 0,
        problem: closedAt !== null ? 'account_closed' : row.payeeId === null ? 'no_payee' : null,
        next: next ? { id: next.id, dueDate: next.dueDate, amount: next.amount } : null,
        overdueCount: own.filter(({ overdue }) => overdue).length,
        yearly: sum(inRange(own, year)),
      };
    })
    .sort(
      (a, b) =>
        seriesKinds.indexOf(a.kind) - seriesKinds.indexOf(b.kind) ||
        compare(a.name, b.name) ||
        (a.id < b.id ? -1 : 1),
    );

  const totals = currencies.flatMap((currency): KindTotals[] => {
    const own = counted.filter((each) => each.currency === currency);
    if (!rows.some((row) => row.currency === currency)) return [];
    const byKind = (list: Occurrence[]) =>
      Object.fromEntries(
        seriesKinds.map((kind) => [kind, sum(list.filter((each) => each.kind === kind))]),
      ) as KindTotals['month'];
    return [{ currency, month: byKind(inRange(own, month)), year: byKind(inRange(own, year)) }];
  });
  return { today: on, series: rows, totals };
}

export const readSeries = (db: Db, id: string, on: string): Series =>
  listSeries(db, on).series.find((row) => row.id === id) ?? fail(404, 'No such recurring series');
