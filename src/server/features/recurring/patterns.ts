import { addDays, addMonths, daysInRange } from '../../../shared/dates.ts';
import {
  occurrencesBetween,
  type Recurrence,
  type Schedule,
  weekdayOf,
} from '../../../shared/recurrence.ts';
import { matchReach } from '../../../shared/recurring.ts';

/*
 * Finds what repeats in the payments of one payee on one account in one direction. It would rather miss
 * something than propose nonsense:
 *
 * - It takes 3 payments, 4 when they are two or four weeks apart, and 6 when it is one week. What
 *   comes more often than once a week is never proposed.
 * - Of all payments and all dates together, 9 in 10 must belong to each other. A payment belongs to a
 *   date when it is no further off than the `slack` of its cadence, and half of that with fewer than 6.
 * - The amount must be steady: at most one in six is more than 10% and more than 1.00 off from the
 *   one before, which lets a new price through, and none with fewer than 6. An amount that changes each
 *   time, such as that of heating, is accepted from 6 payments on, at least four weeks apart, or two
 *   weeks for money in. Then the dates must be better: half the `slack` on average.
 * - It must still go on: nothing that was due more than 10 days ago is missing at the end.
 */

/** How many payments are too few to forgive anything. */
const few = 6;
const share = 0.9;

export interface Paid {
  date: string;
  amount: number;
}

export interface Pattern<Payment extends Paid> {
  schedule: Schedule;
  /** The first date of the schedule that was paid. */
  startDate: string;
  /** The last date of the schedule that was paid, which can be still to come. */
  paidUntil: string;
  /** The latest one if it is steady, otherwise the middle one. */
  amount: number;
  isSteady: boolean;
  /** Those it was found in, by date. */
  payments: Payment[];
}

interface Cadence {
  /** How many days there are between two dates, about. */
  days: number;
  slack: number;
  atLeast: number;
  /** What could explain these dates. The first of those that do it equally well is taken. */
  guesses: (dates: string[]) => Recurrence[];
}

const dayOf = (date: string) => Number(date.slice(8));
const unique = <T>(items: T[]) => [...new Set(items)];
/** The same few dates are looked at for every guess, and reading one takes longer than all the rest. */
const known = new Map<string, number>();
function dayNumber(date: string): number {
  let day = known.get(date);
  if (day === undefined) {
    day = daysInRange({ from: '2000-01-01', to: date });
    known.set(date, day);
  }
  return day;
}
const daysBetween = (from: string, to: string) => dayNumber(to) - dayNumber(from);
const middle = (sorted: number[]) => sorted[Math.floor(sorted.length / 2)] ?? 0;
const ascending = (a: number, b: number) => a - b;

/** The most common ones first, and of equally common ones the one that came first. */
function byFrequency<T>(items: T[]): T[] {
  const groups = Map.groupBy(items, (item) => item);
  return [...groups].sort(([, a], [, b]) => b.length - a.length).map(([item]) => item);
}

const from = (startDate: string, schedule: Schedule): Recurrence => ({
  schedule,
  startDate,
  endDate: null,
});

/** One for each day that the count of weeks could start from. */
const weekly =
  (interval: number) =>
  (dates: string[]): Recurrence[] => {
    const [first = ''] = dates;
    const phases = byFrequency(dates.map((date) => daysBetween(first, date) % (7 * interval)));
    return phases.map((phase) =>
      from(addDays(first, phase - 7 * interval), { every: 'week', interval }),
    );
  };

const firstOfMonth = (date: string, months: number) => `${addMonths(date, months).slice(0, 7)}-01`;

/**
 * By the day of the month. The bank can book on the other side of the end of a month, so what comes
 * every few months could have started in the month before or after the first payment.
 */
const monthly =
  (interval: number) =>
  (dates: string[]): Recurrence[] => {
    const [first = ''] = dates;
    const days = unique([...byFrequency(dates.map(dayOf)), 31]);
    const starts = interval === 1 ? [-1] : [0, -1, 1];
    return days.flatMap((day) =>
      starts.map((months) =>
        from(firstOfMonth(first, months), { every: 'month', interval, days: [day] }),
      ),
    );
  };

