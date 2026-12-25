import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { accounts } from './accounts.ts';
import { flag, id, json, timestamp, timestamps } from './columns.ts';
import { importBatches } from './imports.ts';

export const syncConnections = sqliteTable('sync_connections', {
  id: id(),
  provider: text().notNull(),
  name: text().notNull(),
  /** The provider's access secret. Never logged and never sent to the web app. */
  secret: text(),
  /** What the provider needs to carry on from the last sync, such as a cursor. */
  state: json<Record<string, unknown>>(),
  status: text({ enum: ['active', 'needs_relink', 'paused'] })
    .notNull()
    .default('active'),
  lastError: text(),
  lastSyncedAt: timestamp(),
  ...timestamps(),
});

const connectionId = () =>
  text()
    .notNull()
    .references(() => syncConnections.id, { onDelete: 'cascade' });

export const syncAccountLinks = sqliteTable(
  'sync_account_links',
  {
    id: id(),
    connectionId: connectionId(),
    remoteId: text().notNull(),
    remoteName: text().notNull(),
    institution: text(),
    /** As the provider reports it, which may be a currency Open Fin does not support. */
    currency: text(),
    /** Null until the owner maps it to an account. */
    accountId: text().references(() => accounts.id, { onDelete: 'set null' }),
    /** Some institutions report what is owed as a positive balance. */
    invertBalance: flag(false),
    lastSyncedAt: timestamp(),
    ...timestamps(),
  },
  (t) => [uniqueIndex('sync_account_links_remote').on(t.connectionId, t.remoteId)],
);

export const syncRuns = sqliteTable(
  'sync_runs',
  {
    id: id(),
    connectionId: connectionId(),
    trigger: text({ enum: ['manual', 'daily'] }).notNull(),
    status: text({ enum: ['running', 'succeeded', 'partial', 'failed'] }).notNull(),
    startedAt: timestamp().notNull(),
    finishedAt: timestamp(),
    /** Requests spent, counted against the provider's daily budget. */
    requests: integer().notNull().default(0),
    importBatchId: text().references(() => importBatches.id, { onDelete: 'set null' }),
    errors: json<{ code: string; message: string; remoteId?: string }[]>().notNull().default([]),
  },
  (t) => [index('sync_runs_started').on(t.connectionId, t.startedAt)],
);
