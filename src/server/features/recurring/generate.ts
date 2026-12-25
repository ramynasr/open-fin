import { and, eq, gt, gte, isNull, lt, max, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  recurringOccurrences as occurrences,
  recurringMatchRejections as rejections,
  recurringSeries as series,
} from '../../../db/schema/index.ts';
import { addDays, addMonths, daysInRange } from '../../../shared/dates.ts';
import { occurrencesBetween } from '../../../shared/recurrence.ts';
import { matchReach, monthsAhead } from '../../../shared/recurring.ts';
import { inIds } from '../../lib/in-ids.ts';

export type SeriesRow = typeof series.$inferSelect;

const horizon = (on: string) => addMonths(on, monthsAhead);

/** Nothing about it was changed by hand, so it can be made again from the series. */
const isPlain = and(
  eq(occurrences.status, 'open'),
  eq(occurrences.dueDate, occurrences.scheduledDate),
  isNull(occurrences.amount),
  isNull(occurrences.excludeFromPlan),
  isNull(occurrences.notes),
);

function insert(db: Db, seriesId: string, dates: string[]) {
  if (dates.length === 0) return;
  db.insert(occurrences)
    .values(dates.map((date) => ({ seriesId, scheduledDate: date, dueDate: date })))
    .onConflictDoNothing()
    .run();
}

/**
 * The first occurrences of a new series: from a year back, so that what was paid already can be found
 * in the history, until 13 months ahead. `dropMissed` comes after matching.
 */
export const generateFirst = (db: Db, row: SeriesRow, on: string) =>
  insert(db, row.id, occurrencesBetween(row, { from: addMonths(on, -12), to: horizon(on) }));

/**
 * Drops the past dates of a new series for which no payment was found, unless one can still come. A
 * series that is entered today with an old start does not begin with a list of old debts. A bill that
 * falls due only once is there because the owner wants to see it, however old it is.
 */
export function dropMissed(db: Db, row: SeriesRow, on: string) {
  if (row.schedule.every === 'once') return;
  const isMissed = lt(occurrences.dueDate, addDays(on, -matchReach));
  db.delete(occurrences)
    .where(and(eq(occurrences.seriesId, row.id), isPlain, isMissed))
    .run();
}

/**
 * Adds the dates that have come within 13 months since the last time, for every series. It starts
 * after the last date a series has, so most days it only reads. Once a day, and safe to repeat.
 */
export function extendAll(db: Db, on: string) {
  const rows = db
    .select({ row: series, last: max(occurrences.scheduledDate) })
    .from(series)
    .leftJoin(occurrences, eq(occurrences.seriesId, series.id))
    .groupBy(series.id)
    .all();
  db.transaction((tx) => {
    for (const { row, last } of rows) {
      const from = last ? addDays(last, 1) : on;
      insert(tx, row.id, occurrencesBetween(row, { from, to: horizon(on) }));
    }
  });
}

/**
 * Makes the open dates from today on follow a schedule that has changed. What is paid, dismissed or
 * changed by hand stays, and so does what is overdue. Dates that stay the same keep their record.
 */
export function regenerate(db: Db, row: SeriesRow, on: string) {
  const isOwn = eq(occurrences.seriesId, row.id);
  const reachable = addDays(on, -matchReach);
  const dates = db
    .select({
      id: occurrences.id,
      date: occurrences.scheduledDate,
      isPlain: sql<number>`${isPlain}`,
    })
    .from(occurrences)
    .where(and(isOwn, gte(occurrences.scheduledDate, reachable)))
    .orderBy(occurrences.scheduledDate)
    .all();
  const isOpenAhead = ({ date, isPlain }: (typeof dates)[number]) => date >= on && isPlain === 1;
  const kept = dates.filter((each) => !isOpenAhead(each)).map(({ date }) => date);
  const planned = occurrencesBetween(row, { from: reachable, to: horizon(on) });
  const wanted = withoutTaken(planned, kept).filter((date) => date >= on);

  const gone = dates.filter((each) => isOpenAhead(each) && !wanted.includes(each.date));
  const isGone = inIds(
    occurrences.id,
    gone.map(({ id }) => id),
  );
  keepingRefusals(db, row.id, () => {
    db.delete(occurrences).where(isGone).run();
    insert(db, row.id, wanted);
  });
}

/** Once a series is over, nothing after its last day is due, not even what was changed by hand. */
export function dropAfterEnd(db: Db, { id, endDate }: SeriesRow) {
  if (endDate === null) return;
  const isAfter = and(eq(occurrences.status, 'open'), gt(occurrences.scheduledDate, endDate));
  keepingRefusals(db, id, () => {
    db.delete(occurrences)
      .where(and(eq(occurrences.seriesId, id), isAfter))
      .run();
  });
}

/**
 * The dates of a schedule, less those that a kept occurrence already stands for: when a rent moves
 * from the 1st to the 5th after January was paid on the 1st, there is no second one on 5 January. It
 * stands for the nearest date, if that is no further off than a payment may be, and closer than the
 * middle between two dates.
 */
export function withoutTaken(planned: string[], kept: string[]): string[] {
  const between = (a: string, b: string) =>
    a <= b ? daysInRange({ from: a, to: b }) - 1 : daysInRange({ from: b, to: a }) - 1;
  const gaps = planned.slice(1).map((date, index) => between(planned[index] ?? date, date));
  const reach = Math.min(matchReach, ...gaps.map((gap) => Math.floor(gap / 2)));
  const free = new Set(planned);
  for (const date of kept) {
    let nearest: string | undefined;
    for (const each of free) {
      if (between(each, date) > reach) continue;
      if (nearest === undefined || between(each, date) < between(nearest, date)) nearest = each;
    }
    if (nearest !== undefined) free.delete(nearest);
  }
  return [...free];
}

/**
 * Payments that the owner took away from an occurrence are refused by the whole series. That must
 * outlast the occurrence, so another one of the series takes over what was noted with it.
 */
function keepingRefusals(db: Db, seriesId: string, change: () => void) {
  const refusals = () =>
    db
      .select({ transactionId: rejections.transactionId })
      .from(rejections)
      .innerJoin(occurrences, eq(occurrences.id, rejections.occurrenceId))
      .where(eq(occurrences.seriesId, seriesId))
      .all()
      .map(({ transactionId }) => transactionId);
  const before = refusals();
  change();
  if (before.length === 0) return;
  const after = refusals();
  const heir = db.select().from(occurrences).where(eq(occurrences.seriesId, seriesId)).get();
  for (const transactionId of before.filter((id) => !after.includes(id))) {
    if (heir) db.insert(rejections).values({ transactionId, occurrenceId: heir.id }).run();
  }
}
