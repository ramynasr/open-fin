import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import SqliteDatabase, { type RunResult } from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import { foldName, foldText } from '../shared/names.ts';
import * as schema from './schema/index.ts';

/** What queries need. The database and an open transaction are both a `Db`. */
export type Db = BaseSQLiteDatabase<'sync', RunResult, typeof schema>;
export type Database = Db & { $client: SqliteDatabase.Database };

const ownMigrations = fileURLToPath(new URL('../../drizzle', import.meta.url));

/** Opens a database file, or `:memory:`, and brings its tables up to date. */
export function openDatabase(path: string, migrationsFolder = ownMigrations): Database {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const client = new SqliteDatabase(path);
  try {
    client.pragma('busy_timeout = 5000');
    client.pragma('journal_mode = WAL');
    client.pragma('synchronous = NORMAL');
    // A migration that rebuilds a table drops the old one. With foreign keys on, that would also
    // delete every row that refers to it, and SQLite ignores the switch inside a migration.
    client.pragma('foreign_keys = OFF');
    const db = drizzle({ client, schema, casing: 'snake_case' });
    migrate(db, { migrationsFolder });
    const broken = client.pragma('foreign_key_check') as { table: string; parent: string }[];
    if (broken[0]) {
      const { table, parent } = broken[0];
      throw new Error(
        `${broken.length} rows, first in ${table}, refer to missing rows in ${parent}`,
      );
    }
    client.pragma('foreign_keys = ON');
    // For searches: `fold(column)` compares with `foldText(text)`.
    client.function('fold', { deterministic: true }, (text) =>
      text === null ? null : foldText(String(text)),
    );
    // For names that are taken: `fold_name(column)` compares with `foldName(name)`.
    client.function('fold_name', { deterministic: true }, (name) =>
      name === null ? null : foldName(String(name)),
    );
    return db;
  } catch (cause) {
    client.close();
    throw new Error(`Cannot open the database ${path}: ${(cause as Error).message}`, { cause });
  }
}

/** Closing also folds the side files (`-wal`, `-shm`) back into the main one. */
export function closeDatabase(db: Database) {
  db.$client.close();
}
