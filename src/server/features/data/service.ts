import { copyFileSync, createWriteStream, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeStream } from 'node:stream/web';
import SqliteDatabase from 'better-sqlite3';
import { HTTPException } from 'hono/http-exception';
import type { Database, Db } from '../../../db/client.ts';
import type { CheckedBackup } from '../../../shared/data.ts';
import { newId } from '../../../shared/ids.ts';
import { fail } from '../../lib/errors.ts';
import type { LiveDatabase } from '../../lib/live-db.ts';
import {
  bringFiles,
  cleanUp,
  contentsIn,
  countFiles,
  deleteUnused,
  gatherFiles,
} from '../attachments/storage.ts';
import { leaveOutWaiting } from '../imports/leave-out.ts';
import { readArchive, writeArchive } from './archive.ts';
import { kindOf, prepareDatabase } from './check.ts';
import { writeJson } from './export.ts';
import {
  findReplaced,
  nameForReplaced,
  newWorkFolder,
  removeFolder,
  roomBeside,
  withoutRoom,
} from './files.ts';

const gigabyte = 1024 ** 3;
export interface Limits {
  /** What is sent, in bytes. */
  upload: number;
  /** What comes out of it. */
  unpacked: number;
}
// Room for all the files that can be attached, twice over.
const defaultLimits: Limits = { upload: 4 * gigabyte, unpacked: 6 * gigabyte };

/** The attached files, in the folder of a piece of work. */
const filesIn = (folder: string) => join(folder, 'files');

/**
 * Copies the database as it is at one moment, while it stays in use, to a file that nobody else
 * has. SQLite does the copying: the main file alone lacks what is still in its `-wal`. The files of
 * waiting imports are not in it.
 */
async function takeSnapshot(databasePath: string, db: Database) {
  const folder = newWorkFolder(databasePath);
  const remove = () => removeFolder(folder);
  try {
    const file = join(folder, 'copy.db');
    // SQLite would make a file that others on this machine may read.
    writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
    await db.$client.backup(file);
    const copy = new SqliteDatabase(file);
    try {
      copy.pragma('journal_mode = DELETE');
      leaveOutWaiting(copy);
    } finally {
      copy.close();
    }
    return { folder, file, remove };
  } catch (error) {
    remove();
    throw withoutRoom(error);
  }
}

export async function makeBackup(databasePath: string, db: Database) {
  const createdAt = new Date();
  const { folder, file, remove } = await takeSnapshot(databasePath, db);
  try {
    // At once, so that none of them can be deleted in between.
    const files = gatherFiles(databasePath, file, filesIn(folder));
    return writeArchive({ database: file, files, filesFolder: filesIn(folder) }, createdAt, remove);
  } catch (error) {
    remove();
    throw withoutRoom(error);
  }
}

export async function makeExport(databasePath: string, db: Database) {
  const { file, remove } = await takeSnapshot(databasePath, db);
  return writeJson(file, new Date(), remove);
}

/** Only the last backup that was checked can be restored. Another upload takes its place. */
const waiting = new WeakMap<LiveDatabase, { id: string; folder: string; file: string }>();

export function forgetChecked(live: LiveDatabase) {
  const checked = waiting.get(live);
  if (checked) removeFolder(checked.folder);
  waiting.delete(live);
}

/** Takes in an upload and checks it. Nothing is replaced yet. */
export function checkUpload(
  live: LiveDatabase,
  body: ReadableStream<Uint8Array>,
  limits: Limits = defaultLimits,
): Promise<CheckedBackup> {
  return check(live, async (folder, file) => {
    const upload = join(folder, 'upload');
    let left = Math.min(limits.upload, roomBeside(live.path));
    await pipeline(
      Readable.fromWeb(body as NodeStream<Uint8Array>),
      async function* (parts: AsyncIterable<Uint8Array>) {
        for await (const part of parts) {
          left -= part.length;
          if (left < 0) tooLarge();
          yield part;
        }
      },
      createWriteStream(upload, { flags: 'wx', mode: 0o600 }),
    );
    const kind = kindOf(upload);
    if (kind === 'database') {
      copyFileSync(upload, file);
      return null;
    }
    if (kind === null) fail(422, 'This is not a backup of Open Fin', { code: 'not_a_backup' });
    const createdAt = await readArchive(
      upload,
      { database: file, filesFolder: filesIn(folder) },
      Math.min(limits.unpacked, roomBeside(live.path)),
    );
    if (kindOf(file) !== 'database') {
      fail(422, 'The backup holds no database', { code: 'not_a_backup' });
    }
    rmSync(upload);
    return createdAt;
  });
}

/** The same for records that an earlier restore replaced. They stay where they are kept. */
export const checkReplaced = (live: LiveDatabase, id: string): Promise<CheckedBackup> =>
  check(live, async (_folder, file) => {
    const kept = findReplaced(live.path, id);
    copyFileSync(kept.file, file);
    return null;
  });

async function check(
  live: LiveDatabase,
  /** Writes a database to `file` and says when it was made, if that is known. */
  bring: (folder: string, file: string) => Promise<string | null>,
): Promise<CheckedBackup> {
  if (live.path === ':memory:') fail(409, 'A database in memory cannot be replaced');
  const folder = newWorkFolder(live.path);
  const file = join(folder, 'checked.db');
  try {
    const createdAt = await bring(folder, file);
    const found = prepareDatabase(file);
    // At once, so that what is found here is still there when the owner agrees to it.
    gatherFiles(live.path, file, filesIn(folder));
    const files = countFiles(file, filesIn(folder));
    forgetChecked(live);
    const id = newId();
    waiting.set(live, { id, folder, file });
    return { id, createdAt, ...found, ...files };
  } catch (error) {
    removeFolder(folder);
    throw withoutRoom(error);
  }
}

/** Puts the checked backup in place of the records. Those are kept beside the database. */
export async function restoreChecked(live: LiveDatabase, id: string) {
  const checked = waiting.get(live);
  if (checked?.id !== id) {
    return fail(404, 'That backup is no longer ready to be restored. Choose the file again.');
  }
  await live.replaceWith(checked.file, nameForReplaced(live.path), {
    bringAlong: () => bringFiles(live.path, checked.file, filesIn(checked.folder)),
  });
  forgetChecked(live);
  // Files that were put aside, because nothing referred to them, may be needed again.
  await live.use(cleanUp);
}

/** Deletes what a restore replaced, with the files that nothing else refers to. */
export function deleteReplaced(db: Db, databasePath: string, id: string) {
  const { file } = findReplaced(databasePath, id);
  let contents = new Set<string>();
  try {
    contents = contentsIn(file);
  } catch {
    // It can still be deleted when it is damaged. The daily work finds its files.
  }
  rmSync(file);
  deleteUnused(db, contents);
}

const tooLarge = () => {
  throw new HTTPException(413, { message: 'The file is larger than this server can take' });
};
