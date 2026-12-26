import { Hono } from 'hono';
import { z } from 'zod';
import { idSchema } from '../../../shared/ids.ts';
import { type AdjustedFilter, mergeRequest, recordDelete } from '../../../shared/records.ts';
import { tagCreate, tagUpdate } from '../../../shared/tags.ts';
import { emitChanged } from '../../lib/hooks.ts';
import { validate } from '../../lib/validate.ts';
import { createTag, deleteTag, listTags, readTagUsage, replaceTags, updateTag } from './service.ts';

const param = validate('param', z.object({ id: idSchema }));

export const tagsRoutes = new Hono()
  .get('/', (c) => c.json(listTags(c.var.db)))
  .post('/', validate('json', tagCreate), (c) =>
    c.json(createTag(c.var.db, c.req.valid('json')), 201),
  )
  .post('/merge', validate('json', mergeRequest), async (c) => {
    const { db } = c.var;
    const { fromIds, toId } = c.req.valid('json');
    const adjusted: AdjustedFilter[] = [];
    await emitChanged(db, replaceTags(db, fromIds, toId, adjusted));
    return adjusted.length > 0 ? c.json({ adjusted }) : c.body(null, 204);
  })
  .patch('/:id', param, validate('json', tagUpdate), (c) => {
    updateTag(c.var.db, c.req.valid('param').id, c.req.valid('json'));
    return c.body(null, 204);
  })
  .get('/:id/usage', param, (c) => c.json(readTagUsage(c.var.db, c.req.valid('param').id)))
  .delete('/:id', param, validate('query', recordDelete), async (c) => {
    const { db } = c.var;
    await emitChanged(db, deleteTag(db, c.req.valid('param').id, c.req.valid('query').inBin));
    return c.body(null, 204);
  });
