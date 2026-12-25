import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { addMonths, periodRange } from '../../shared/dates.ts';
import type { EntryKind } from '../../shared/goals.ts';
import { accounts, goalEntries, goals, transactions } from '../schema/index.ts';
import type { SeedContext } from './index.ts';

type NewGoal = Omit<typeof goals.$inferInsert, 'accountId' | 'currency'>;
type Put = [monthsAgo: number, amount: number, kind?: EntryKind];

/** Three invented goals in the savings account, which holds more than they set aside. */
export function seedGoals({ db, today }: SeedContext) {
  const account = db.select().from(accounts).where(eq(accounts.name, 'Rainy Day Savings')).get();
  if (!account) throw new Error('The base records come first');
  const accountId = account.id;
  const ago = (months: number) => addMonths(today, -months);

  function add(goal: NewGoal, puts: Put[]) {
    const { id: goalId } = db
      .insert(goals)
      .values({ ...goal, accountId })
      .returning()
      .get();
    for (const [months, amount, kind = 'contribute'] of puts) {
      const date = ago(months);
      // A transfer into savings that same month, if there was one.
      const deposit = db
        .select({ id: transactions.id, date: transactions.date })
        .from(transactions)
        .where(
          and(
            eq(transactions.accountId, accountId),
            gt(transactions.amount, 0),
            isNull(transactions.deletedAt),
          ),
        )
        .orderBy(desc(transactions.date))
        .all()
        .find((row) => row.date <= date && row.date >= periodRange(date.slice(0, 7)).from);
      const transactionId = kind === 'contribute' ? deposit?.id : null;
      db.insert(goalEntries).values({ goalId, accountId, date, amount, kind, transactionId }).run();
    }
  }

  add(
    {
      ...{ name: 'Cottage roof', targetAmount: 900_000, position: 0 },
      ...{ startDate: ago(5), targetDate: addMonths(today, 7), contributionMode: 'auto' },
      notes: 'New shingles before the snow.',
    },
    [
      [5, 180_000, 'opening'],
      [5, 60_000],
      [4, 60_000],
      [3, 60_000],
      [2, 60_000],
      [1, 60_000],
    ],
  );
  add(
    {
      ...{ name: 'Second-hand canoe', targetAmount: 180_000, position: 1, includeInPlan: false },
      ...{ startDate: ago(4), contributionMode: 'manual', monthlyAmount: 15_000 },
    },
    [
      [4, 15_000],
      [3, 15_000],
      [2, 40_000],
      [1, 10_000, 'withdraw_released'],
    ],
  );
  add(
    {
      ...{ name: 'Winter tires', targetAmount: 90_000, position: 2, status: 'completed' },
      ...{ startDate: ago(9), targetDate: ago(5), contributionMode: 'auto' },
      completedAt: `${ago(5)}T17:00:00.000Z`,
    },
    [
      [9, 30_000],
      [8, 30_000],
      [7, 30_000],
      [5, 86_500, 'withdraw_spent'],
      [5, 3_500, 'withdraw_released'],
    ],
  );
}
