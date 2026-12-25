import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { accounts } from './accounts.ts';
import { categories } from './categories.ts';
import { date, id, money, timestamps } from './columns.ts';
import { payees } from './payees.ts';
import { transactions } from './transactions.ts';

export const expectedRefunds = sqliteTable(
  'expected_refunds',
  {
    id: id(),
    payeeId: text().references(() => payees.id),
    accountId: text()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    categoryId: text().references(() => categories.id),
    amount: money().notNull(),
    expectedDate: date().notNull(),
    /** Overdue is not stored: it is expected with a date in the past. */
    status: text({ enum: ['expected', 'received'] })
      .notNull()
      .default('expected'),
    /** The credit that settled it. */
    transactionId: text().references(() => transactions.id, { onDelete: 'set null' }),
    notes: text(),
    ...timestamps(),
  },
  (t) => [index('expected_refunds_date').on(t.status, t.expectedDate)],
);
