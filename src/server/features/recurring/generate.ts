import { and, asc, eq, gt, gte, isNull, lt, max, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  recurringOccurrences as occurrences,
  recurringMatchRejections as rejections,
  recurringSeries as series,
  settings,
} from '../../../db/schema/index.ts';
import { addDays, addMonths, isoDate } from '../../../shared/dates.ts';
import { occurrencesBetween, type Recurrence } from '../../../shared/recurrence.ts';
import { matchReach, monthsAhead } from '../../../shared/recurring.ts';
import { inIds } from '../../lib/in-ids.ts';
import { daysApart } from './matching.ts';

export type SeriesRow = typeof series.$inferSelect;

const horizonFrom = (on: string) => addMonths(on, monthsAhead);

const horizonKey = 'recurring.horizon';
/**
 * The day up to which every series has had its dates made, or null before the first time. What is
 * missing before it was left out or taken away on purpose, and must not be made again.
 */
function madeUntil(db: Db): string | null {
  const row = db
    // As text, because reading damaged JSON would fail.
    .select({ value: sql<string>`${settings.value}` })
    .from(settings)
    .where(eq(settings.key, horizonKey))
    .get();
  try {
    return isoDate.safeParse(JSON.parse(row?.value ?? 'null')).data ?? null;
  } catch {
    return null;
  }
}

/** The last day for which dates have been made. */
export const readHorizon = (db: Db, on: string) => madeUntil(db) ?? horizonFrom(on);

/** When a series falls due, or null when what is stored about it cannot be read. */
export function recurrenceOf({ schedule, startDate, endDate }: SeriesRow): Recurrence | null {
  const isDate = (text: string) => isoDate.safeParse(text).success;
  if (!schedule || !isDate(startDate) || (endDate !== null && !isDate(endDate))) return null;
  return { schedule, startDate, endDate };
}

export const isOnce = (row: Pick<SeriesRow, 'schedule'>) => row.schedule?.every === 'once';

/** Nothing about it was changed by hand, so it can be made again from the series. */
const isPlain = and(
  eq(occurrences.status, 'open'),
  eq(occurrences.dueDate, occurrences.scheduledDate),
  isNull(occurrences.amount),
  isNull(occurrences.excludeFromPlan),
  isNull(occurrences.notes),
);

/** So many rows go into one statement, which takes only so many values. */
const groupSize = 500;

/** Call it inside a database transaction, so that all of them are added or none. */
function insert(db: Db, seriesId: string, dates: string[]) {
  const rows = dates.map((date) => ({ seriesId, scheduledDate: date, dueDate: date }));
  for (let start = 0; start < rows.length; start += groupSize) {
    db.insert(occurrences)
      .values(rows.slice(start, start + groupSize))
      .onConflictDoNothing()
      .run();
  }
}

/**
 * The first occurrences of a new series: from a year back, so that what was paid already can be found
 * in the history, as far as every other series has got. That is 13 months ahead, or more after the clock
 * was wrong. A bill that falls due only once has its day however far off that is. `dropMissed` comes
 * after matching.
 */
export function generateFirst(db: Db, row: SeriesRow, on: string) {
  const recurrence = recurrenceOf(row);
  if (!recurrence) return;
  const range = { from: addMonths(on, -12), to: readHorizon(db, on) };
  insert(db, row.id, isOnce(row) ? [row.startDate] : occurrencesBetween(recurrence, range));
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
  // One that stood for a date just after the last day already must not get that date as well.
  const near = db
    .select({ seriesId: occurrences.seriesId, date: occurrences.scheduledDate })
    .from(occurrences)
    .where(gte(occurrences.scheduledDate, addDays(start, -2 * matchReach)))
    .orderBy(occurrences.scheduledDate)
    .all();
  const standing = Map.groupBy(near, ({ seriesId }) => seriesId);
  db.transaction((tx) => {
    for (const { row, last } of rows) {
      const recurrence = recurrenceOf(row);
      if (!recurrence) continue;
      const from = done === null && last !== null && last >= start ? addDays(last, 1) : start;
      const planned = occurrencesBetween(recurrence, { from: addDays(from, -2 * matchReach), to });
      const kept = (standing.get(row.id) ?? []).map(({ date }) => date);
      insert(
        tx,
        row.id,
        withoutTaken(planned, kept).filter((date) => date >= from),
      );
    }
    tx.insert(settings)
      .values({ key: horizonKey, value: to })
      .onConflictDoUpdate({ target: settings.key, set: { value: to } })
      .run();
  });
}

/**
 * Makes the open dates from today on follow a schedule that has changed. What is paid, dismissed or
 * changed by hand stays, and so does what is overdue. Dates that stay the same keep their record. For a
 * bill that falls due only once there is `changeOnce`.
 */
