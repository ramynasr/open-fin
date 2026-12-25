import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { idSchema } from '../../../shared/ids.ts';
import {
  importCommit,
  importDecision,
  importFolder,
  importListQuery,
  importReminder,
  importRowsQuery,
  importSetup,
  importUndo,
  importUpload,
  maxFileBytes,
} from '../../../shared/imports.ts';
import { fail } from '../../lib/errors.ts';
import { validate } from '../../lib/validate.ts';
import { commitBatch } from './commit.ts';
import { saveFolder, viewFolder } from './folder.ts';
import { dismissReminder } from './progress.ts';
import {
  checkSeen,
  createFromFile,
  decide,
  deleteProfile,
  discard,
  findBatch,
  listBatches,
  listProfiles,
  setUp,
  viewPreview,
  viewRows,
  viewSaved,
} from './service.ts';
import { planUndo, undoBatch } from './undo.ts';

const param = validate('param', z.object({ id: idSchema }));

/** The form around the file takes some room too. */
const tooLarge = () =>
  fail(413, 'This file is too large. Files can have 10 MB.', { code: 'file_too_large' });
const limit = bodyLimit({ maxSize: maxFileBytes + 100_000, onError: tooLarge });

export const importsRoutes = new Hono()
  .get('/', validate('query', importListQuery), (c) =>
    c.json(listBatches(c.var.db, c.req.valid('query'))),
  )
  .post('/', limit, validate('form', importUpload), async (c) => {
    const { db } = c.var;
    const { file, accountId = null } = c.req.valid('form');
    if (file.size > maxFileBytes) tooLarge();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const id = await createFromFile(db, { bytes, name: file.name, accountId });
    return c.json(viewPreview(db, findBatch(db, id)), 201);
  })
  .get('/profiles', (c) => c.json({ items: listProfiles(c.var.db) }))
  .delete('/profiles/:id', param, (c) => {
    deleteProfile(c.var.db, c.req.valid('param').id);
    return c.body(null, 204);
  })
  .get('/folder', (c) => c.json(viewFolder(c.var.db)))
  .put('/folder', validate('json', importFolder), async (c) => {
    await saveFolder(c.var.db, c.req.valid('json'));
    return c.json(viewFolder(c.var.db));
  })
  .put('/reminders/:id', param, validate('json', importReminder), (c) => {
    dismissReminder(c.var.db, c.req.valid('param').id, c.req.valid('json').through);
    return c.body(null, 204);
  })
  .get('/:id', param, (c) => {
    const { db } = c.var;
    const batch = findBatch(db, c.req.valid('param').id);
    return batch.status === 'preview'
      ? c.json(viewPreview(db, batch))
      : c.json(viewSaved(db, batch));
  })
  .delete('/:id', param, (c) => {
    discard(c.var.db, c.req.valid('param').id);
    return c.body(null, 204);
  })
  .put('/:id/setup', param, validate('json', importSetup), async (c) => {
    const { db } = c.var;
    const { id } = c.req.valid('param');
    await setUp(db, id, c.req.valid('json'));
    return c.json(viewPreview(db, findBatch(db, id)));
  })
  .get('/:id/rows', param, validate('query', importRowsQuery), (c) =>
    c.json(viewRows(c.var.db, c.req.valid('param').id, c.req.valid('query'))),
  )
  .patch('/:id/rows', param, validate('json', importDecision), (c) => {
    const { db } = c.var;
    const { id } = c.req.valid('param');
    decide(db, id, c.req.valid('json'));
    return c.json(viewPreview(db, findBatch(db, id)));
  })
  .post('/:id/commit', param, validate('json', importCommit), async (c) => {
    const { db } = c.var;
    const { id } = c.req.valid('param');
    const { expect, profileName } = c.req.valid('json');
    const check = (plan: string) => checkSeen(db, id, plan, expect);
    await commitBatch(db, id, { check, profileName });
    return c.json(viewSaved(db, findBatch(db, id)));
  })
  .get('/:id/undo', param, (c) =>
    c.json(planUndo(c.var.db, findBatch(c.var.db, c.req.valid('param').id))),
  )
  .post('/:id/undo', param, validate('json', importUndo), async (c) => {
    const { db } = c.var;
    const { id } = c.req.valid('param');
    await undoBatch(db, id, c.req.valid('json'));
    return c.json(viewSaved(db, findBatch(db, id)));
  });
