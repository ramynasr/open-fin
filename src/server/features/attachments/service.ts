import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeStream } from 'node:stream/web';
import { and, count, eq, inArray, isNotNull, isNull, sum } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import type { Db } from '../../../db/client.ts';
import { attachments, transactions } from '../../../db/schema/index.ts';
import {
  type Attachment,
  type AttachmentUsage,
  isAttachmentType,
  maxAttachmentBytes,
  maxAttachments,
} from '../../../shared/attachments.ts';
import { newId } from '../../../shared/ids.ts';
import { fail } from '../../lib/errors.ts';
import { newWorkFolder, noRoom, removeFolder, roomBeside, withoutRoom } from '../data/files.ts';
import { cleanName, startBytes, typeOf } from './names.ts';
import { contentOf, deleteUnused, findFile, placeFile, storageKey } from './storage.ts';

/** All files together. A backup holds them all, and has to be taken back in one piece. */
export const maxTotalBytes = 2 * 1024 ** 3;

type Row = typeof attachments.$inferSelect;

const shown = (databasePath: string, row: Row): Attachment => ({
  id: row.id,
  fileName: row.fileName,
  size: row.size,
  createdAt: row.createdAt,
  isMissing: findFile(databasePath, row.storageKey) === null,
});

export const listAttachments = (
  db: Db,
  databasePath: string,
  transactionId: string,
): Attachment[] =>
  db
    .select()
    .from(attachments)
    .where(eq(attachments.transactionId, transactionId))
    .orderBy(attachments.id)
    .all()
    .map((row) => shown(databasePath, row));

export const findAttachment = (db: Db, id: string): Row =>
  db.select().from(attachments).where(eq(attachments.id, id)).get() ??
  fail(404, 'No such attachment');

/** Files belong to whole transactions, not to the parts of a split. */
function requirePlace(db: Db, transactionId: string) {
  const isWhole = and(isNull(transactions.parentId), isNull(transactions.deletedAt));
  const found = db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.id, transactionId), isWhole))
    .get();
  if (!found) fail(404, 'No such transaction');
  const isOfIt = eq(attachments.transactionId, transactionId);
  const has = db.select({ count: count() }).from(attachments).where(isOfIt).get()?.count ?? 0;
  if (has >= maxAttachments) {
    fail(409, `A transaction can have ${maxAttachments} files`, { code: 'too_many_files' });
  }
}

/** Takes a file in. It is stored whole and with its record, or not at all. */
export async function addAttachment(
  db: Db,
  databasePath: string,
  { transactionId, name }: { transactionId: string; name: string },
  body: ReadableStream<Uint8Array>,
  totalBytes = maxTotalBytes,
): Promise<Attachment> {
  if (databasePath === ':memory:') fail(409, 'A database in memory has no place for files');
  requirePlace(db, transactionId);
  if (roomBeside(databasePath) < maxAttachmentBytes) throw noRoom();
  const folder = newWorkFolder(databasePath);
  try {
    const file = join(folder, 'upload');
    const { content, size, start } = await receive(body, file);
    const type = typeOf(start);
    if (!type) {
      return fail(422, 'Only PDF files and images (JPEG, PNG, GIF, WebP, HEIC) can be attached', {
        code: 'unknown_type',
      });
    }
    // The other files may have been added while this one was on its way.
    return db.transaction(
      (tx) => {
        requirePlace(tx, transactionId);
        const stored = tx
          .select({ bytes: sum(attachments.size) })
          .from(attachments)
          .get();
        if (Number(stored?.bytes ?? 0) + size > totalBytes) {
          fail(409, 'There is no room for more files. All of them together can have 2 GB.', {
            code: 'files_full',
          });
        }
        placeFile(databasePath, file, content);
        const id = newId();
        const row = tx
          .insert(attachments)
          .values({
            ...{ id, transactionId, size, mimeType: type },
            fileName: cleanName(name, type),
            storageKey: storageKey(content, id),
          })
          .returning()
          .get();
        return shown(databasePath, row);
      },
      { behavior: 'immediate' },
    );
  } catch (error) {
    throw withoutRoom(error);
  } finally {
    removeFolder(folder);
  }
}

/** Writes what is sent to a file, up to the limit, and says what it is. */
async function receive(body: ReadableStream<Uint8Array>, file: string) {
  const hash = createHash('sha256');
  let size = 0;
  let start = Buffer.alloc(0);
  await pipeline(
    Readable.fromWeb(body as NodeStream<Uint8Array>),
    async function* (parts: AsyncIterable<Uint8Array>) {
      for await (const part of parts) {
        size += part.length;
        if (size > maxAttachmentBytes) {
          throw new HTTPException(413, {
            message: 'This file is too large. Files can have 20 MB.',
          });
        }
        if (start.length < startBytes) start = Buffer.concat([start, part]).subarray(0, startBytes);
        hash.update(part);
        yield part;
      }
    },
    createWriteStream(file, { flags: 'wx', mode: 0o600, flush: true }),
  );
  return { content: hash.digest('hex'), size, start };
}

export function deleteAttachment(db: Db, id: string) {
  const row = findAttachment(db, id);
  db.delete(attachments).where(eq(attachments.id, id)).run();
  const content = contentOf(row.storageKey);
  if (content) deleteUnused(db, [content]);
}

const deleted = (db: Db) =>
  db.select({ id: transactions.id }).from(transactions).where(isNotNull(transactions.deletedAt));

/** How much there is, and how much of it no page shows because its transaction was deleted. */
export function readUsage(db: Db): AttachmentUsage {
  const totals = () =>
    db.select({ files: count(), bytes: sum(attachments.size) }).from(attachments);
  const read = (found: { files: number; bytes: string | null } | undefined) => ({
    files: found?.files ?? 0,
    bytes: Number(found?.bytes ?? 0),
  });
  return {
    ...read(totals().get()),
    ofDeleted: read(
      totals()
        .where(inArray(attachments.transactionId, deleted(db)))
        .get(),
    ),
    maxBytes: maxTotalBytes,
  };
}

/** Deletes the files of deleted transactions for good. The transactions stay as they are. */
export function deleteOfDeleted(db: Db) {
  const gone = db
    .delete(attachments)
    .where(inArray(attachments.transactionId, deleted(db)))
    .returning({ key: attachments.storageKey })
    .all();
  deleteUnused(
    db,
    gone.flatMap(({ key }) => contentOf(key) ?? []),
  );
}

/** The type to serve a file as. The database may come from a backup that someone made themselves. */
export const servedType = ({ mimeType }: Row) =>
  isAttachmentType(mimeType) ? mimeType : 'application/octet-stream';
