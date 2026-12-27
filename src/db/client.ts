import { chmodSync, closeSync, existsSync, mkdirSync, openSync, statSync } from 'node:fs';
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

const ownerOnly = 0o600;

/**
 * Lets nobody but the owner of the files read them, also when they were made with wider access. The
 * database holds everything, and the access to banks as plain text.
 */
export function keepPrivate(files: string[]) {
  for (const file of files) {
    if (!existsSync(file) || (statSync(file).mode & 0o777) === ownerOnly) continue;
    try {
      chmodSync(file, ownerOnly);
    } catch {
      // Such as a file of another user, or a disk that knows no access rights.
      console.warn(`Other users of this machine may be able to read ${file}`);
    }
  }
}

/** Opens a database file, or `:memory:`, and brings its tables up to date. */
export function openDatabase(path: string, migrationsFolder = ownMigrations): Database {
  const isFile = path !== ':memory:';
  if (isFile) {
    mkdirSync(dirname(path), { recursive: true });
    if (!existsSync(path)) closeSync(openSync(path, 'a', ownerOnly));
  }
  return configure(new SqliteDatabase(path), path, migrationsFolder);
}

/** A private copy of an already migrated in-memory database, with its own connection settings. */
export function openMemoryCopy(template: Buffer): Database {
  return configure(new SqliteDatabase(template), ':memory:', null);
}

function configure(
  client: SqliteDatabase.Database,
  path: string,
  migrationsFolder: string | null,
): Database {
  try {
    client.pragma('busy_timeout = 5000');
    client.pragma('journal_mode = WAL');
    if (path !== ':memory:') keepPrivate([path, `${path}-wal`, `${path}-shm`]);
    // Overwrites what is deleted or replaced, which would otherwise stay readable in the file. It
    // lasts for one connection only, so it cannot be left to the code that deletes something.
    client.pragma('secure_delete = ON');
    client.pragma('synchronous = NORMAL');
    // A migration that rebuilds a table drops the old one. With foreign keys on, that would also
    // delete every row that refers to it, and SQLite ignores the switch inside a migration.
    client.pragma('foreign_keys = OFF');
    const db = drizzle({ client, schema, casing: 'snake_case' });
    if (migrationsFolder !== null) migrate(db, { migrationsFolder });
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
