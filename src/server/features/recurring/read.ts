import { and, asc, eq, getTableColumns, gte, isNull, lte, or, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  recurringOccurrences as occurrences,
  payees,
  recurringSeries as series,
  transactions,
} from '../../../db/schema/index.ts';
import { addDays } from '../../../shared/dates.ts';
import { byCurrency, currencies } from '../../../shared/money.ts';
import { nextOccurrences } from '../../../shared/recurrence.ts';
import {
  type KindTotals,
  type Occurrence,
  type OccurrenceList,
  type OccurrenceQuery,
  type RecurringList,
  type Series,
  seriesKinds,
  totalRanges,
  type Upcoming,
  upcomingDays,
} from '../../../shared/recurring.ts';
import { fail } from '../../lib/errors.ts';
import { readPreferences } from '../../lib/preferences.ts';
import { readClosings } from './closed-accounts.ts';
import { isOver, readHorizon, recurrenceOf, type SeriesRow } from './generate.ts';
import { expectedAmount } from './settle.ts';

const { compare } = new Intl.Collator('en-CA', { numeric: true });

export interface ListedOccurrence extends Occurrence {
  /** It can well be another amount: its series takes any, or some more or less. */
  isEstimate: boolean;
}

/** In the order they are due, without what is not due any more; see `closed-accounts.ts`. */
export const readOccurrences = (db: Db, where: SQL | undefined, on: string): ListedOccurrence[] =>
  readAll(db, where, on).filter(({ status, accountClosed }) => status !== 'open' || !accountClosed);

function readAll(db: Db, where: SQL | undefined, on: string): ListedOccurrence[] {
  const own = getTableColumns(occurrences);
  // Without the schedule, which would be read and checked again for each date.
  const { schedule: _, ...of } = getTableColumns(series);
  const closedFrom = readClosings(db);
  return db
    .select({
      own,
      expected: expectedAmount,
      of,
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
        isEstimate:
          !payment &&
          (own.amount === null || own.amountIsKept) &&
          (of.matchMode === 'any' || of.matchMode === 'range'),
        overdue: status === 'open' && dueDate < on,
        edited:
          // A new amount of the series leaves the old one with what was due before; see `keepPastAmounts`.
          (own.amount !== null && dueDate >= on) ||
          own.excludeFromPlan !== null ||
          notes !== null ||
          dueDate !== scheduledDate,
        afterEnd: isOver(own, of),
        accountClosed: dueDate >= (closedFrom(of) ?? '9999-99-99'),
        excludeFromPlan: own.excludeFromPlan ?? of.excludeFromPlan,
        excludeFromReports: of.excludeFromReports,
        transaction: payment && {
          id: payment.id,
          date: payment.date,
          amount: payment.amount,
          accountId: payment.accountId,
        },
      };
    });
}

/** Ask for what is overdue without `from`, because it can be from any time before. */
export function listOccurrences(
  db: Db,
  { from, to, settledFrom, status, seriesId }: OccurrenceQuery,
  on: string,
): Omit<OccurrenceList, 'occurrences'> & { occurrences: ListedOccurrence[] } {
  const isDue = and(
    from ? gte(occurrences.dueDate, from) : undefined,
    to ? lte(occurrences.dueDate, to) : undefined,
  );
  const isPaid = eq(occurrences.status, 'paid');
  const isShown = settledFrom
    ? or(
        and(isDue, eq(occurrences.status, 'open')),
        and(isDue, eq(occurrences.status, 'dismissed'), gte(occurrences.dueDate, settledFrom)),
        and(isPaid, gte(transactions.date, settledFrom)),
      )
    : isDue;
  const where = and(
    isShown,
    status && eq(occurrences.status, status),
    seriesId ? eq(occurrences.seriesId, seriesId) : undefined,
  );
  const found = readOccurrences(db, where, on);
  // A series has dates until it is deleted, so mostly there is nothing to look up.
  if (seriesId && found.length === 0) {
    const row = db.select({ id: series.id }).from(series).where(eq(series.id, seriesId)).get();
    if (!row) fail(404, 'No such recurring series');
  }
  return { horizon: readHorizon(db, on), occurrences: found };
}

/** For the overview: what is open and due by then, as the page has it. */
export function readUpcoming(db: Db, on: string, most = 6): Upcoming {
  const range = { status: 'open', to: addDays(on, upcomingDays) } as const;
  const { occurrences: open } = listOccurrences(db, range, on);
  const first = open
    .slice(0, most)
    .map(({ id, seriesId, name, dueDate, currency, amount, overdue, isEstimate }) => {
      return { id, seriesId, name, dueDate, currency, amount, overdue, isEstimate };
    });
  return { today: on, count: open.length, first };
}

export const readOccurrence = (db: Db, id: string, on: string): Occurrence =>
  readAll(db, eq(occurrences.id, id), on)[0] ?? fail(404, 'No such occurrence');

const sum = (list: Occurrence[]) => list.reduce((total, { amount }) => total + amount, 0);
const inRange = (list: Occurrence[], { from, to }: { from: string; to: string }) =>
  list.filter(({ dueDate }) => dueDate >= from && dueDate <= to);

function problemOf(row: SeriesRow, closedAt: string | null): Series['problem'] {
  if (!recurrenceOf(row)) return 'schedule_unreadable';
  if (closedAt !== null) return 'account_closed';
  return row.payeeId === null ? 'no_payee' : null;
}

export function listSeries(db: Db, on: string): RecurringList {
  const { month, year } = totalRanges(on);
  // What is overdue can be from any time before, and what comes next can be after the year.
  const { occurrences: open } = listOccurrences(db, { status: 'open' }, on);
  const paidRange = { from: month.from, to: year.to };
  const { occurrences: paid } = listOccurrences(db, { status: 'paid', ...paidRange }, on);
  const counted = [...open, ...paid];
  const bySeries = Map.groupBy(counted, ({ seriesId }) => seriesId);

  const destination = alias(accounts, 'destination');
  const rows = db
    .select({
      row: series,
      payeeName: payees.name,
      currency: accounts.currency,
      closedAt: accounts.closedAt,
      toClosedAt: destination.closedAt,
    })
    .from(series)
    .innerJoin(accounts, eq(accounts.id, series.accountId))
    .leftJoin(destination, eq(destination.id, series.toAccountId))
    .leftJoin(payees, eq(payees.id, series.payeeId))
    .all()
    .map(({ row, payeeName, currency, closedAt, toClosedAt }): Series => {
      const { matchWindowDays: _, createdAt, updatedAt, ...details } = row;
      const own = bySeries.get(row.id) ?? [];
      const next = own.find(({ status, dueDate }) => status === 'open' && dueDate >= on);
      const recurrence = recurrenceOf(row);
      const goesOn = recurrence
        ? nextOccurrences(recurrence, on, 1).length > 0
        : row.endDate === null || row.endDate > on;
      return {
        ...details,
        payeeName,
        currency,
        ended: !next && !goesOn,
        problem: problemOf(row, closedAt ?? toClosedAt),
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

  const inOrder = currencies.toSorted(byCurrency(readPreferences(db).currency));
  const totals = inOrder.flatMap((currency): KindTotals[] => {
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
