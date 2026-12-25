import { Hono } from 'hono';
import { z } from 'zod';
import { filterQuery } from '../../../shared/filters.ts';
import { idSchema } from '../../../shared/ids.ts';
import {
  type RestoredTransaction,
  transactionCreate,
  transactionListQuery,
  transactionUpdate,
} from '../../../shared/transactions.ts';
import { emitChanged } from '../../lib/hooks.ts';
import { validate } from '../../lib/validate.ts';
import { listTransactions, readTransaction, totalTransactions } from './read.ts';
import {
  addTransaction,
  changeTransaction,
  removeTransaction,
  restoreTransactions,
} from './write.ts';

const param = validate('param', z.object({ id: idSchema }));

// Later features react to a change, for example to match a bill, so read the answer afterwards.
export const transactionsRoutes = new Hono()
  .get('/', validate('query', transactionListQuery.and(filterQuery)), (c) => {
    const { sort, order, cursor, limit, ...filter } = c.req.valid('query');
    return c.json(listTransactions(c.var.db, filter, { sort, order, cursor, limit }));
  })
  .get('/totals', validate('query', filterQuery), (c) =>
    c.json(totalTransactions(c.var.db, c.req.valid('query'))),
  )
  .post('/', validate('json', transactionCreate), async (c) => {
    const id = addTransaction(c.var.db, c.req.valid('json'));
    await emitChanged(c.var.db, [id]);
    return c.json(readTransaction(c.var.db, id), 201);
  })
  .get('/:id', param, (c) => c.json(readTransaction(c.var.db, c.req.valid('param').id)))
  .patch('/:id', param, validate('json', transactionUpdate), async (c) => {
    const { id } = c.req.valid('param');
    await emitChanged(c.var.db, changeTransaction(c.var.db, id, c.req.valid('json')));
    return c.json(readTransaction(c.var.db, id));
  })
  .delete('/:id', param, async (c) => {
    await emitChanged(c.var.db, removeTransaction(c.var.db, c.req.valid('param').id));
    return c.body(null, 204);
  })
  .post('/:id/restore', param, async (c) => {
    const { id } = c.req.valid('param');
    const { changedIds, unlinkedIds } = restoreTransactions(c.var.db, [id]);
    await emitChanged(c.var.db, changedIds);
    const unlinked = unlinkedIds.includes(id);
    return c.json<RestoredTransaction>({ ...readTransaction(c.var.db, id), unlinked });
  });