/** By weekday, such as the last Friday. Only for payments that never left that weekday. */
function monthlyByWeekday(dates: string[]): Recurrence[] {
  const [weekday, ...others] = unique(dates.map(weekdayOf));
  if (weekday === undefined || others.length > 0) return [];
  const start = firstOfMonth(dates[0] ?? '', -1);
  return ([1, 2, 3, 4, -1] as const).map((nth) =>
    from(start, { every: 'month', interval: 1, weekday, nths: [nth] }),
  );
}

function twiceMonthly(dates: string[]): Recurrence[] {
  const start = firstOfMonth(dates[0] ?? '', -1);
  const days = unique([...byFrequency(dates.map(dayOf)).slice(0, 6), 31]);
  return days.flatMap((one, index) =>
    days.slice(index + 1).map((other) =>
      from(start, {
        every: 'month',
        interval: 1,
        days: [one, other].sort(ascending),
      }),
    ),
  );
}

const yearly = (dates: string[]): Recurrence[] =>
  dates.map((date, index) =>
    from(addMonths(date, -12 * (index + 1)), { every: 'year', interval: 1 }),
  );

const cadences: Cadence[] = [
  { days: 7, slack: 1, atLeast: 6, guesses: weekly(1) },
  { days: 14, slack: 2, atLeast: 4, guesses: weekly(2) },
  { days: 15.2, slack: 3, atLeast: 4, guesses: twiceMonthly },
  {
    days: 30.4,
    slack: 4,
    atLeast: 3,
    guesses: (dates) => [...monthly(1)(dates), ...monthlyByWeekday(dates)],
  },
  { days: 28, slack: 2, atLeast: 4, guesses: weekly(4) },
  { days: 60.9, slack: 5, atLeast: 3, guesses: monthly(2) },
  { days: 91.3, slack: 6, atLeast: 3, guesses: monthly(3) },
  { days: 182.6, slack: 8, atLeast: 3, guesses: monthly(6) },
  { days: 365.2, slack: 10, atLeast: 3, guesses: yearly },
];

/** Whether so many payments and so many dates can belong to each other at all. */
const canBeAlike = (a: number, b: number) => Math.min(a, b) >= share * Math.max(a, b);

/** How well a schedule explains the dates, or null when it does not. */
function explain(recurrence: Recurrence, dates: string[], slack: number, today: string) {
  const [first = '', last = ''] = [dates[0], dates.at(-1)];
  const reach = dates.length < few ? Math.floor(slack / 2) : slack;
  const until = addDays(last, reach);
  const planned = occurrencesBetween(recurrence, { from: addDays(first, -reach), to: until });
  if (!canBeAlike(planned.length, dates.length)) return null;
  // Until today, so that what has stopped is noticed. Something is only late after some days.
  const lateSince = addDays(today, -matchReach - 1);
  const missed = occurrencesBetween(recurrence, { from: addDays(until, 1), to: lateSince });
  if (missed.length > 0) return null;

  const plannedDays = planned.map((date) => daysBetween(first, date));
  const paid = new Set<number>();
  let off = 0;
  let index = 0;
  for (const date of dates) {
    const day = daysBetween(first, date);
    const distance = (at: number) => Math.abs((plannedDays[at] ?? Infinity) - day);
    while (index + 1 < planned.length && distance(index + 1) <= distance(index)) index++;
    if (distance(index) > reach || paid.has(index)) continue;
    paid.add(index);
    off += distance(index);
  }
  if (paid.size < share * Math.max(planned.length, dates.length)) return null;
  const unexplained = planned.length + dates.length - 2 * paid.size;
  // They were added by date.
  const [firstPaid = 0] = paid;
  const paidUntil = planned[[...paid].at(-1) ?? 0] ?? last;
  return { unexplained, off: off / paid.size, startDate: planned[firstPaid] ?? first, paidUntil };
}

interface Fit extends Pick<Cadence, 'days' | 'slack'> {
  recurrence: Recurrence;
  paidUntil: string;
  /** How many dates were not paid, and payments that belong to none. */
  unexplained: number;
  /** How many days the payments are off on average. */
  off: number;
}

