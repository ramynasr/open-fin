import { index, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { accounts } from './accounts.ts';
import { categories } from './categories.ts';
import { createdAt, date, id, money, timestamps } from './columns.ts';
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
    /**
     * Not used. Whether it was received follows from its credit, which can be deleted and restored; see
     * `src/server/features/refunds/read.ts`.
     */
    status: text({ enum: ['expected', 'received'] })
      .notNull()
      .default('expected'),
    /** The credit that settled it. It is remembered while that is deleted. */
    transactionId: text().references(() => transactions.id, { onDelete: 'set null' }),
    notes: text(),
    ...timestamps(),
  },
  (t) => [index('expected_refunds_date').on(t.status, t.expectedDate)],
);

/** Credits the owner unlinked from a refund, which are not suggested for it again. */
export const refundRejections = sqliteTable(
  'refund_rejections',
  {
    refundId: text()
      .notNull()
      .references(() => expectedRefunds.id, { onDelete: 'cascade' }),
    transactionId: text()
      .notNull()
      .references(() => transactions.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.refundId, t.transactionId] })],
);
