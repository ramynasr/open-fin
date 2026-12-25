import { and, eq, gte, isNotNull, lt, or } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  recurringOccurrences as occurrences,
  recurringSeries as series,
} from '../../../db/schema/index.ts';
import { toIsoDate } from '../../../shared/dates.ts';
import { dropOpen, type SeriesRow } from './generate.ts';

/*
 * No money goes in or out of a closed account, so nothing that uses one is due from the day it was
 * closed. The dates are kept and left out when they are read: closing an account by mistake then loses
 * nothing that the owner changed about them. Opening it again drops those whose day has passed by then,
 * because nobody owes them.
 */

type UsedAccounts = Pick<SeriesRow, 'accountId' | 'toAccountId'>;

const closingDay = (closedAt: string) => toIsoDate(new Date(closedAt));

/** Says from which day nothing is due for a series, or undefined while its accounts are open. */
export function readClosings(db: Db): (row: UsedAccounts) => string | undefined {
  const { id, closedAt } = accounts;
  const rows = db.select({ id, closedAt }).from(accounts).where(isNotNull(closedAt)).all();
  const days = new Map(rows.map((row) => [row.id, closingDay(row.closedAt ?? '')]));
  return ({ accountId, toAccountId }) =>
    [days.get(accountId), toAccountId ? days.get(toAccountId) : undefined]
      .filter((day) => day !== undefined)
      .sort()[0];
}

/** Whether nothing is due on this day, because an account of the series is closed by then. */
export function isWhileClosed(db: Db, dueDate: string, row: UsedAccounts): boolean {
  const closedFrom = readClosings(db)(row);
  return closedFrom !== undefined && dueDate >= closedFrom;
}

/** Drops what fell due before `until` while an account of the series was closed. */
export const dropWhileClosed = (db: Db, row: SeriesRow, closedFrom: string, until: string) =>
  dropOpen(db, row, and(gte(occurrences.dueDate, closedFrom), lt(occurrences.dueDate, until)));

/**
 * Drops the days before today that would show again, now that nothing is due from another day or none.
 * `before` and `after` are what `readClosings` says then and now. What is still left out can wait.
 */
export function dropPassed(
  db: Db,
  row: SeriesRow,
  { before, after, on }: { before: string | undefined; after: string | undefined; on: string },
) {
  if (before) dropWhileClosed(db, row, before, after && after < on ? after : on);
}

/** For an account that has just been opened again. */
export function afterReopening(db: Db, accountId: string, closedAt: string, on: string) {
  const isUsed = or(eq(series.accountId, accountId), eq(series.toAccountId, accountId));
  const closedFrom = readClosings(db);
  const day = closingDay(closedAt);
  for (const row of db.select().from(series).where(isUsed).all()) {
    const after = closedFrom(row);
    dropPassed(db, row, { before: after && after < day ? after : day, after, on });
  }
}
