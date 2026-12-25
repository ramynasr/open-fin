import { addDays, type DateRange, daysInRange } from './dates.ts';
import { type Currency, currencies } from './money.ts';

/*
 * What accounts will hold, day by day, from what is known to come. Pure: the caller says what today
 * is, what each account holds at the end of today, and which events are still to come. It does not
 * look at where an event comes from, so a new kind of event needs no change here.
 *
 * - The first day of the range is today, and a balance is the one at the end of its day.
 * - An event from before the range has not happened yet, so it counts as today's (`isLate`).
 *   Whatever is in the balance already must not be given.
 * - An event of an account that is not given, or after the range, does not count.
 * - Each currency has a projection of its own. Nothing is ever added up across them.
 */

/** The least that is needed of an event. Whoever makes it adds what the page shows of it. */
export interface ProjectionEvent {
  accountId: string;
  date: string;
  /** Minor units, below zero for money out. */
  amount: number;
}

export interface ProjectionAccount {
  id: string;
  currency: Currency;
  /** At the end of today, below zero for what is owed. */
  balance: number;
  /** The balance it should not go under: zero, or a credit limit below zero. Null for none. */
  floor: number | null;
}

export interface DayBalance {
  date: string;
  balance: number;
}

/** An event as it counts. */
export type ProjectedEvent<E extends ProjectionEvent> = E & {
  /** The day it counts on: its date, or today when that has passed. */
  day: string;
  isLate: boolean;
  /** What all accounts of the projection hold after it. */
  balance: number;
};

export interface AccountProjection {
  id: string;
  opening: number;
  closing: number;
  lowest: DayBalance;
  /** The first day that ends under the floor, and with how much. */
  shortfall: DayBalance | null;
}

export interface CurrencyProjection<E extends ProjectionEvent> {
  currency: Currency;
  /** What the accounts hold together, before any event. */
  opening: number;
  closing: number;
  lowest: DayBalance;
  /** One for each day of the range. */
  days: DayBalance[];
  /** In the order they count: late ones first, then by date, and else as they were given. */
  events: ProjectedEvent<E>[];
  /** In the order they were given. */
  accounts: AccountProjection[];
}

/** The day with the least, and the first of them when there are several. */
export function lowestPoint(days: readonly DayBalance[]): DayBalance {
  const [first, ...rest] = days;
  if (!first) throw new RangeError('A projection has at least one day');
  return rest.reduce((lowest, day) => (day.balance < lowest.balance ? day : lowest), first);
}

/** The balance at the end of each day, from one before the first of them and what changes on each. */
function runDays(dates: string[], opening: number, changes: Map<string, number>): DayBalance[] {
  let balance = opening;
  return dates.map((date) => {
    balance += changes.get(date) ?? 0;
    return { date, balance };
  });
}

function changesByDay(events: readonly { day: string; amount: number }[]): Map<string, number> {
  const changes = new Map<string, number>();
  for (const { day, amount } of events) changes.set(day, (changes.get(day) ?? 0) + amount);
  return changes;
}

/** One projection for each currency among the accounts, the default currency first. */
export function project<E extends ProjectionEvent>(
  range: DateRange,
  accounts: readonly ProjectionAccount[],
  events: readonly E[],
): CurrencyProjection<E>[] {
  const { from, to } = range;
  const dates = Array.from({ length: daysInRange(range) }, (_, index) => addDays(from, index));
  return currencies.flatMap((currency): CurrencyProjection<E>[] => {
    const own = accounts.filter((account) => account.currency === currency);
    if (own.length === 0) return [];
    const ids = new Set(own.map(({ id }) => id));
    const opening = own.reduce((sum, { balance }) => sum + balance, 0);

    let balance = opening;
    const counted = events
      .filter(({ accountId, date }) => ids.has(accountId) && date <= to)
      // Late ones have the earlier dates, so they come first by themselves.
      .toSorted((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
      .map((event): ProjectedEvent<E> => {
        balance += event.amount;
        const isLate = event.date < from;
        return { ...event, day: isLate ? from : event.date, isLate, balance };
      });

    const days = runDays(dates, opening, changesByDay(counted));
    const byAccount = Map.groupBy(counted, ({ accountId }) => accountId);
    return [
      {
        ...{ currency, opening, closing: balance, lowest: lowestPoint(days), days },
        events: counted,
        accounts: own.map(({ id, balance, floor }) => {
          const each = runDays(dates, balance, changesByDay(byAccount.get(id) ?? []));
          return {
            ...{ id, opening: balance, closing: each.at(-1)?.balance ?? balance },
            lowest: lowestPoint(each),
            shortfall: (floor !== null && each.find((day) => day.balance < floor)) || null,
          };
        }),
      },
    ];
  });
}
