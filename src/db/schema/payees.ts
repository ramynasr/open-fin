import { sql } from 'drizzle-orm';
import { index, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { categories } from './categories.ts';
import { id, timestamps } from './columns.ts';

export const payees = sqliteTable(
  'payees',
  {
    id: id(),
    name: text().notNull(),
    defaultCategoryId: text().references(() => categories.id),
    ...timestamps(),
  },
  () => [uniqueIndex('payees_name').on(sql`lower(name)`)],
);

/** Other spellings of a payee in bank text, such as names cut short. */
export const payeeAliases = sqliteTable(
  'payee_aliases',
  {
    id: id(),
    payeeId: text()
      .notNull()
      .references(() => payees.id, { onDelete: 'cascade' }),
    match: text({ enum: ['exact', 'starts_with', 'contains'] }).notNull(),
    pattern: text().notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('payee_aliases_pattern').on(t.match, t.pattern),
    index('payee_aliases_payee').on(t.payeeId),
  ],
);
