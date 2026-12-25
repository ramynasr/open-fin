import { Hono } from 'hono';
import { z } from 'zod';
import { idSchema } from '../../../shared/ids.ts';
import {
  candidateQuery,
  transferCreate,
  transferRejection,
  transferUndo,
} from '../../../shared/transfers.ts';
import { emitChanged } from '../../lib/hooks.ts';
import { validate } from '../../lib/validate.ts';
import { allowPair, linkLines, readUndo, rejectPair, undoLink, unlinkTransfer } from './link.ts';
import { findCandidates, suggestTransfers } from './suggest.ts';

export const transfersRoutes = new Hono()
  .get('/suggestions', (c) => c.json(suggestTransfers(c.var.db)))
  .get('/candidates', validate('query', candidateQuery), (c) =>
    c.json(findCandidates(c.var.db, c.req.valid('query'))),
  )
  .post('/', validate('json', transferCreate), async (c) => {
    const { lineIds } = c.req.valid('json');
    const undo = readUndo(c.var.db, lineIds);
    await emitChanged(c.var.db, linkLines(c.var.db, lineIds, 'manual'));
    return c.json(undo);
  })
  .post('/undo', validate('json', transferUndo), async (c) => {
    await emitChanged(c.var.db, undoLink(c.var.db, c.req.valid('json')));
    return c.body(null, 204);
  })
  .delete('/:id', validate('param', z.object({ id: idSchema })), async (c) => {
    await emitChanged(c.var.db, unlinkTransfer(c.var.db, c.req.valid('param').id));
    return c.body(null, 204);
  })
  .post('/rejections', validate('json', transferRejection), (c) => {
    rejectPair(c.var.db, c.req.valid('json'));
    return c.body(null, 204);
  })
  .post('/rejections/undo', validate('json', transferRejection), (c) => {
    allowPair(c.var.db, c.req.valid('json'));
    return c.body(null, 204);
  });
