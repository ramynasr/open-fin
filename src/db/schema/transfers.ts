import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { currencies } from '../../shared/money.ts';
import { createdAt, id, timestamps } from './columns.ts';
import { transactions } from './transactions.ts';

const side = () =>
  text()
    .notNull()
    .references(() => transactions.id, { onDelete: 'cascade' });

/** Links the two sides of a move between the owner's accounts. Currencies may differ. */
export const transfers = sqliteTable('transfers', {
  id: id(),
  outTransactionId: side().unique(),
  inTransactionId: side().unique(),
  /** What both sides were worth when the first of them was deleted; null while neither is. */
  outAmount: integer(),
  inAmount: integer(),
  outCurrency: text({ enum: currencies }),
  inCurrency: text({ enum: currencies }),
  ...timestamps(),
});

/** Suggested pairs the owner turned down. */
export const transferRejections = sqliteTable(
  'transfer_rejections',
  { outTransactionId: side(), inTransactionId: side(), createdAt: createdAt() },
  (t) => [primaryKey({ columns: [t.outTransactionId, t.inTransactionId] })],
);
