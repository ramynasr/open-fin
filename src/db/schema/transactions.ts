import {
  type AnySQLiteColumn,
  index,
  primaryKey,
  sqliteTable,
  text,
} from 'drizzle-orm/sqlite-core';
import {
  type ExclusionField,
  type ManualField,
  transactionFlags,
  transactionStatuses,
} from '../../shared/lists.ts';
import { accounts } from './accounts.ts';
import { categories } from './categories.ts';
import { createdAt, date, flag, id, json, money, timestamp, timestamps } from './columns.ts';
import { importBatches } from './imports.ts';
import { payees } from './payees.ts';
import { recurringOccurrences } from './recurring.ts';
import { tags } from './tags.ts';

/**
 * One movement on one account. A split keeps this row as the parent, with the bank's amount, and
 * adds one row per part with `parentId` set. The parts add up to the parent. A part has its own
 * amount, category, notes, tags and exclusions; account, date, payee, status, reviewed and flag
 * are the parent's. Triggers in the first migration copy the parent's account and date to its parts,
 * so that deleting an account never takes the parts of a split that has moved to another one, and
 * `ledgerLines` finds both by an index. It reads the others from the parent.
 *
 * Write through src/server/lib/transactions.ts, which keeps the rules that the columns cannot.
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
    /** Null is uncategorised, and always so on the parent of a split. */
    categoryId: text().references(() => categories.id),
    categorySource: text({ enum: ['manual', 'rule', 'import'] }),
    /** What the owner set by hand. Rules and imports leave these alone. */
    manualFields: json<ManualField[]>().notNull().default([]),
    notes: text(),
    status: text({ enum: transactionStatuses }).notNull().default('cleared'),
    /**
     * The day a transaction that was pending cleared, for balances. It stays when the status goes
     * back to pending. Null if it was never seen pending.
     */
    clearedAt: date(),
    reviewed: flag(false),
    flag: text({ enum: transactionFlags }),
    excludeFromPlan: flag(false),
    excludeFromReports: flag(false),
    /** Exclusions that came with a transfer category, and go when the category does. */
    derivedExclusions: json<ExclusionField[]>().notNull().default([]),
    /**
     * Counts in the plan's bills or income although no recurring occurrence claims it. A part of a
     * split without its own value takes the parent's.
     */
    planSection: text({ enum: ['income', 'bill'] }),
    recurringOccurrenceId: text().references((): AnySQLiteColumn => recurringOccurrences.id, {
      onDelete: 'set null',
    }),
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
    index('transactions_fingerprint').on(t.accountId, t.fingerprint),
    index('transactions_import_batch').on(t.importBatchId),
    index('transactions_occurrence').on(t.recurringOccurrenceId),
  ],
);

/**
 * The ids banks and providers know a transaction by. It can have several: one from a file, one
 * from a sync, and a new one when a pending row posts. `accountId` is the account the id was
 * reported for, and stays when the owner moves the transaction, so an import still finds it.
 */
export const transactionExternalIds = sqliteTable(
  'transaction_external_ids',
  {
    accountId: text()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    /** `file` for ids in bank files, otherwise the sync provider's name. */
    source: text().notNull(),
    externalId: text().notNull(),
    transactionId: text()
      .notNull()
      .references(() => transactions.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.source, t.externalId] }),
    index('transaction_external_ids_transaction').on(t.transactionId),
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
