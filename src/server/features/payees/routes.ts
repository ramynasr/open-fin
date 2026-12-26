import { Hono } from 'hono';
import { z } from 'zod';
import { idSchema } from '../../../shared/ids.ts';
import { payeesDelete, payeeUpdate } from '../../../shared/payees.ts';
import { type AdjustedFilter, mergeRequest, recordDelete } from '../../../shared/records.ts';
import { emitChanged } from '../../lib/hooks.ts';
import { validate } from '../../lib/validate.ts';
import {
  deletePayee,
  deletePayees,
  listPayees,
  readPayeeUsage,
  replacePayees,
  updatePayee,
} from './service.ts';

const param = validate('param', z.object({ id: idSchema }));

export const payeesRoutes = new Hono()
  .get('/', (c) => c.json(listPayees(c.var.db)))
  .post('/merge', validate('json', mergeRequest), async (c) => {
    const { db } = c.var;
    const { fromIds, toId } = c.req.valid('json');
    const adjusted: AdjustedFilter[] = [];
    await emitChanged(db, replacePayees(db, fromIds, toId, adjusted));
    return adjusted.length > 0 ? c.json({ adjusted }) : c.body(null, 204);
  })
  .post('/delete', validate('json', payeesDelete), async (c) => {
    const { db } = c.var;
    await emitChanged(db, deletePayees(db, c.req.valid('json')));
    return c.body(null, 204);
  })
  .patch('/:id', param, validate('json', payeeUpdate), (c) => {
    updatePayee(c.var.db, c.req.valid('param').id, c.req.valid('json'));
    return c.body(null, 204);
  })
  .get('/:id/usage', param, (c) => c.json(readPayeeUsage(c.var.db, c.req.valid('param').id)))
  .delete('/:id', param, validate('query', recordDelete), async (c) => {
    const { db } = c.var;
    await emitChanged(db, deletePayee(db, c.req.valid('param').id, c.req.valid('query').inBin));
    return c.body(null, 204);
  });
