import { and, asc, eq, gt, gte, isNull, lt, max, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  recurringOccurrences as occurrences,
  recurringMatchRejections as rejections,
  recurringSeries as series,
  settings,
} from '../../../db/schema/index.ts';
import { addDays, addMonths, daysInRange, isoDate } from '../../../shared/dates.ts';
import { occurrencesBetween, type Recurrence } from '../../../shared/recurrence.ts';
import { matchReach, monthsAhead } from '../../../shared/recurring.ts';
import { inIds } from '../../lib/in-ids.ts';

export type SeriesRow = typeof series.$inferSelect;

const horizonFrom = (on: string) => addMonths(on, monthsAhead);

const horizonKey = 'recurring.horizon';
/**
 * The day up to which every series has had its dates made, or null before the first time. What is
 * missing before it was left out or taken away on purpose, and must not be made again.
 */
function madeUntil(db: Db): string | null {
  const saved = db.select().from(settings).where(eq(settings.key, horizonKey)).get()?.value;
  return isoDate.safeParse(saved).data ?? null;
}

/** The last day for which dates have been made. */
export const readHorizon = (db: Db, on: string) => madeUntil(db) ?? horizonFrom(on);

/** When a series falls due, or null when what is stored about it cannot be read. */
export function recurrenceOf({ schedule, startDate, endDate }: SeriesRow): Recurrence | null {
  const isDate = (text: string) => isoDate.safeParse(text).success;
  if (!schedule || !isDate(startDate) || (endDate !== null && !isDate(endDate))) return null;
  return { schedule, startDate, endDate };
}

const isOnce = (row: SeriesRow) => row.schedule?.every === 'once';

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
 * in the history, until 13 months ahead. A bill that falls due only once has its day however long ago
 * that was. `dropMissed` comes after matching.
 */
export function generateFirst(db: Db, row: SeriesRow, on: string) {
  const recurrence = recurrenceOf(row);
  if (!recurrence) return;
  const from = isOnce(row) ? row.startDate : addMonths(on, -12);
  insert(db, row.id, occurrencesBetween(recurrence, { from, to: horizonFrom(on) }));
}

/**
 * Drops the past dates of a new series for which no payment was found, unless one can still come. A
 * series that is entered today with an old start does not begin with a list of old debts. A bill that
 * falls due only once is there because the owner wants to see it, however old it is.
 */
export function dropMissed(db: Db, row: SeriesRow, on: string) {
  if (isOnce(row)) return;
  const isMissed = lt(occurrences.dueDate, addDays(on, -matchReach));
  db.delete(occurrences)
    .where(and(eq(occurrences.seriesId, row.id), isPlain, isMissed))
    .run();
}

/**
 * Adds the dates that have come within 13 months since the last time, for every series, however long
 * ago that was. It starts after the day it got to then, and not after the last date of a series: one
 * that was dropped, moved or never wanted would come back. Safe to repeat, and on most days it only
 * reads.
 *
 * Whatever makes or changes a series calls this first, so that all of them have always got equally far.
 */
export function extendAll(db: Db, on: string) {
  const done = madeUntil(db);
  const to = horizonFrom(on);
  if (done !== null && done >= to) return;
  const rows = db
    .select({ row: series, last: max(occurrences.scheduledDate) })
    .from(series)
    .leftJoin(occurrences, eq(occurrences.seriesId, series.id))
    .groupBy(series.id)
    .all();
  const start = done === null ? on : addDays(done, 1);
  db.transaction((tx) => {
    for (const { row, last } of rows) {
      const recurrence = recurrenceOf(row);
      if (!recurrence) continue;
      const from = last !== null && last >= start ? addDays(last, 1) : start;
      insert(tx, row.id, occurrencesBetween(recurrence, { from, to }));
    }
    tx.insert(settings)
      .values({ key: horizonKey, value: to })
      .onConflictDoUpdate({ target: settings.key, set: { value: to } })
      .run();
  });
}

/**
 * Makes the open dates from today on follow a schedule that has changed. What is paid, dismissed or
 * changed by hand stays, and so does what is overdue. Dates that stay the same keep their record.
 *
 * A bill that falls due only once moves to its new day, also when either day has passed.
 */
export function regenerate(db: Db, row: SeriesRow, before: SeriesRow, on: string) {
  const recurrence = recurrenceOf(row);
  if (!recurrence) return;
  const reachable = addDays(on, -matchReach);
  const isMoved = isOnce(row) && isOnce(before);
  const dates = db
    .select({
      id: occurrences.id,
      date: occurrences.scheduledDate,
      isPlain: sql<number>`${isPlain}`,
    })
    .from(occurrences)
    .where(
      and(
        eq(occurrences.seriesId, row.id),
        isOnce(row) ? undefined : gte(occurrences.scheduledDate, reachable),
      ),
    )
    .orderBy(occurrences.scheduledDate)
    .all();
  const isReplaced = ({ date, isPlain }: (typeof dates)[number]) =>
    (isMoved || date >= on) && isPlain === 1;
  const kept = dates.filter((each) => !isReplaced(each)).map(({ date }) => date);
  const from = isOnce(row) ? row.startDate : reachable;
  const planned = occurrencesBetween(recurrence, { from, to: horizonFrom(on) });
  const wanted = withoutTaken(planned, kept).filter((date) => isOnce(row) || date >= on);

  const gone = dates.filter((each) => isReplaced(each) && !wanted.includes(each.date));
  const isGone = inIds(
    occurrences.id,
    gone.map(({ id }) => id),
  );
  keepingRefusals(db, row.id, () => {
    db.delete(occurrences).where(isGone).run();
    insert(db, row.id, wanted);
  });
}

/** Whether something falls due after the last day of its series. */
export const isAfterEnd = (dueDate: string, { endDate }: Pick<SeriesRow, 'endDate'>) =>
  endDate !== null && dueDate > endDate;

/**
 * Once a series is over, nothing is due after its last day, not even what was changed by hand. The day
 * something is due counts, and not the one it was scheduled for.
 */
export function dropAfterEnd(db: Db, { id, endDate }: SeriesRow) {
  if (endDate === null) return;
  const isAfter = and(eq(occurrences.status, 'open'), gt(occurrences.dueDate, endDate));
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
 * outlast the occurrence, so another one of the series takes over what was noted with it. When none is
 * left, one of those stays as dismissed.
 */
function keepingRefusals(db: Db, seriesId: string, change: () => void) {
  const isOwn = eq(occurrences.seriesId, seriesId);
  const refusals = () =>
    db
      .select({ transactionId: rejections.transactionId, occurrence: occurrences })
      .from(rejections)
      .innerJoin(occurrences, eq(occurrences.id, rejections.occurrenceId))
      .where(isOwn)
      .orderBy(asc(occurrences.scheduledDate))
      .all();
  const before = refusals();
  change();
  const left = new Set(refusals().map(({ transactionId }) => transactionId));
  const lost = before.filter(({ transactionId }) => !left.has(transactionId));
  const [first] = lost;
  if (!first) return;
  let heir = db.select().from(occurrences).where(isOwn).get();
  if (!heir) {
    heir = { ...first.occurrence, status: 'dismissed' };
    db.insert(occurrences).values(heir).run();
  }
  for (const { transactionId } of lost) {
    const values = { transactionId, occurrenceId: heir.id };
    db.insert(rejections).values(values).onConflictDoNothing().run();
  }
}
