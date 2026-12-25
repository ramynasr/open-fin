import { nameKey } from '../../shared/names.ts';
import type { TrackerKind } from '../../shared/trackers.ts';
import { categories, payees, tags, trackers } from '../schema/index.ts';
import type { SeedContext } from './index.ts';

type Demo = Partial<typeof trackers.$inferInsert> & {
  name: string;
  kind: TrackerKind;
  items: string[];
};

/** One of each kind, with and without a target. */
const demo: Demo[] = [
  {
    name: 'Eating out',
    kind: 'category',
    items: ['Dining', 'Coffee and treats'],
    monthlyTarget: 80_000,
  },
  { name: 'Groceries', kind: 'category', items: ['Groceries'], monthlyTarget: 130_000 },
  {
    name: 'Coffee stops',
    kind: 'payee',
    items: ['Dapper Marmot Cafe', 'Lopsided Teaspoon Coffee', 'Flannel Crumpet Cafe'],
    monthlyTarget: 12_000,
    averageMonths: 3,
  },
  { name: 'Getting around', kind: 'category', items: ['Getting around'], averageMonths: 12 },
  { name: 'Shared costs', kind: 'tag', items: ['Shared costs'] },
];

/** Demo trackers over the categories and payees of the base data. */
export function seedTrackers({ db }: SeedContext) {
  const tables = { category: categories, payee: payees, tag: tags };
  db.insert(trackers)
    .values(
      demo.map(({ items, ...tracker }, position) => {
        const table = tables[tracker.kind];
        const known = db.select({ id: table.id, nameKey: table.nameKey }).from(table).all();
        const itemIds = items.map((name) => {
          const found = known.find((record) => record.nameKey === nameKey(name));
          if (!found) throw new Error(`The demo data has no ${tracker.kind} called ${name}`);
          return found.id;
        });
        return { ...tracker, itemIds, position };
      }),
    )
    .run();
}