export function regenerate(db: Db, row: SeriesRow, on: string) {
  const recurrence = recurrenceOf(row);
  if (!recurrence) return;
  const reachable = addDays(on, -matchReach);
  const dates = db
    .select({
      id: occurrences.id,
      date: occurrences.scheduledDate,
      isPlain: sql<number>`${isPlain}`,
    })
    .from(occurrences)
    .where(and(eq(occurrences.seriesId, row.id), gte(occurrences.scheduledDate, reachable)))
    .orderBy(occurrences.scheduledDate)
    .all();
  const isReplaced = ({ date, isPlain }: (typeof dates)[number]) => date >= on && isPlain === 1;
  const kept = dates.filter((each) => !isReplaced(each)).map(({ date }) => date);
  const planned = occurrencesBetween(recurrence, { from: reachable, to: readHorizon(db, on) });
  const wanted = withoutTaken(planned, kept).filter((date) => date >= on);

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

/**
 * Makes the only date of a bill that falls due once follow a change of the bill. Its `scheduledDate` is
 * always the `startDate` of the bill, which is how it is found.
 *
 * It takes the new day, and a new amount or exclusion takes the place of its own. Its notes stay. One
 * that is paid keeps its day and is paid still. One that is dismissed moves and stays dismissed, unless
 * only the end of the bill had dismissed it.
 *
 * When the bill used to repeat, one of its dates near the new day becomes that only date. What else is
 * paid, dismissed or overdue stays as history, and everything that was still to come goes.
 */
export function changeOnce(db: Db, row: SeriesRow, before: SeriesRow, on: string) {
  const { id: seriesId, startDate } = row;
  if (!recurrenceOf(row)) return;
  const all = db
    .select()
    .from(occurrences)
    .where(eq(occurrences.seriesId, seriesId))
    .orderBy(asc(occurrences.scheduledDate))
    .all();
  const wasOnce = isOnce(before);
  const scheduledOn = (date: string) => all.find(({ scheduledDate }) => scheduledDate === date);
  const nearest = () =>
    all
      .filter(({ scheduledDate }) => daysApart(scheduledDate, startDate) <= matchReach)
      .sort((a, b) => daysApart(a.scheduledDate, startDate) - daysApart(b.scheduledDate, startDate))
      .at(0);
  const former = wasOnce
    ? (scheduledOn(before.startDate) ?? (all.length === 1 ? all[0] : undefined))
    : nearest();
  // Something of the time when it repeated can be on that day already.
  const only = scheduledOn(startDate) ?? former;

  const gone = all.filter(
    (each) =>
      each !== only && each.status === 'open' && (wasOnce ? each === former : each.dueDate >= on),
  );
  keepingRefusals(db, seriesId, () => {
    const ids = gone.map(({ id }) => id);
    db.delete(occurrences).where(inIds(occurrences.id, ids)).run();
    if (!only) return insert(db, seriesId, [startDate]);
    const isMoved = only.scheduledDate !== startDate && only.status !== 'paid';
    const dueDate = isMoved ? startDate : only.dueDate;
    const isBack =
      only.status === 'dismissed' && isAfterEnd(only.dueDate, before) && !isAfterEnd(dueDate, row);
    db.update(occurrences)
      .set({
        scheduledDate: startDate,
        dueDate,
        ...(isBack && { status: 'open' }),
        ...(row.amount !== before.amount && { amount: null, amountIsKept: false }),
        ...(row.excludeFromPlan !== before.excludeFromPlan && { excludeFromPlan: null }),
      })
      .where(eq(occurrences.id, only.id))
      .run();
  });
}

/** Whether something falls due after the last day of its series. */
export const isAfterEnd = (dueDate: string, { endDate }: Pick<SeriesRow, 'endDate'>) =>
  endDate !== null && dueDate > endDate;

/** Whether it cannot be open any more: the schedule had it after the end, and nobody moved it. */
export const isOver = (
  { dueDate, scheduledDate }: Pick<typeof occurrences.$inferSelect, 'dueDate' | 'scheduledDate'>,
  row: Pick<SeriesRow, 'endDate'>,
) => isAfterEnd(dueDate, row) && isAfterEnd(scheduledDate, row);

/**
 * Once a series is over, nothing is due after its last day, not even what was changed by hand. The day
 * something is due counts, and not the one it was scheduled for.
 */
export function dropAfterEnd(db: Db, row: SeriesRow) {
  if (row.endDate !== null) dropOpen(db, row, gt(occurrences.dueDate, row.endDate));
}

/** Drops open dates for good, also those changed by hand. The only date of a bill is dismissed. */
export function dropOpen(db: Db, row: SeriesRow, which: SQL | undefined) {
  const isOpen = and(eq(occurrences.seriesId, row.id), eq(occurrences.status, 'open'), which);
  if (isOnce(row)) db.update(occurrences).set({ status: 'dismissed' }).where(isOpen).run();
  else keepingRefusals(db, row.id, () => db.delete(occurrences).where(isOpen).run());
}

/**
 * The dates of a schedule, less those that a kept occurrence already stands for: when a rent moves
 * from the 1st to the 5th after January was paid on the 1st, there is no second one on 5 January. It
 * stands for the nearest date, if that is no further off than a payment may be, and closer than the
 * middle between two dates.
 */
export function withoutTaken(planned: string[], kept: string[]): string[] {
  const gaps = planned.slice(1).map((date, index) => daysApart(planned[index] ?? date, date));
  const reach = Math.min(matchReach, ...gaps.map((gap) => Math.floor(gap / 2)));
  const free = new Set(planned);
  for (const date of kept) {
    let nearest: string | undefined;
    for (const each of free) {
      if (daysApart(each, date) > reach) continue;
      if (nearest === undefined || daysApart(each, date) < daysApart(nearest, date)) nearest = each;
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
