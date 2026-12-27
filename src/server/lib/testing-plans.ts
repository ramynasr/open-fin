import { asc, eq, isNull } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import {
  accounts,
  goalEntries,
  goals,
  planMonths,
  plannedItemMonths,
  plannedItems,
  planSettings,
  recurringOccurrences,
  recurringSeries,
  refundRejections,
  expectedRefunds as refunds,
  transactions,
  transfers,
} from '../../db/schema/index.ts';
import { randomFor } from '../../db/seed/index.ts';
import { addDays, addPeriods, periodRange } from '../../shared/dates.ts';

/**
 * Adds what is kept about the records of `fillLedger`: series with the dates that these pay, goals that
 * pay for some of them, a plan and refunds. Many do not fit, as records are changed and deleted later: a
 * payment from another month, a purchase in the bin or in another currency, a credit that is no money in.
 * It is the same each time. `size` is how many series and how many tens of refunds there are.
 */
export function fillPlans(db: Db, size: number) {
  const random = randomFor('plans');
  const chance = (share: number) => random() < share;
  const below = (limit: number) => Math.floor(random() * limit);
  const pick = <T>(items: readonly T[]) => items[below(items.length)] as T;
  const add = <T>(items: T[], insert: (group: T[]) => { run: () => unknown }) => {
    for (let start = 0; start < items.length; start += 500) {
      insert(items.slice(start, start + 500)).run();
    }
  };

  const { id, amount, currency } = { ...transactions, currency: accounts.currency };
  const whole = db
    .select({ id, amount, currency, deletedAt: transactions.deletedAt })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(isNull(transactions.parentId))
    .orderBy(asc(id))
    .all();
  const credits = whole.filter((row) => row.amount > 0);
  const accountIds = ['everyday', 'card', 'savings', 'dollars', 'shared', 'side'];
  const months = Array.from({ length: 52 }, (_, index) => addPeriods('2023-01', index));

  db.transaction((tx) => {
    const kinds = ['bill', 'income', 'subscription', 'transfer'] as const;
    const series = Array.from({ length: size }, (_, nth) => ({
      ...{ id: `series-${nth}`, name: `Series ${nth}`, kind: kinds[nth % kinds.length] ?? 'bill' },
      amount: (nth % kinds.length === 1 ? 100 : -100) * (1 + below(300)),
      accountId: pick(accountIds),
      schedule: { every: 'month' as const, interval: 1, days: [1 + (nth % 28)] },
      ...{ startDate: '2023-01-01', excludeFromPlan: chance(0.1) },
      matchMode: pick(['any', 'exact', 'range'] as const),
    }));
    tx.insert(recurringSeries).values(series).run();
    const occurrences = series.flatMap(({ id: seriesId }, nth) =>
      months.map((month) => {
        const day = `${month}-${String(1 + (nth % 28)).padStart(2, '0')}`;
        const isPast = month <= '2026-05';
        return {
          ...{ id: `due-${nth}-${month}`, seriesId, scheduledDate: day },
          dueDate: chance(0.1) ? addDays(day, 5) : day,
          amount: chance(0.1) ? -100 * below(200) : null,
          status:
            isPast && chance(0.9) ? pick(['paid', 'paid', 'paid', 'dismissed'] as const) : 'open',
          excludeFromPlan: chance(0.1) ? chance(0.5) : null,
        } satisfies typeof recurringOccurrences.$inferInsert;
      }),
    );
    add(occurrences, (group) => tx.insert(recurringOccurrences).values(group));
    // Of any date, whatever day it was due. Two that take the same row leave one without a payment.
    for (const { id: recurringOccurrenceId, status } of occurrences) {
      if (status !== 'paid') continue;
      const paidBy = eq(transactions.id, pick(whole).id);
      tx.update(transactions).set({ recurringOccurrenceId }).where(paidBy).run();
    }

    const goal = (id: string, values: Partial<typeof goals.$inferInsert> = {}) => ({
      ...{ id, name: id, targetAmount: 900_000, startDate: '2023-01-01', monthlyAmount: 5_000 },
      ...{ contributionMode: 'manual' as const, position: below(9), ...values },
    });
    const allGoals = [
      ...[goal('trip'), goal('car', { targetDate: '2027-01-31', contributionMode: 'auto' })],
      ...[goal('usd', { currency: 'USD' }), goal('apart', { includeInPlan: false })],
    ];
    tx.insert(goals).values(allGoals).run();
    const links = tx.select().from(transfers).orderBy(asc(transfers.id)).all();
    const spent = whole.filter((row) => row.amount < 0);
    const entries = allGoals.flatMap(({ id: goalId }) =>
      months.slice(0, 42).flatMap((month, index) => {
        const { from } = periodRange(month);
        const entry = (nth: number, kind: (typeof goalEntries.$inferInsert)['kind']) => ({
          ...{ id: `entry-${goalId}-${index}-${nth}`, goalId, accountId: 'savings', kind },
          ...{ date: addDays(from, below(28)), amount: 100 * (1 + below(120)) },
        });
        const link = pick(links);
        const purchases = Array.from({ length: 4 }, (_, nth) => {
          // Some are bought by two goals, some are no spending at all.
          const { id: transactionId } = chance(0.1) ? pick(whole) : pick(spent.slice(index * 9));
          return { ...entry(nth, 'withdraw_spent'), transactionId };
        });
        return [
          ...purchases,
          entry(4, 'contribute'),
          {
            ...entry(5, 'contribute'),
            transactionId: chance(0.5) ? link.outTransactionId : link.inTransactionId,
          },
          ...(chance(0.3) ? [entry(6, 'withdraw_released')] : []),
        ];
      }),
    );
    add(entries, (group) => tx.insert(goalEntries).values(group));

    const item = (id: string, categoryId: string, startMonth: string, more = {}) => ({
      ...{ id, categoryId, startMonth, target: 100 * (100 + below(900)), ...more },
    });
    tx.insert(plannedItems)
      .values([
        item('item-food', 'food', '2024-03', { rollover: true, endMonth: '2025-08' }),
        item('item-food-on', 'food', '2025-09', { rollover: true, openingRollover: 2_500 }),
        item('item-coffee', 'coffee', '2023-01'),
        item('item-home', 'home', '2026-05', { endMonth: '2026-05' }),
        item('item-dollars', 'groceries', '2023-06', { currency: 'USD' }),
      ])
      .run();
    tx.insert(plannedItemMonths)
      .values([
        { plannedItemId: 'item-food-on', month: '2026-02', target: 70_000 },
        { plannedItemId: 'item-food-on', month: '2026-04', rolloverIn: 1_500 },
        { plannedItemId: 'item-coffee', month: '2026-03', released: true },
        { plannedItemId: 'item-coffee', month: '2026-04', skipped: true },
      ])
      .run();
    const average = { otherSpendingMode: 'average' as const, averageMonths: 7, bufferPercent: 10 };
    tx.insert(planSettings)
      .values([average, { ...average, currency: 'USD', averageMonths: 24 }])
      .run();
    tx.insert(planMonths).values({ month: '2026-03', customIncome: 400_000 }).run();

    const allRefunds = Array.from({ length: size * 10 }, (_, nth) => ({
      ...{ id: `refund-${nth}`, accountId: pick(accountIds), amount: 1000 * (1 + below(119)) },
      payeeId: chance(0.8) ? `payee-${below(40)}` : null,
      expectedDate: addDays('2023-01-01', below(1400)),
      categoryId: chance(0.5) ? 'groceries' : null,
      transactionId: chance(0.8) ? pick(chance(0.9) ? credits : whole).id : null,
    }));
    add(allRefunds, (group) => tx.insert(refunds).values(group));
    const rejections = allRefunds.slice(0, 200).map(({ id: refundId }) => {
      return { refundId, transactionId: pick(credits).id };
    });
    tx.insert(refundRejections).values(rejections).run();
  });
}
