import { and, asc, desc, eq, gte, lt, lte } from 'drizzle-orm';
import { addPeriods, periodOf, periodRange } from '../../shared/dates.ts';
import type { EntryKind } from '../../shared/goals.ts';
import { accounts, goalEntries, goals, transactions } from '../schema/index.ts';
import type { SeedContext } from './index.ts';

type NewGoal = Omit<typeof goals.$inferInsert, 'accountId' | 'currency' | 'startDate' | 'position'>;

/** The two transfers into savings that `base.ts` makes every month. */
const [smaller, larger] = [25_000, 30_000];

/**
 * Invented goals in the savings account, one for each way a goal can stand. Every contribution is the
 * whole of one transfer into the account, on the day it arrives, and no transfer is used twice.
 */
export function seedGoals({ db, today }: SeedContext) {
  const account = db.select().from(accounts).where(eq(accounts.name, 'Rainy Day Savings')).get();
  if (!account) throw new Error('The base records come first');
  const accountId = account.id;
  /** The first and the last day of a month, counted from this one. */
  const monthAt = (offset: number) => periodRange(addPeriods(periodOf(today, 'month'), offset));
  let position = 0;

  /** It starts on the first day of a month. */
  function add(startsIn: number, goal: NewGoal) {
    const startDate = monthAt(startsIn).from;
    const { id: goalId } = db
      .insert(goals)
      .values({ ...goal, accountId, startDate, position: position++ })
      .returning()
      .get();
    const enter = (entry: Omit<typeof goalEntries.$inferInsert, 'goalId' | 'accountId'>) =>
      db
        .insert(goalEntries)
        .values({ ...entry, goalId, accountId })
        .run();
    return {
      open: (amount: number) => enter({ kind: 'opening', date: startDate, amount }),
      /** Sets the transfer of this amount aside in each of these months. */
      put(amount: number, ...months: number[]) {
        for (const month of months) {
          const { id: transactionId, date } = readTransfer(amount, month);
          enter({ kind: 'contribute', date, amount, transactionId });
        }
      },
      /** The same with the latest one before today. */
      putLatest(amount: number) {
        const { id: transactionId, date } = readLatest(amount);
        enter({ kind: 'contribute', date, amount, transactionId });
      },
      take: (kind: EntryKind, month: number, amount: number) =>
        enter({ kind, date: monthAt(month).from, amount }),
    };
  }

  function readTransfer(amount: number, month: number) {
    const { from, to } = monthAt(month);
    const { date } = transactions;
    const found = db
      .select()
      .from(transactions)
      .where(
        and(
          ...[eq(transactions.accountId, accountId), eq(transactions.amount, amount)],
          ...[gte(date, from), lte(date, to)],
        ),
      )
      .orderBy(asc(date))
      .get();
    return found ?? fail(`No transfer of ${amount} in ${from.slice(0, 7)}`);
  }

  function readLatest(amount: number) {
    const { accountId: account, amount: moved, date } = transactions;
    const found = db
      .select()
      .from(transactions)
      .where(and(eq(account, accountId), eq(moved, amount), lt(date, today)))
      .orderBy(desc(date))
      .get();
    return found ?? fail(`No transfer of ${amount} before ${today}`);
  }

  const auto = (endsIn: number) => ({
    ...{ targetDate: monthAt(endsIn).to, contributionMode: 'auto' as const },
  });
  /** The day it was completed, around noon wherever the reader is in Canada. */
  const completedAt = (month: number) => `${monthAt(month).from}T17:00:00.000Z`;

  // On track: 3,900.00 over thirteen months, and each of them had its 300.00.
  const roof = add(-5, {
    ...{ name: 'Cottage roof', targetAmount: 570_000, ...auto(7) },
    notes: 'New shingles before the snow.',
  });
  roof.open(180_000);
  roof.put(larger, -5, -4, -3, -2, -1);

  // Behind: 250.00 a month over nine months, but nothing in the last two, and some taken back.
  const canoe = add(-4, {
    ...{ name: 'Second-hand canoe', targetAmount: 225_000, ...auto(4), includeInPlan: false },
  });
  canoe.put(smaller, -4, -3);
  canoe.take('withdraw_released', -1, 10_000);

  // Ahead: the owner's own 120.00 a month would do, and more went in.
  const table = add(-2, {
    ...{ name: 'Kitchen table', targetAmount: 120_000, targetDate: monthAt(7).to },
    ...{ contributionMode: 'manual', monthlyAmount: 12_000 },
  });
  table.open(smaller);
  table.put(smaller, -2);

  // Reached with the latest transfer, which gives the notice about it, and not spent yet.
  const tent = add(-7, { name: 'Tent for four', targetAmount: 85_000, ...auto(2) });
  tent.put(larger, -7, -6);
  tent.putLatest(smaller);

  // Without a day to have it by, there is nothing to be late for.
  const piano = add(-5, {
    ...{ name: 'Piano, one day', targetAmount: 300_000 },
    ...{ contributionMode: 'manual', monthlyAmount: smaller },
  });
  piano.put(smaller, -5);

  const tires = add(-11, {
    ...{ name: 'Winter tires', targetAmount: 90_000, ...auto(-8) },
    ...{ status: 'completed', completedAt: completedAt(-7) },
  });
  tires.put(larger, -11, -10, -9);
  tires.take('withdraw_spent', -8, 86_500);
  tires.take('withdraw_released', -8, 3_500);

  const festival = add(-9, {
    ...{ name: 'Festival weekend', targetAmount: 50_000, ...auto(-7) },
    ...{ status: 'archived', completedAt: completedAt(-6) },
  });
  festival.put(smaller, -9, -8);
  festival.take('withdraw_spent', -7, 50_000);
}

function fail(message: string): never {
  throw new Error(message);
}
