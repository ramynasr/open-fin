import { Hono } from 'hono';
import { z } from 'zod';
import {
  categoryCreate,
  categoryDelete,
  categoryMerge,
  categoryPlace,
  categoryUpdate,
} from '../../../shared/categories.ts';
import { idSchema } from '../../../shared/ids.ts';
import type { AdjustedFilter, WidenedItem } from '../../../shared/records.ts';
import { emitChanged } from '../../lib/hooks.ts';
import { validate } from '../../lib/validate.ts';
import {
  createCategory,
  deleteCategory,
  listCategories,
  mergeCategory,
  placeCategory,
  readCategoryUsage,
  updateCategory,
} from './service.ts';

const param = validate('param', z.object({ id: idSchema }));

/** What the owner has to look at after a change. A list without anything in it is left out. */
const toLookAt = (adjusted: AdjustedFilter[], planned: WidenedItem[]) => ({
  ...(adjusted.length > 0 && { adjusted }),
  ...(planned.length > 0 && { planned }),
});

export const categoriesRoutes = new Hono()
  .get('/', (c) => c.json(listCategories(c.var.db)))
  .post('/', validate('json', categoryCreate), (c) =>
    c.json(createCategory(c.var.db, c.req.valid('json')), 201),
  )
  .patch('/:id', param, validate('json', categoryUpdate), (c) => {
    updateCategory(c.var.db, c.req.valid('param').id, c.req.valid('json'));
    return c.body(null, 204);
  })
  .put('/:id/place', param, validate('json', categoryPlace), (c) => {
    const emptied = placeCategory(c.var.db, c.req.valid('param').id, c.req.valid('json'));
    return emptied.length > 0 ? c.json({ emptied }) : c.body(null, 204);
  })
  .get('/:id/usage', param, (c) => c.json(readCategoryUsage(c.var.db, c.req.valid('param').id)))
  .delete('/:id', param, validate('json', categoryDelete), async (c) => {
    const { db } = c.var;
    const { replacementId } = c.req.valid('json');
    const adjusted: AdjustedFilter[] = [];
    const planned: WidenedItem[] = [];
    await emitChanged(
      db,
      deleteCategory(db, c.req.valid('param').id, replacementId, adjusted, planned),
    );
    return adjusted.length + planned.length > 0
      ? c.json(toLookAt(adjusted, planned))
      : c.body(null, 204);
  })
  .post('/:id/merge', param, validate('json', categoryMerge), async (c) => {
    const { db } = c.var;
    const { toId } = c.req.valid('json');
    const adjusted: AdjustedFilter[] = [];
    const planned: WidenedItem[] = [];
    await emitChanged(db, mergeCategory(db, c.req.valid('param').id, toId, adjusted, planned));
    return adjusted.length + planned.length > 0
      ? c.json(toLookAt(adjusted, planned))
      : c.body(null, 204);
  });
