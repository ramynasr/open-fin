import { and, asc, between, eq, isNull } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  payees,
  recurringOccurrences,
  recurringSeries,
  transactions,
} from '../../../db/schema/index.ts';
import {
  type CalendarEntry,
  type CalendarMonth,
  type CalendarMonthQuery,
  inAndOut,
  monthGrid,
  totalEntries,
} from '../../../shared/calendar.ts';
import {
  addDays,
  type DateRange,
  daysInRange,
  isUsualYear,
  periodOf,
  periodRange,
} from '../../../shared/dates.ts';
import { fail } from '../../lib/errors.ts';
import { inIds } from '../../lib/in-ids.ts';
import { readPreferences } from '../../lib/preferences.ts';
import { listOccurrences } from '../recurring/read.ts';
import { listExpected } from '../refunds/read.ts';
import { readTransfers } from '../transactions/links.ts';

type AccountRow = typeof accounts.$inferSelect;
interface Scope {
  /** The accounts asked for. */
  chosen: Set<string>;
  /** All of them. */
  accounts: ReadonlyMap<string, AccountRow>;
  on: string;
}
type EnteredEntry = Extract<CalendarEntry, { source: 'transaction' }>;

/** What happened, is due and was dismissed on each day of a month, with the weeks around it full. */
export function readMonth(db: Db, query: CalendarMonthQuery, on: string): CalendarMonth {
  const month = query.month ?? periodOf(on, 'month');
  if (!isUsualYear(month)) {
    fail(422, 'The calendar has the years 1900 to 2199', { code: 'unusual_year' });
  }
  const grid = monthGrid(month, readPreferences(db).weekStart);
  const { from, to } = periodRange(month);
  const all = db.select().from(accounts).all();
  const found = query.account ? all.filter(({ id }) => query.account?.includes(id)) : all;
  if (query.account && found.length < query.account.length) fail(404, 'No such account');
  const chosen = new Set(found.map(({ id }) => id));
  const byId = new Map(all.map((account) => [account.id, account]));

  const { horizon, entries: due } = dueEntries(db, grid, { chosen, accounts: byId, on });
  const refunds = refundEntries(db, grid, { chosen, accounts: byId, on });
  const entered = enteredEntries(db, grid, chosen);
  // A day may not show everything, so what is still to happen comes first, then what repeats.
  const rank = (entry: CalendarEntry) => {
    if (entry.source === 'transaction') return entry.paid ? 1 : 2;
    return entry.status === 'dismissed' ? 3 : 0;
  };
  const byDay = Map.groupBy(
    [...due, ...refunds, ...entered].toSorted((a, b) => rank(a) - rank(b)),
    ({ date }) => date,
  );
  const days = Array.from({ length: daysInRange(grid) }, (_, index) => {
    const date = addDays(grid.from, index);
    const entries = byDay.get(date) ?? [];
    return { date, isOutside: date < from || date > to, entries, totals: totalEntries(entries) };
  });
  const totals = totalEntries(
    days.filter(({ isOutside }) => !isOutside).flatMap(({ entries }) => entries),
  );
  return { today: on, month, horizon, days, totals };
}

/**
 * Open and dismissed occurrences on the day they are due. A paid one is in the calendar through its
 * transaction. Nothing is due from the day on which an account of the series was closed. What was due
 * before stays, as in the lists of recurring items. As in a projection, only the side that the amount
 * belongs to counts when the accounts have different currencies.
 */
