import { closeSync, openSync, readSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import SqliteDatabase, { type Database as Client } from 'better-sqlite3';
import { and, count, isNull, max, min } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { closeDatabase, openDatabase } from '../../../db/client.ts';
import { accounts, transactions } from '../../../db/schema/index.ts';
import type { CheckedBackup } from '../../../shared/data.ts';
import { fail } from '../../lib/errors.ts';
import { markAsNew } from '../../lib/live-db.ts';
import { repairInherited } from '../imports/repair.ts';

const migrations = readMigrationFiles({
  migrationsFolder: fileURLToPath(new URL('../../../../drizzle', import.meta.url)),
});

const refuse = (code: string, message: string): never => fail(422, message, { code });
const notOurs = () => refuse('not_a_backup', 'This database is not one of Open Fin');
const damaged = () =>
  refuse('damaged_backup', 'The database in this backup is damaged, so it was not restored');

/** How the file begins, which tells a bare database from an archive. */
export function kindOf(file: string): 'database' | 'archive' | null {
  const start = Buffer.alloc(16);
  const opened = openSync(file, 'r');
  try {
    readSync(opened, start, 0, start.length, 0);
  } finally {
    closeSync(opened);
  }
  if (start.toString('latin1') === 'SQLite format 3\0') return 'database';
  return start[0] === 0x1f && start[1] === 0x8b ? 'archive' : null;
}

/**
 * Checks that a file holds a sound database of this app, and brings it up to date. The file is a
 * private copy: this writes to it, and leaves it closed and ready to take over.
 */
export function prepareDatabase(
  file: string,
): Omit<CheckedBackup, 'id' | 'createdAt' | 'files' | 'missingFiles'> {
  const applied = inspect(file);
  let db: ReturnType<typeof openDatabase>;
  try {
    db = openDatabase(file);
  } catch (error) {
    console.error('A backup could not be brought up to date:', error);
    return refuse('damaged_backup', 'The records in this backup could not be brought up to date');
  }
  try {
    const { date, deletedAt, parentId } = transactions;
    const live = db.select({ count: count(), from: min(date), to: max(date) }).from(transactions);
    const found = live.where(and(isNull(deletedAt), isNull(parentId))).get();
    markAsNew(db);
    repairInherited(db);
    db.$client.pragma('journal_mode = DELETE');
    return {
      accounts: db.select({ count: count() }).from(accounts).get()?.count ?? 0,
      transactions: found?.count ?? 0,
      from: found?.from ?? null,
      to: found?.to ?? null,
      isUpgraded: applied < migrations.length,
    };
  } finally {
    closeDatabase(db);
  }
}

/** Refuses what is not a sound database of this app. Gives how many migrations it has had. */
function inspect(file: string): number {
  let client: Client | undefined;
  try {
    client = new SqliteDatabase(file);
    // What is in the file is not trusted yet, and must not run anything.
    client.pragma('trusted_schema = OFF');
    if (client.pragma('integrity_check', { simple: true }) !== 'ok') damaged();
    const applied = appliedMigrations(client);
    if (!hasSameSchema(client, applied)) notOurs();
    if ((client.pragma('foreign_key_check') as unknown[]).length > 0) damaged();
    return applied;
  } catch (error) {
    if (error instanceof SqliteDatabase.SqliteError) return damaged();
    throw error;
  } finally {
    client?.close();
  }
}

function appliedMigrations(client: Client): number {
  const table = client
    .prepare(`select 1 from sqlite_master where type = 'table' and name = '__drizzle_migrations'`)
    .get();
  if (!table) return notOurs();
  const had = client
    .prepare('select created_at from __drizzle_migrations order by created_at')
    .pluck()
    .all()
    .map(Number);
  const isShared = migrations
    .slice(0, had.length)
    .every(({ folderMillis }, index) => folderMillis === had[index]);
  if (had.length === 0 || !isShared) return notOurs();
  if (had.length > migrations.length) {
    return refuse(
      'newer_backup',
      'This backup is from a newer version of Open Fin. Update Open Fin, then try again.',
    );
  }
  return had.length;
}

/**
 * Whether it has the very tables, indexes and triggers that this app makes, and nothing else. A
 * trigger or view from elsewhere would run with every change to the records.
 */
function hasSameSchema(client: Client, applied: number): boolean {
  const own = new SqliteDatabase(':memory:');
  try {
    for (const { sql } of migrations.slice(0, applied)) for (const part of sql) own.exec(part);
    const expected = schemaOf(own);
    const found = schemaOf(client);
    return (
      found.length === expected.length && found.every((item, index) => item === expected[index])
    );
  } finally {
    own.close();
  }
}

/**
 * Without spaces and quotation marks, which versions of SQLite may write differently. The tables of
 * SQLite and of the migrations are left out by their SQL and not by their name alone, which a trigger
 * can have as well.
 */
const schemaOf = (client: Client) =>
  client
    .prepare(
      `select type || ' ' || name || ' ' || coalesce(sql, '') from sqlite_master
       where not (
         (name = '__drizzle_migrations' or name like 'sqlite\\_%' escape '\\')
         and (sql is null or sql like 'create table %')
       )`,
    )
    .pluck()
    .all()
    .map((item) =>
      String(item)
        .replaceAll(/[\s"`[\]]/g, '')
        .toLowerCase(),
    )
    .sort();
