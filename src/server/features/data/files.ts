import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statfsSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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

/** A new folder of its own for one piece of work, which only this user can read. Delete it afterwards. */
export function newWorkFolder(databasePath: string): string {
  if (databasePath === ':memory:') return mkdtempSync(join(tmpdir(), 'openfin-'));
  const parent = workFolder(databasePath);
  mkdirSync(parent, { recursive: true });
  chmodSync(parent, 0o700);
  return mkdtempSync(join(parent, 'job-'));
}

export const removeFolder = (folder: string) => rmSync(folder, { recursive: true, force: true });

/** What a server that was cut off left behind. Only for when the server starts. */
export function removeLeftovers(databasePath: string) {
  if (databasePath === ':memory:') return;
  try {
    const replaced = listReplaced(databasePath);
    removeFolder(workFolder(databasePath));
    // Cut off just before the swap, the records in use have a second name among those replaced.
    const { dev, ino } = statSync(databasePath);
    for (const { file } of replaced) {
      const kept = statSync(file);
      if (kept.dev === dev && kept.ino === ino) rmSync(file);
    }
  } catch (error) {
    console.error('What an earlier run left behind could not be deleted:', error);
  }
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
