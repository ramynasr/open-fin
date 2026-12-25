import { and, desc, eq } from 'drizzle-orm';
import { createSeries } from '../../server/features/recurring/series.ts';
import { addDays, addMonths, periodOf, periodRange } from '../../shared/dates.ts';
import type { Schedule } from '../../shared/recurrence.ts';
import type { SeriesCreate } from '../../shared/recurring.ts';
import { accounts, categories, payees, transactions } from '../schema/index.ts';
import type { SeedContext } from './index.ts';

const monthly = (...days: number[]): Schedule => ({ every: 'month', interval: 1, days });

/** The payee and category of transactions that seed/base.ts makes, and what the household calls it. */
const known: [string, string, Pick<SeriesCreate, 'kind' | 'schedule' | 'matchMode'>, string?][] = [
  ['Brick Parsnip Rentals', 'Rent', { kind: 'bill', schedule: monthly(1) }, 'Rent'],
  ['Tiny Walrus Child Care', 'Child care', { kind: 'bill', schedule: monthly(3) }],
  ['Tin Parsnip Internet', 'Internet', { kind: 'bill', schedule: monthly(5) }],
  ['Loonwave Mobile', 'Mobile', { kind: 'bill', schedule: monthly(7) }],
  ['Humble Parsnip Hydro', 'Power', { kind: 'bill', schedule: monthly(12), matchMode: 'any' }],
  [
    'Sensible Walrus Insurance',
    'Home insurance',
    { kind: 'bill', schedule: monthly(16) },
    'Home insurance',
  ],
  [
    'Sensible Walrus Insurance',
    'Car insurance',
    { kind: 'bill', schedule: monthly(16) },
    'Car insurance',
  ],
  ['Lantern Streaming', 'Streaming', { kind: 'subscription', schedule: monthly(8) }],
  ['Iron Radish Gym', 'Exercise', { kind: 'subscription', schedule: monthly(15) }],
  [
    'Drifting Parsnip Web Hosting',
    'Games and apps',
    { kind: 'subscription', schedule: monthly(17) },
  ],
  ['Paper Canoe Clinic', 'Pay', { kind: 'income', schedule: monthly(15, 28) }],
  [
    'Quiet Trombone Design Studio',
    'Pay',
    { kind: 'income', schedule: { every: 'week', interval: 2 } },
  ],
];

/**
 * What the demo household knows will come. Some things that repeat are left out on purpose, for the
 * app to find: heating, music, cloud storage, a donation and the family benefit.
 */
export function seedRecurring({ db, today }: SeedContext) {
  const firstOfMonth = periodRange(periodOf(today, 'month')).from;
  /** The latest transaction with this payee and category, which says what to expect next. */
  const latest = (payee: string, category: string) => {
    const row = db
      .select({ transaction: transactions })
      .from(transactions)
      .innerJoin(payees, eq(payees.id, transactions.payeeId))
      .innerJoin(categories, eq(categories.id, transactions.categoryId))
      .where(and(eq(payees.name, payee), eq(categories.name, category)))
      .orderBy(desc(transactions.date))
      .get();
    if (!row) throw new Error(`The demo data has nothing from "${payee}"`);
    return row.transaction;
  };

  for (const [payeeName, category, details, name] of known) {
    const { date, amount, accountId, categoryId } = latest(payeeName, category);
    // Two weeks are counted from a day it was paid, and months from any day in them.
    const startDate =
      details.schedule.every === 'week' ? addDays(date, -350) : addMonths(firstOfMonth, -12);
    createSeries(
      db,
      { ...details, name, payeeName, amount, accountId, categoryId, startDate },
      today,
    );
  }

  const accountId = (name: string) => {
    const row = db.select().from(accounts).where(eq(accounts.name, name)).get();
    if (!row) throw new Error(`The demo data has no account "${name}"`);
    return row.id;
  };
  createSeries(
    db,
    {
      name: 'Car loan payment',
      kind: 'transfer',
      payeeName: 'Car Loan',
      amount: -46_500,
      accountId: accountId('Bills Chequing'),
      toAccountId: accountId('Car Loan'),
      schedule: monthly(22),
      startDate: addMonths(firstOfMonth, -12),
    },
    today,
  );
  // Nobody has paid this one yet, so there is always something overdue.
  const missed = addDays(today, -6);
  createSeries(
    db,
    {
      kind: 'bill',
      payeeName: 'Careful Loon Window Cleaning',
      amount: -9_000,
      accountId: accountId('Everyday Chequing'),
      schedule: { every: 'month', interval: 3, days: [Number(missed.slice(8))] },
      startDate: missed,
    },
    today,
  );
}
