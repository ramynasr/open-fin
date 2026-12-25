import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { ImportCounts } from '../../shared/imports.ts';
import { accounts } from './accounts.ts';
import { date, flag, id, json, timestamp, timestamps } from './columns.ts';

/** One file or one sync, from queued preview to commit and undo. */
export const importBatches = sqliteTable(
  'import_batches',
  {
    id: id(),
    source: text({ enum: ['file', 'folder', 'sync'] }).notNull(),
    /** Failed is one that waited when a backup was made, which has no text of its file. */
    status: text({ enum: ['preview', 'committed', 'undone', 'failed', 'discarded'] }).notNull(),
    /** Null when the rows go to several accounts. */
    accountId: text().references(() => accounts.id, { onDelete: 'cascade' }),
    /** All the accounts that the rows of a preview go to, so that the list need not read those. */
    accountIds: json<string[]>(),
    /** A built-in profile's id, or a row in `import_profiles`. */
    profile: text(),
    fileName: text(),
    fileHash: text(),
    firstDate: date(),
    lastDate: date(),
    counts: json<ImportCounts>(),
    /** Parsed rows and the choice made for each, while the batch waits to be committed. */
    preview: json<unknown>(),
    /** Earlier values of existing rows this batch filled in, so that undo can restore them. */
    changes: json<unknown>(),
    error: text(),
    committedAt: timestamp(),
    undoneAt: timestamp(),
    ...timestamps(),
  },
  (t) => [
    index('import_batches_status').on(t.status, t.createdAt),
    index('import_batches_file').on(t.fileHash),
  ],
);

/** A saved column mapping, or the owner's confirmation of a built-in profile. */
export const importProfiles = sqliteTable(
  'import_profiles',
  {
    id: id(),
    name: text().notNull(),
    builtInId: text().unique(),
    accountId: text().references(() => accounts.id, { onDelete: 'cascade' }),
    /** Hash of the header row this mapping fits. */
    headerHash: text(),
    mapping: json<unknown>(),
    /** What the owner has settled about files like this, with the accounts it is settled for. */
    answers: json<unknown>(),
    confirmed: flag(false),
    ...timestamps(),
  },
  (t) => [index('import_profiles_header').on(t.headerHash)],
);

/**
 * Rows removed for good, which an import must not bring back. A bank can report one more than once,
 * with other ids or another text, so there can be several for one row, all with its `rowId`.
 */
export const importTombstones = sqliteTable(
  'import_tombstones',
  {
    id: id(),
    accountId: text()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    /** The transaction that is gone. */
    rowId: text(),
    /** Which ids `externalId` belongs to, as in `transaction_external_ids`. */
    source: text(),
    externalId: text(),
    fingerprint: text(),
    ...timestamps(),
  },
  (t) => [
    index('import_tombstones_external_id').on(t.accountId, t.source, t.externalId),
    index('import_tombstones_fingerprint').on(t.accountId, t.fingerprint),
  ],
);
