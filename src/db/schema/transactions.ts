import { sql } from 'drizzle-orm';
import {
  type AnySQLiteColumn,
  index,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import { accounts } from './accounts.ts';
import { categories } from './categories.ts';
import { date, flag, id, money, timestamp, timestamps } from './columns.ts';
import { importBatches } from './imports.ts';
import { payees } from './payees.ts';
import { recurringOccurrences } from './recurring.ts';
import { tags } from './tags.ts';

export const transactionStatuses = ['pending', 'cleared'] as const;
export const transactionFlags = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'] as const;

/**
 * One movement on one account. A split keeps this row as the parent, with the bank's amount, and
 * adds one row per part with `parentId` set. The parts add up to the parent. A part has its own
 * amount, category, notes, tags and exclusions; account, date, payee, status, reviewed and flag
 * are the parent's, and `ledgerLines` reads them from there.
 */
export const transactions = sqliteTable(
  'transactions',
  {
    id: id(),
    parentId: text().references((): AnySQLiteColumn => transactions.id, { onDelete: 'cascade' }),
    accountId: text()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    date: date().notNull(),
    amount: money().notNull(),
    payeeId: text().references(() => payees.id),
    /** The bank's text, never edited. */
    originalDescription: text(),
    checkNumber: text(),
    /** Null is uncategorised. */
    categoryId: text().references(() => categories.id),
    /** Who chose the category. Rules leave `manual` alone. */
    categorySource: text({ enum: ['manual', 'rule', 'import'] }),
    notes: text(),
    status: text({ enum: transactionStatuses }).notNull().default('cleared'),
    reviewed: flag(false),
    flag: text({ enum: transactionFlags }),
    excludeFromPlan: flag(false),
    excludeFromReports: flag(false),
    /** Counts in the plan's bills or income although no recurring occurrence claims it. */
    planSection: text({ enum: ['income', 'bill'] }),
    recurringOccurrenceId: text().references((): AnySQLiteColumn => recurringOccurrences.id, {
      onDelete: 'set null',
    }),
    /** The bank's or provider's own id, unique within the account. */
    externalId: text(),
    /** Hash that recognises the same row in a file without ids. */
    fingerprint: text(),
    /** Null on rows entered by hand. */
    importBatchId: text().references((): AnySQLiteColumn => importBatches.id, {
      onDelete: 'set null',
    }),
    deletedAt: timestamp(),
    ...timestamps(),
  },
  (t) => [
    index('transactions_account_date').on(t.accountId, t.date),
    index('transactions_date').on(t.date),
    index('transactions_category').on(t.categoryId, t.date),
    index('transactions_payee').on(t.payeeId, t.date),
    index('transactions_parent').on(t.parentId),
    uniqueIndex('transactions_external_id')
      .on(t.accountId, t.externalId)
      .where(sql`external_id is not null`),
    index('transactions_fingerprint').on(t.accountId, t.fingerprint),
    index('transactions_import_batch').on(t.importBatchId),
    index('transactions_occurrence').on(t.recurringOccurrenceId),
  ],
);

export const transactionTags = sqliteTable(
  'transaction_tags',
  {
    transactionId: text()
      .notNull()
      .references(() => transactions.id, { onDelete: 'cascade' }),
    tagId: text()
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.transactionId, t.tagId] }),
    index('transaction_tags_tag').on(t.tagId),
  ],
);
