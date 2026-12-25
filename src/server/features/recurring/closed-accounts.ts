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

/** Drops what fell due before today while an account of the series was closed. */
export const dropWhileClosed = (db: Db, row: SeriesRow, closedFrom: string, on: string) =>
  dropOpen(db, row, and(gte(occurrences.dueDate, closedFrom), lt(occurrences.dueDate, on)));

/** For an account that is about to be open again. */
export function beforeReopening(db: Db, accountId: string, closedAt: string, on: string) {
  const isUsed = or(eq(series.accountId, accountId), eq(series.toAccountId, accountId));
  for (const row of db.select().from(series).where(isUsed).all()) {
    dropWhileClosed(db, row, closingDay(closedAt), on);
  }
}
