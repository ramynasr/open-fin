import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import SqliteDatabase from 'better-sqlite3';
import { HTTPException } from 'hono/http-exception';
import type { ReplacedDatabase } from '../../../shared/data.ts';
import { newId } from '../../../shared/ids.ts';
import { fail } from '../../lib/errors.ts';

/** Copies and uploads in progress. Beside the database, so that a finished one only needs a rename. */
const workFolder = (databasePath: string) => `${databasePath}.work`;
const replacedFolder = (databasePath: string) => `${databasePath}.replaced`;

/** The names in a folder, of which there are none when it is not there. */
function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** A work folder that is being deleted, which nobody claims any more. */
const goneEnding = '.gone';

/** The locks of the work folders that this process has in use. */
const locks = new Map<string, SqliteDatabase.Database>();

/**
 * Takes a work folder for this process, which has it until `removeFolder`. False when a process has
 * it already, or when it is gone. SQLite does the locking: the system ends its locks with the process,
 * also when that is killed.
 */
function claim(folder: string): boolean {
  const file = join(folder, 'lock');
  let lock: SqliteDatabase.Database | undefined;
  let isOurs = false;
  try {
    lock = new SqliteDatabase(file, { timeout: 0 });
    chmodSync(file, 0o600);
    // Nothing is written to it, so it needs no journal beside it.
    lock.pragma('journal_mode = MEMORY');
    lock.exec('begin exclusive');
    isOurs = existsSync(file);
  } catch (error) {
    const isTaken = (error as { code?: string }).code === 'SQLITE_BUSY';
    if (!isTaken && existsSync(folder)) throw error;
  } finally {
    if (lock && isOurs) locks.set(folder, lock);
    else lock?.close();
  }
  return isOurs;
}

/** A new folder of its own for one piece of work, which only this user can read. Delete it afterwards. */
export function newWorkFolder(databasePath: string): string {
  if (databasePath === ':memory:') return mkdtempSync(join(tmpdir(), 'openfin-'));
  const parent = workFolder(databasePath);
  mkdirSync(parent, { recursive: true });
  chmodSync(parent, 0o700);
  // Another copy of the app that starts just now can take a new folder for one that was left behind.
  for (let tries = 0; tries < 10; tries += 1) {
    const folder = mkdtempSync(join(parent, 'job-'));
    if (claim(folder)) return folder;
  }
  throw new Error(`No folder in ${parent} could be locked`);
}

export function removeFolder(folder: string) {
  const lock = locks.get(folder);
  let name = folder;
  if (lock) {
    try {
      // Under another name first, so that nobody can claim it while it is being emptied.
      renameSync(folder, folder + goneEnding);
      name += goneEnding;
    } catch {
      // Such as when it is gone already.
    }
    lock.close();
    locks.delete(folder);
  }
  rmSync(name, { recursive: true, force: true });
}

/**
 * What a server that was cut off left behind. Only for when the server starts. Another copy of the
 * app can be at work on the same database, and what that has in use stays.
 */
export function removeLeftovers(databasePath: string) {
  if (databasePath === ':memory:') return;
  try {
    const replaced = listReplaced(databasePath);
    // Cut off just before the swap, the records in use have a second name among those replaced. While
    // another copy is at work, it may be about to swap them, and then needs that name.
    if (!removeUnusedWork(databasePath)) return;
    const { dev, ino } = statSync(databasePath);
    for (const { file } of replaced) {
      const kept = statSync(file);
      if (kept.dev === dev && kept.ino === ino) rmSync(file);
    }
  } catch (error) {
    console.error('What an earlier run left behind could not be deleted:', error);
  }
}

/**
 * Deletes the work folders that no process has in use, and says whether those were all. One that cannot
 * be looked at or deleted is logged and stays, as nothing says whether it is in use.
 */
function removeUnusedWork(databasePath: string): boolean {
  const parent = workFolder(databasePath);
  let isAll = true;
  for (const name of namesIn(parent).filter((name) => name.startsWith('job-'))) {
    const folder = join(parent, name);
    try {
      if (name.endsWith(goneEnding) || claim(folder)) removeFolder(folder);
      else isAll = false;
    } catch (error) {
      console.error(`${folder} could not be deleted:`, error);
      isAll = false;
    }
  }
  return isAll;
}

/** What may be written beside the database, leaving some for the records themselves. */
export function roomBeside(databasePath: string): number {
  const { bavail, bsize } = statfsSync(
    databasePath === ':memory:' ? tmpdir() : dirname(databasePath),
  );
  return Math.max(0, bavail * bsize - 200 * 1024 * 1024);
}

/** Where to keep the database that is about to be replaced. The time comes first in the name. */
export const nameForReplaced = (databasePath: string) =>
  join(replacedFolder(databasePath), `${Date.now()}_${newId()}.db`);

const replacedName = /^(\d+)_([0-9a-f-]{36})\.db$/;

/** The newest first. It fails when the folder is there but cannot be read, which is not the same as none. */
export function listReplaced(databasePath: string): (ReplacedDatabase & { file: string })[] {
  if (databasePath === ':memory:') return [];
  const folder = replacedFolder(databasePath);
  return namesIn(folder)
    .flatMap((name) => {
      const [, time, id] = replacedName.exec(name) ?? [];
      if (!time || !id) return [];
      const file = join(folder, name);
      return [
        { id, replacedAt: new Date(Number(time)).toISOString(), bytes: statSync(file).size, file },
      ];
    })
    .sort((a, b) => b.replacedAt.localeCompare(a.replacedAt));
}

/** Found in the list, so that an id from a request never becomes part of a path. */
export const findReplaced = (databasePath: string, id: string) =>
  listReplaced(databasePath).find((kept) => kept.id === id) ??
  fail(404, 'Those records are not kept any more');

export const noRoom = () =>
  new HTTPException(507, { message: 'There is not enough room on the disk of the server' });

/** The error to answer with: a full disk is no fault of the app. */
export function withoutRoom(error: unknown): unknown {
  const { code } = error as NodeJS.ErrnoException;
  return code === 'ENOSPC' || code === 'SQLITE_FULL' ? noRoom() : error;
}
