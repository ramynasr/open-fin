import { rmSync } from 'node:fs';
import { type Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { backupType, preferencesUpdate } from '../../../shared/data.ts';
import { today } from '../../../shared/dates.ts';
import { idSchema } from '../../../shared/ids.ts';
import { changePreferences, readPreferences } from '../../lib/preferences.ts';
import { validate } from '../../lib/validate.ts';
import { findReplaced, listReplaced } from './files.ts';
import {
  checkReplaced,
  checkUpload,
  forgetChecked,
  makeBackup,
  makeExport,
  restoreChecked,
} from './service.ts';

const param = validate('param', z.object({ id: idSchema }));

const download = async (
  c: Context,
  type: string,
  name: string,
  make: () => Promise<ReadableStream<Uint8Array>>,
) => {
  const headers = {
    'Content-Type': type,
    'Content-Disposition': `attachment; filename="${name}"`,
    'Cache-Control': 'no-store',
  };
  // Nobody would read the file made for a HEAD request, nor see to it that it is deleted.
  if (c.req.method === 'HEAD') return c.body(null, 200, headers);
  return c.body(await make(), 200, headers);
};

export const dataRoutes = new Hono()
  .get('/preferences', (c) => c.json(readPreferences(c.var.db)))
  .patch('/preferences', validate('json', preferencesUpdate), (c) =>
    c.json(changePreferences(c.var.db, c.req.valid('json'))),
  )
  .get('/backup', (c) =>
    download(c, 'application/gzip', `open-fin-backup-${today()}.tar.gz`, () =>
      makeBackup(c.var.live.path, c.var.db),
    ),
  )
  .get('/export', (c) =>
    download(c, 'application/json; charset=utf-8', `open-fin-export-${today()}.json`, () =>
      makeExport(c.var.live.path, c.var.db),
    ),
  )
  /** Takes a backup in and checks it. `POST /restore/:id` then puts it in place. */
  .post('/restore', async (c) => {
    // A page of another site can send a form or plain text without asking, but not this type.
    if (c.req.header('content-type') !== backupType || !c.req.raw.body) {
      throw new HTTPException(415, { message: `Send the backup as ${backupType}` });
    }
    return c.json(await checkUpload(c.var.live, c.req.raw.body), 201);
  })
  .post('/restore/:id', param, async (c) => {
    await restoreChecked(c.var.live, c.req.valid('param').id);
    return c.body(null, 204);
  })
  .delete('/restore', (c) => {
    forgetChecked(c.var.live);
    return c.body(null, 204);
  })
  .get('/replaced', (c) =>
    c.json(listReplaced(c.var.live.path).map(({ file: _, ...kept }) => kept)),
  )
  .post('/replaced/:id/check', param, async (c) =>
    c.json(await checkReplaced(c.var.live, c.req.valid('param').id), 201),
  )
  .delete('/replaced/:id', param, (c) => {
    rmSync(findReplaced(c.var.live.path, c.req.valid('param').id).file);
    return c.body(null, 204);
  });