function dueEntries(
  db: Db,
  range: DateRange,
  { chosen, accounts: byId, on }: Scope,
): { horizon: string; entries: CalendarEntry[] } {
  const { horizon, occurrences } = listOccurrences(db, range, on);
  const entries = occurrences.flatMap((occurrence): CalendarEntry[] => {
    const { id, seriesId, name, kind, currency, isEstimate, accountId, toAccountId } = occurrence;
    if (occurrence.status === 'paid' || occurrence.accountClosed) return [];
    const from = byId.get(accountId);
    const target = toAccountId ? byId.get(toAccountId) : undefined;
    const leaves = chosen.has(accountId);
    const arrives =
      toAccountId !== null && chosen.has(toAccountId) && target?.currency === from?.currency;
    if (!leaves && !arrives) return [];
    const isDismissed = occurrence.status === 'dismissed';
    const amount = leaves ? occurrence.amount : -occurrence.amount;
    return [
      {
        ...{ source: 'occurrence', id, seriesId, name, kind, currency, isEstimate, amount },
        date: occurrence.dueDate,
        status: isDismissed ? 'dismissed' : occurrence.overdue ? 'overdue' : 'upcoming',
        accountId: leaves ? accountId : (toAccountId ?? accountId),
        otherAccountId: leaves ? toAccountId : accountId,
        counted: inAndOut(isDismissed || (leaves && arrives) ? [] : [amount]),
      },
    ];
  });
  return { horizon, entries };
}

/** Refunds that have not come yet, on the day they are expected. A closed account waits for nothing. */
const refundEntries = (
  db: Db,
  { from, to }: DateRange,
  { chosen, accounts: byId, on }: Scope,
): CalendarEntry[] =>
  listExpected(db, on)
    .filter(({ expectedDate: day, accountId }) => day >= from && day <= to && chosen.has(accountId))
    .filter(({ accountId }) => !byId.get(accountId)?.closedAt)
    .map(({ id, payeeName, expectedDate, accountId, currency, amount, overdue }) => ({
      ...{ source: 'refund', id, name: payeeName, date: expectedDate, accountId, currency, amount },
      ...{ counted: inAndOut([amount]), status: overdue ? 'overdue' : 'upcoming' },
    }));

/** Transactions as the register lists them: a split once, and nothing that is deleted. */
function enteredEntries(db: Db, { from, to }: DateRange, chosen: Set<string>): EnteredEntry[] {
  const rows = db
    .select({
      row: transactions,
      currency: accounts.currency,
      payee: payees.name,
      dueDate: recurringOccurrences.dueDate,
      series: { id: recurringSeries.id, name: recurringSeries.name },
    })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .leftJoin(payees, eq(payees.id, transactions.payeeId))
    .leftJoin(recurringOccurrences, eq(recurringOccurrences.id, transactions.recurringOccurrenceId))
    .leftJoin(recurringSeries, eq(recurringSeries.id, recurringOccurrences.seriesId))
    .where(
      and(
        between(transactions.date, from, to),
        inIds(transactions.accountId, [...chosen]),
        isNull(transactions.parentId),
        isNull(transactions.deletedAt),
      ),
    )
    .orderBy(asc(transactions.date), asc(transactions.id))
    .all();

  const ids = rows.map(({ row }) => row.id);
  const parts = Map.groupBy(
    db
      .select({
        id: transactions.id,
        parentId: transactions.parentId,
        amount: transactions.amount,
      })
      .from(transactions)
      .where(and(inIds(transactions.parentId, ids), isNull(transactions.deletedAt)))
      .all(),
    ({ parentId }) => parentId,
  );
  const links = readTransfers(db, [
    ...ids,
    ...[...parts.values()].flatMap((own) => own.map(({ id }) => id)),
  ]);
  /** Whether the other side is in one of the chosen accounts too, and the two cancel out. */
  const staysInside = ({ id }: { id: string }) => {
    const link = links.get(id);
    return link?.mirrorsAmount === true && chosen.has(link.accountId);
  };

  return rows.map(({ row, currency, payee, dueDate, series }): EnteredEntry => {
    const { id, date, accountId, amount, originalDescription, notes } = row;
    const lines = (parts.get(id) ?? [row]).filter((line) => !staysInside(line));
    return {
      ...{ source: 'transaction', id, date, accountId, currency, amount },
      name: payee ?? originalDescription ?? notes,
      counted: inAndOut(lines.map((line) => line.amount)),
      paid: series && dueDate ? { seriesId: series.id, name: series.name, dueDate } : null,
    };
  });
}
