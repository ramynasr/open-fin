import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../../../db/client.ts';
import {
  accountCreate,
  accountDelete,
  accountListQuery,
  accountOrder,
  accountQuery,
  accountUpdate,
  correctionCreate,
} from '../../../shared/accounts.ts';
import { idSchema } from '../../../shared/ids.ts';
import { emit } from '../../lib/hooks.ts';
import { checkNotices } from '../../lib/notices.ts';
import { validate } from '../../lib/validate.ts';
import {
  addCorrection,
  createAccount,
  deleteAccount,
  listAccounts,
  readDetail,
  removeCorrection,
  reorderAccounts,
  updateAccount,
} from './service.ts';

const param = validate('param', z.object({ accountId: idSchema }));
const correctionParam = validate('param', z.object({ accountId: idSchema, id: idSchema }));

/** A balance can go below the owner's limit without a transaction, too. */
const balancesChanged = (db: Db) =>
  void checkNotices(db, { only: ['low_balance', 'projected_low_balance'] });

export const accountsRoutes = new Hono()
  .get('/', validate('query', accountListQuery), (c) =>
    c.json(listAccounts(c.var.db, c.req.valid('query').include === 'hidden')),
  )
  .post('/', validate('json', accountCreate), (c) => {
    const created = createAccount(c.var.db, c.req.valid('json'));
    balancesChanged(c.var.db);
    return c.json(created, 201);
  })
  .put('/order', validate('json', accountOrder), (c) => {
    reorderAccounts(c.var.db, c.req.valid('json'));
    return c.body(null, 204);
  })
  .get('/:accountId', param, validate('query', accountQuery), (c) =>
    c.json(readDetail(c.var.db, c.req.valid('param').accountId, c.req.valid('query'))),
  )
  .patch('/:accountId', param, validate('json', accountUpdate), async (c) => {
    const { db } = c.var;
    const { accountId } = c.req.valid('param');
    const { account, changedIds } = updateAccount(db, accountId, c.req.valid('json'));
    if (changedIds.length > 0) {
      // They are matched already.
      await emit('transactions.changed', { db, transactionIds: changedIds, source: 'recurring' });
    }
    balancesChanged(db);
    return c.json(account);
  })
  .delete('/:accountId', param, validate('json', accountDelete), async (c) => {
    const { db } = c.var;
    const { accountId } = c.req.valid('param');
    const transactionIds = deleteAccount(db, accountId, c.req.valid('json').name);
    if (transactionIds.length > 0) {
      await emit('transactions.changed', { db, transactionIds, source: 'manual' });
    }
    return c.body(null, 204);
  })
  .post('/:accountId/corrections', param, validate('json', correctionCreate), (c) => {
    const added = addCorrection(c.var.db, c.req.valid('param').accountId, c.req.valid('json'));
    balancesChanged(c.var.db);
    return c.json(added, 201);
  })
  .delete('/:accountId/corrections/:id', correctionParam, (c) => {
    const { accountId, id } = c.req.valid('param');
    removeCorrection(c.var.db, accountId, id);
    balancesChanged(c.var.db);
    return c.body(null, 204);
  });
