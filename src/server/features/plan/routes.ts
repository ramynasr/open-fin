import { Hono } from 'hono';
import { z } from 'zod';
import { monthKey } from '../../../shared/dates.ts';
import { idSchema } from '../../../shared/ids.ts';
import {
  itemCreate,
  itemEnd,
  itemMonthUpdate,
  itemUpdate,
  markUpdate,
  monthUpdate,
  planLinesQuery,
  planQuery,
  settingsUpdate,
} from '../../../shared/plan-api.ts';
import { emitChanged } from '../../lib/hooks.ts';
import { validate } from '../../lib/validate.ts';
import { readPlan, readPlanLines } from './read.ts';
import {
  createItem,
  endItem,
  markTransaction,
  updateItem,
  updateItemMonth,
  updateMonth,
  updateSettings,
} from './write.ts';

const param = validate('param', z.object({ id: idSchema }));
const monthParam = validate('param', z.object({ month: monthKey }));
const itemMonthParam = validate('param', z.object({ id: idSchema, month: monthKey }));

export const planRoutes = new Hono()
  .get('/', validate('query', planQuery), (c) =>
    c.json(readPlan(c.var.db, c.req.valid('query').month)),
  )
  .get('/lines', validate('query', planLinesQuery), (c) =>
    c.json(readPlanLines(c.var.db, c.req.valid('query'))),
  )
  .post('/items', validate('json', itemCreate), (c) =>
    c.json(createItem(c.var.db, c.req.valid('json')), 201),
  )
  .patch('/items/:id', param, validate('json', itemUpdate), (c) =>
    c.json(updateItem(c.var.db, c.req.valid('param').id, c.req.valid('json'))),
  )
  .delete('/items/:id', param, validate('json', itemEnd), (c) => {
    endItem(c.var.db, c.req.valid('param').id, c.req.valid('json'));
    return c.body(null, 204);
  })
  .patch('/items/:id/months/:month', itemMonthParam, validate('json', itemMonthUpdate), (c) => {
    const { id, month } = c.req.valid('param');
    updateItemMonth(c.var.db, id, month, c.req.valid('json'));
    return c.body(null, 204);
  })
  .patch('/months/:month', monthParam, validate('json', monthUpdate), (c) => {
    updateMonth(c.var.db, c.req.valid('param').month, c.req.valid('json'));
    return c.body(null, 204);
  })
  .put('/settings', validate('json', settingsUpdate), (c) => {
    updateSettings(c.var.db, c.req.valid('json'));
    return c.body(null, 204);
  })
  .put('/transactions/:id', param, validate('json', markUpdate), async (c) => {
    const { db } = c.var;
    await emitChanged(db, markTransaction(db, c.req.valid('param').id, c.req.valid('json')));
    return c.body(null, 204);
  });
