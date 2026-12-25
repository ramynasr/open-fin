import { createReadStream, statSync } from 'node:fs';
import { Readable } from 'node:stream';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { attachmentUploadType, isAttachmentType } from '../../../shared/attachments.ts';
import { idSchema } from '../../../shared/ids.ts';
import { fail } from '../../lib/errors.ts';
import { registerListener } from '../../lib/hooks.ts';
import { validate } from '../../lib/validate.ts';
import { cleanName, savedAs } from './names.ts';
import {
  addAttachment,
  deleteAttachment,
  deleteOfDeleted,
  findAttachment,
  listAttachments,
  readUsage,
  servedType,
} from './service.ts';
import { cleanUp, findFile } from './storage.ts';

const param = validate('param', z.object({ id: idSchema }));

registerListener('daily', ({ db }) => cleanUp(db), { name: 'attachments', phase: 'notify' });

export const attachmentsRoutes = new Hono()
  .get('/', validate('query', z.object({ transaction: idSchema })), (c) =>
    c.json(listAttachments(c.var.db, c.var.live.path, c.req.valid('query').transaction)),
  )
  /** Takes the bytes of one file. */
  .post(
    '/',
    validate('query', z.object({ transaction: idSchema, name: z.string().max(1000) })),
    async (c) => {
      // A page of another site can send a form or plain text without asking, but not this type.
      if (c.req.header('content-type') !== attachmentUploadType || !c.req.raw.body) {
        throw new HTTPException(415, { message: `Send the file as ${attachmentUploadType}` });
      }
      const { transaction: transactionId, name } = c.req.valid('query');
      const { db, live } = c.var;
      const file = { transactionId, name };
      return c.json(await addAttachment(db, live.path, file, c.req.raw.body), 201);
    },
  )
  .get('/usage', (c) => c.json(readUsage(c.var.db)))
  /** The files of transactions that were deleted, which no page shows. */
  .delete('/of-deleted', (c) => {
    deleteOfDeleted(c.var.db);
    return c.body(null, 204);
  })
  /** Always a download. Shown here, a file could act as a page of the app. */
  .get('/:id/file', param, (c) => {
    const row = findAttachment(c.var.db, c.req.valid('param').id);
    const file = findFile(c.var.live.path, row.storageKey);
    if (!file) return fail(404, 'This file is missing on the server', { code: 'file_missing' });
    const type = servedType(row);
    const name = isAttachmentType(type) ? cleanName(row.fileName, type) : 'file';
    const headers = {
      'Content-Type': type,
      'Content-Length': String(statSync(file).size),
      'Content-Disposition': savedAs(name),
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    };
    if (c.req.method === 'HEAD') return c.body(null, 200, headers);
    const stream = Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>;
    return c.body(stream, 200, headers);
  })
  .delete('/:id', param, (c) => {
    deleteAttachment(c.var.db, c.req.valid('param').id);
    return c.body(null, 204);
  });
