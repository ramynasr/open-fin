import { Hono } from 'hono';
import { z } from 'zod';
import { today } from '../../../shared/dates.ts';
import { idSchema } from '../../../shared/ids.ts';
import {
  refundCreate,
  refundDelete,
  refundLink,
  refundUnlink,
  refundUpdate,
} from '../../../shared/refunds.ts';
import { emitChanged } from '../../lib/hooks.ts';
import { validate } from '../../lib/validate.ts';
import { listRefunds, readRefund } from './read.ts';
import { createRefund, deleteRefund, linkCredit, unlinkCredit, updateRefund } from './service.ts';
import { suggestCredits } from './suggest.ts';

const param = validate('param', z.object({ id: idSchema }));

export const refundsRoutes = new Hono()
  .get('/', (c) => c.json(listRefunds(c.var.db, today())))
  .post('/', validate('json', refundCreate), (c) => {
    const id = createRefund(c.var.db, c.req.valid('json'));
    return c.json(readRefund(c.var.db, id, today()), 201);
  })
  .get('/:id', param, (c) => c.json(readRefund(c.var.db, c.req.valid('param').id, today())))
  .patch('/:id', param, validate('json', refundUpdate), (c) => {
    const { id } = c.req.valid('param');
    updateRefund(c.var.db, id, c.req.valid('json'), today());
    return c.json(readRefund(c.var.db, id, today()));
  })
  .delete('/:id', param, validate('json', refundDelete), (c) => {
    deleteRefund(c.var.db, c.req.valid('param').id, c.req.valid('json').version, today());
    return c.body(null, 204);
  })
  .get('/:id/suggestions', param, (c) => c.json(suggestCredits(c.var.db, c.req.valid('param').id)))
  .post('/:id/link', param, validate('json', refundLink), async (c) => {
    const { id } = c.req.valid('param');
    await emitChanged(c.var.db, linkCredit(c.var.db, id, c.req.valid('json'), today()));
    return c.json(readRefund(c.var.db, id, today()));
  })
  .post('/:id/unlink', param, validate('json', refundUnlink), (c) => {
    const { id } = c.req.valid('param');
    unlinkCredit(c.var.db, id, c.req.valid('json').version, today());
    return c.json(readRefund(c.var.db, id, today()));
  });
