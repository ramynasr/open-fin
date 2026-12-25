import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
} from 'node:fs';
import { join } from 'node:path';
import SqliteDatabase from 'better-sqlite3';
import { eq, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { attachments, transactions } from '../../../db/schema/index.ts';
import { listReplaced } from '../data/files.ts';

/**
 * The files are in a folder beside the database. Each is named after the SHA-256 of its contents, so
 * it never changes, and the records that a restore replaced can share it with those in use. The
 * storage key of an attachment is that name, a dot, and the id of the attachment.
 */
const filesFolder = (databasePath: string) => `${databasePath}.files`;

export const storageKey = (content: string, id: string) => `${content}.${id}`;

/** The name of the file. Null for a key that this app did not make, which never becomes a path. */
export const contentOf = (key: string): string | null =>
  /^([0-9a-f]{64})\.[0-9a-f-]{36}$/.exec(key)?.[1] ?? null;

/** The database file, or null for one in memory, which has no place for files. */
function pathOf(db: Db): string | null {
  const { file } = db.get<{ file: string }>(sql`pragma database_list`);
  return file ? realpathSync(file) : null;
}

/** Where the contents of an attachment are, or null when they are not there. */
export function findFile(databasePath: string, key: string): string | null {
  const content = contentOf(key);
  const file = content && join(filesFolder(databasePath), content);
  return file && existsSync(file) ? file : null;
}

/** Moves a finished file to its place. Files with the same contents are one. */
export function placeFile(databasePath: string, file: string, content: string) {
  const folder = filesFolder(databasePath);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  renameSync(file, join(folder, content));
}

const keysIn = (db: Db): string[] =>
  db
    .select({ key: attachments.storageKey })
    .from(attachments)
    .all()
    .map(({ key }) => key);

const contentsOf = (keys: string[]) => new Set(keys.flatMap((key) => contentOf(key) ?? []));

/** The contents of what is attached to the transactions that an import added. */
export const contentsOfBatch = (db: Db, batchId: string) =>
  contentsOf(
    db
      .select({ key: attachments.storageKey })
      .from(attachments)
      .innerJoin(transactions, eq(transactions.id, attachments.transactionId))
      .where(eq(transactions.importBatchId, batchId))
      .all()
      .map(({ key }) => key),
  );

/** The contents that a database file which is not in use refers to. */
export function contentsIn(databaseFile: string): Set<string> {
  const client = new SqliteDatabase(databaseFile, { readonly: true });
  try {
    const keys = client.prepare('select storage_key from attachments').pluck().all();
    return contentsOf(keys.map(String));
  } finally {
    client.close();
  }
}

/** What these records or any replaced ones need. It fails when one of those cannot be read. */
function contentsInUse(db: Db, databasePath: string): Set<string> {
  const all = contentsOf(keysIn(db));
  for (const { file } of listReplaced(databasePath)) {
    for (const content of contentsIn(file)) all.add(content);
  }
  return all;
}

/**
 * Deletes the files of attachments that are gone for good, unless other records still have them. The
 * write lock keeps another copy of the app from adding the same file meanwhile.
 */
export function deleteUnused(db: Db, contents: Iterable<string>) {
  const path = pathOf(db);
  const gone = [...contents];
  if (!path || gone.length === 0) return;
  withLock(db, (tx) => {
    const inUse = contentsInUse(tx, path);
    for (const content of gone) {
      if (inUse.has(content)) continue;
      const file = join(filesFolder(path), content);
      for (const name of [file, file + unusedEnding]) rmSync(name, { force: true });
    }
  });
}

const unusedEnding = '.unused';
const daysKept = 30;

/**
 * Deletes files that no records refer to, but only thirty days after it first found them so. Until
 * then they have another name, and get their own back when records that need them are there again.
 * An owner who puts another database file in place by hand would otherwise lose every file at once.
 */
export function cleanUp(db: Db) {
  const path = pathOf(db);
  if (!path || !existsSync(filesFolder(path))) return;
  keepPrivate(filesFolder(path));
  withLock(db, (tx) => {
    const inUse = contentsInUse(tx, path);
    const now = Date.now();
    for (const name of readdirSync(filesFolder(path))) {
      const [, content, ending] = /^([0-9a-f]{64})(\.unused)?$/.exec(name) ?? [];
      if (!content) continue;
      const file = join(filesFolder(path), content);
      if (inUse.has(content)) {
        if (ending) renameSync(file + unusedEnding, file);
      } else if (!ending) {
        renameSync(file, file + unusedEnding);
        utimesSync(file + unusedEnding, now / 1000, now / 1000);
      } else if (now - statSync(file + unusedEnding).mtimeMs > daysKept * 86_400_000) {
        rmSync(file + unusedEnding);
      }
    }
  });
}

/** Only the owner's own account can read the files, also those that were copied here by hand. */
function keepPrivate(folder: string) {
  const allow = (path: string, mode: number) => {
    if ((statSync(path).mode & 0o777) !== mode) chmodSync(path, mode);
  };
  try {
    allow(folder, 0o700);
    for (const { name, parentPath } of readdirSync(folder, { withFileTypes: true }).filter(
      (entry) => entry.isFile(),
    )) {
      allow(join(parentPath, name), 0o600);
    }
  } catch (error) {
    console.warn(
      `Other accounts on this machine may be able to read the files in ${folder}: ${(error as Error).message}`,
    );
  }
}

/** Whatever goes wrong with a file must not make the change it belongs to look as if it had failed. */
function withLock(db: Db, work: (tx: Db) => void) {
  try {
    db.transaction(work, { behavior: 'immediate' });
  } catch (error) {
    console.error('Attached files that are not needed could not be deleted:', error);
  }
}

/**
 * Gives the files that a copy of the database refers to a second name in `folder`, so that they stay
 * for as long as the copy does. Those that came with a backup are there already.
 */
export function gatherFiles(databasePath: string, copy: string, folder: string): string[] {
  const contents = [...contentsIn(copy)].sort();
  if (contents.length > 0) mkdirSync(folder, { recursive: true, mode: 0o700 });
  return contents.filter((content) => {
    const own = join(folder, content);
    if (existsSync(own)) return true;
    const kept = join(filesFolder(databasePath), content);
    const file = [kept, kept + unusedEnding].find((name) => existsSync(name));
    if (!file) return false;
    try {
      linkSync(file, own);
    } catch {
      // Not every disk can do that.
      copyFileSync(file, own);
    }
    return true;
  });
}

/** How many files the database `copy` refers to, and how many of them are not in `folder`. */
export function countFiles(copy: string, folder: string) {
  const contents = [...contentsIn(copy)];
  const missing = contents.filter((content) => !existsSync(join(folder, content)));
  return { files: contents.length, missingFiles: missing.length };
}

/** Puts the files of a checked backup in place. One that its records do not refer to stays out. */
export function bringFiles(databasePath: string, copy: string, folder: string) {
  if (!existsSync(folder)) return;
  const inUse = contentsIn(copy);
  for (const name of readdirSync(folder)) {
    if (inUse.has(name)) placeFile(databasePath, join(folder, name), name);
  }
}