function findSchedule(dates: string[], today: string): Fit | undefined {
  const gaps = dates.slice(1).map((date, index) => daysBetween(dates[index] ?? date, date));
  const usual = middle(gaps.sort(ascending));
  const span = daysBetween(dates[0] ?? '', dates.at(-1) ?? '');
  let best: Fit | undefined;
  for (const { days, slack, atLeast, guesses } of cadences) {
    if (dates.length < atLeast || usual < 0.75 * days || usual > 1.3 * days) continue;
    // Most payments that only look regular are sorted out here, before anything is tried: there can
    // be one date more or fewer than this at either end.
    const steps = span / days;
    if (dates.length < share * (steps - 1) || share * dates.length > steps + 3) continue;
    for (const guess of guesses(dates)) {
      const found = explain(guess, dates, slack, today);
      if (!found) continue;
      const { startDate, ...fit } = found;
      const isBetter =
        !best ||
        fit.unexplained < best.unexplained ||
        (fit.unexplained === best.unexplained && fit.off < best.off);
      if (isBetter) best = { recurrence: { ...guess, startDate }, days, slack, ...fit };
    }
  }
  return best;
}

const isNear = (a: number, b: number) =>
  Math.abs(a - b) <= Math.max(100, 0.1 * Math.min(Math.abs(a), Math.abs(b)));

function isSteady(amounts: number[]): boolean {
  const jumps = amounts.filter((amount, index) => !isNear(amounts[index - 1] ?? amount, amount));
  return jumps.length <= (amounts.length < few ? 0 : amounts.length / 6);
}

/** Whether an amount that changes each time can still be that of one thing. */
function isOneThing(amounts: number[], { days, slack, off }: Fit): boolean {
  if (amounts.length < few || days < ((amounts[0] ?? 0) > 0 ? 14 : 28)) return false;
  const usual = Math.abs(middle([...amounts].sort(ascending)));
  const isUnlike = (amount: number) => Math.abs(amount) < usual / 5 || Math.abs(amount) > usual * 5;
  return off <= slack / 2 && !amounts.some(isUnlike);
}

function findIn<Payment extends Paid>(
  payments: Payment[],
  today: string,
  allowVariable: boolean,
): Pattern<Payment> | null {
  if (payments.length < 3) return null;
  const amounts = payments.map(({ amount }) => amount);
  const steady = isSteady(amounts);
  if (!steady && !allowVariable) return null;
  const found = findSchedule(
    payments.map(({ date }) => date),
    today,
  );
  if (!found || (!steady && !isOneThing(amounts, found))) return null;
  const { schedule, startDate } = found.recurrence;
  const amount = steady ? (amounts.at(-1) ?? 0) : middle(amounts.sort(ascending));
  const { paidUntil } = found;
  return { schedule, startDate, paidUntil, amount, isSteady: steady, payments };
}

/** Those with about the same amount together. Two bills of one payee are told apart by that. */
function byAmount<Payment extends Paid>(payments: Payment[]): Payment[][] {
  const groups: Payment[][] = [];
  let last: number | undefined;
  for (const payment of [...payments].sort((a, b) => a.amount - b.amount)) {
    if (last === undefined || !isNear(last, payment.amount)) groups.push([]);
    groups.at(-1)?.push(payment);
    last = payment.amount;
  }
  // The sort above mixed the dates.
  return groups.map((group) => group.sort((a, b) => (a.date < b.date ? -1 : 1)));
}

/** @param payments By date, all with the same payee, account and direction. */
export function findPatterns<Payment extends Paid>(
  payments: Payment[],
  today: string,
): Pattern<Payment>[] {
  const whole = findIn(payments, today, true);
  if (whole) return [whole];
  return byAmount(payments).flatMap((group) => {
    const found = findIn(group, today, false);
    if (found) return [found];
    // Something at a fixed price can be hidden among others that cost about the same.
    return [...Map.groupBy(group, ({ amount }) => amount).values()].flatMap(
      (same) => (same.length < group.length && findIn(same, today, false)) || [],
    );
  });
}
