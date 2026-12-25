import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { id, json, timestamps } from './columns.ts';
import { transactions } from './transactions.ts';

export const attachments = sqliteTable(
  'attachments',
  {
    id: id(),
    transactionId: text()
      .notNull()
      .references(() => transactions.id, { onDelete: 'cascade' }),
    fileName: text().notNull(),
    mimeType: text().notNull(),
    size: integer().notNull(),
    /** Name of the stored file, which is not the name it was uploaded under. */
    storageKey: text().notNull().unique(),
    ...timestamps(),
  },
  (t) => [index('attachments_transaction').on(t.transactionId)],
);

/** App-wide choices. Keys are `<feature>.<name>`. */
export const settings = sqliteTable('settings', {
  key: text().primaryKey(),
  value: json<unknown>().notNull(),
  ...timestamps(),
});
