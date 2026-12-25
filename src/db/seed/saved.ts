import { inArray } from 'drizzle-orm';
import { createSavedReport } from '../../server/features/reports/saved.ts';
import { createSavedFilter } from '../../server/features/transactions/saved.ts';
import { categories } from '../schema/index.ts';
import type { SeedContext } from './index.ts';

const eatingOut = ['Dining', 'Coffee and treats'];

/** A report and a filter that this household comes back to. Their dates are rules, so they move along. */
export function seedSaved({ db }: SeedContext) {
  const found = db.select().from(categories).where(inArray(categories.name, eatingOut)).all();
  const categoryIds = eatingOut.map((name) => {
    const category = found.find((one) => one.name === name);
    if (!category) throw new Error(`The demo data has no category called ${name}`);
    return category.id;
  });
  createSavedReport(db, {
    name: 'Eating out, month by month',
    pinned: true,
    config: {
      ...{ type: 'spending', by: 'payee', level: 1, bucket: 'month', refunds: 'net' },
      view: 'matrix',
      filter: { categoryIds, dates: { kind: 'recent', count: 6, unit: 'month' } },
    },
  });
  createSavedFilter(db, {
    name: 'Larger purchases',
    filter: {
      ...{ kinds: ['expense'], direction: 'out', minAmount: 20_000 },
      dates: { kind: 'recent', count: 3, unit: 'month' },
    },
  });
}
