import { and, eq } from 'drizzle-orm';
import { updateTransactions } from '../../server/lib/transactions.ts';
import { addPeriods, periodOf } from '../../shared/dates.ts';
import { categories, payees, plannedItems, planSettings, transactions } from '../schema/index.ts';
import type { SeedContext } from './index.ts';

/** What this household plans to spend. Dining is left out on purpose, for the reader to add. */
const planned = [
  { category: 'Groceries', target: 130_000, since: -3, rollover: true },
  { category: 'Coffee and treats', target: 20_000, since: -12 },
  { category: 'Clothes and shoes', name: 'New boots', target: 18_000, since: 0, once: true },
];

/** Comes and goes every month without a series, and is no everyday money. */
const marked: [string, string, 'income' | 'bill'][] = [
  ['Family Benefit', 'Benefits and credits', 'income'],
  ['Toasty Badger Gas Co-op', 'Heating', 'bill'],
];

/** A plan with something in each of its sections, together with the series and goals of the others. */
export function seedPlan({ db, today }: SeedContext) {
  const month = periodOf(today, 'month');
  planned.forEach(({ category, name, target, since, rollover, once }, position) => {
    const found = db.select().from(categories).where(eq(categories.name, category)).get();
    if (!found) throw new Error(`The demo data has no category called ${category}`);
    const startMonth = addPeriods(month, since);
    db.insert(plannedItems)
      .values({
        ...{ name, target, rollover, startMonth, position, categoryId: found.id },
        endMonth: once ? startMonth : null,
      })
      .run();
  });
  db.insert(planSettings)
    .values({ currency: 'CAD', otherSpendingMode: 'average', averageMonths: 6, bufferPercent: 10 })
    .run();
  for (const [payee, category, planSection] of marked) {
    const ids = db
      .select({ id: transactions.id })
      .from(transactions)
      .innerJoin(payees, eq(payees.id, transactions.payeeId))
      .innerJoin(categories, eq(categories.id, transactions.categoryId))
      .where(and(eq(payees.name, payee), eq(categories.name, category)))
      .all()
      .map(({ id }) => id);
    if (ids.length === 0) throw new Error(`The demo data has nothing from "${payee}"`);
    updateTransactions(db, ids, { planSection }, 'import');
  }
}
