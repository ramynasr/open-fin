import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../../../db/client.ts';
import { today } from '../../../shared/dates.ts';
import { idSchema } from '../../../shared/ids.ts';
import {
  detectedKey,
  occurrenceLink,
  occurrencePayment,
  occurrenceQuery,
  occurrenceUnlink,
  occurrenceUpdate,
  type PaidOccurrence,
  paymentQuery,
  seriesCreate,
  seriesUpdate,
} from '../../../shared/recurring.ts';
import { emit, registerListener } from '../../lib/hooks.ts';
import { registerNoticeKind } from '../../lib/notices.ts';
import { validate } from '../../lib/validate.ts';
import { findOccurrences, findPayments } from './candidates.ts';
import { detectSeries, dismissDetected, restoreDetected } from './detect.ts';
import { billDue } from './notices.ts';
import {
  dismissOccurrence,
  linkTransaction,
  payOccurrence,
  restoreOccurrence,
  unlinkTransaction,
  updateOccurrence,
} from './occurrences.ts';
import { listOccurrences, listSeries, readOccurrence, readSeries, readUpcoming } from './read.ts';
import { createSeries, deleteSeries, endSeries, keepUp, updateSeries } from './series.ts';
import { settle } from './settle.ts';

/** Tells other features which transactions were linked or unlinked. */
async function announce(db: Db, transactionIds: string[]) {
  if (transactionIds.length === 0) return;
  await emit('transactions.changed', { db, transactionIds, source: 'recurring' });
}

registerListener(
  'transactions.changed',
  async ({ db, transactionIds, source }) => {
    // The changes of this feature have been matched before they were announced.
    if (source === 'recurring') return;
    const told = new Set(transactionIds);
    await announce(
      db,
      settle(db).filter((id) => !told.has(id)),
    );
  },
  { name: 'recurring.match', phase: 'match' },
);

registerListener('daily', ({ db, date }) => announce(db, keepUp(db, date)), {
  name: 'recurring.occurrences',
  phase: 'match',
});

registerNoticeKind(billDue);

const param = validate('param', z.object({ id: idSchema }));

export const recurringRoutes = new Hono()
  .get('/', (c) => c.json(listSeries(c.var.db, today())))
  .post('/', validate('json', seriesCreate), async (c) => {
    const { db } = c.var;
    const { id, changedIds } = createSeries(db, c.req.valid('json'), today());
    await announce(db, changedIds);
    return c.json(readSeries(db, id, today()), 201);
  })
  .get('/detected', (c) => c.json({ detected: detectSeries(c.var.db, today()) }))
  .post('/detected/dismiss', validate('json', detectedKey), (c) => {
    dismissDetected(c.var.db, c.req.valid('json').key);
    return c.body(null, 204);
  })
  .post('/detected/restore', validate('json', detectedKey), (c) => {
    restoreDetected(c.var.db, c.req.valid('json').key);
    return c.body(null, 204);
  })
  .get('/upcoming', (c) => c.json(readUpcoming(c.var.db, today())))
  .get('/occurrences', validate('query', occurrenceQuery), (c) =>
    c.json(listOccurrences(c.var.db, c.req.valid('query'), today())),
  )
  .get('/occurrences/:id', param, (c) =>
    c.json(readOccurrence(c.var.db, c.req.valid('param').id, today())),
  )
  .patch('/occurrences/:id', param, validate('json', occurrenceUpdate), async (c) => {
    const { id } = c.req.valid('param');
    await announce(c.var.db, updateOccurrence(c.var.db, id, c.req.valid('json')));
    return c.json(readOccurrence(c.var.db, id, today()));
  })
  .get('/occurrences/:id/payments', param, validate('query', paymentQuery), (c) =>
    c.json(findPayments(c.var.db, c.req.valid('param').id, c.req.valid('query').text)),
  )
  .get('/transactions/:id', param, (c) =>
    c.json(findOccurrences(c.var.db, c.req.valid('param').id, today())),
  )
  .post('/occurrences/:id/pay', param, validate('json', occurrencePayment), async (c) => {
    const { id } = c.req.valid('param');
    const { db } = c.var;
    const { newIds, changedIds, undo } = payOccurrence(db, id, c.req.valid('json'));
    const transactionIds = [...newIds, ...changedIds];
    await emit('transactions.changed', { db, transactionIds, newIds, source: 'manual' });
    return c.json<PaidOccurrence>({ ...readOccurrence(db, id, today()), undo });
  })
  .post('/occurrences/:id/link', param, validate('json', occurrenceLink), async (c) => {
    const { id } = c.req.valid('param');
    const { transactionId } = c.req.valid('json');
    await announce(c.var.db, linkTransaction(c.var.db, id, transactionId));
    return c.json(readOccurrence(c.var.db, id, today()));
  })
  .post('/occurrences/:id/unlink', param, validate('query', occurrenceUnlink), async (c) => {
    const { id } = c.req.valid('param');
    const { transactionId } = c.req.valid('query');
    await announce(c.var.db, unlinkTransaction(c.var.db, id, transactionId));
    return c.json(readOccurrence(c.var.db, id, today()));
  })
  .post('/occurrences/:id/dismiss', param, (c) => {
    const { id } = c.req.valid('param');
    dismissOccurrence(c.var.db, id);
    return c.json(readOccurrence(c.var.db, id, today()));
  })
  .post('/occurrences/:id/restore', param, async (c) => {
    const { id } = c.req.valid('param');
    await announce(c.var.db, restoreOccurrence(c.var.db, id));
    return c.json(readOccurrence(c.var.db, id, today()));
  })
  .get('/:id', param, (c) => c.json(readSeries(c.var.db, c.req.valid('param').id, today())))
  .patch('/:id', param, validate('json', seriesUpdate), async (c) => {
    const { id } = c.req.valid('param');
    await announce(c.var.db, updateSeries(c.var.db, id, c.req.valid('json'), today()));
    return c.json(readSeries(c.var.db, id, today()));
  })
  .post('/:id/end', param, async (c) => {
    const { id } = c.req.valid('param');
    await announce(c.var.db, endSeries(c.var.db, id, today()));
    return c.json(readSeries(c.var.db, id, today()));
  })
  .delete('/:id', param, async (c) => {
    await announce(c.var.db, deleteSeries(c.var.db, c.req.valid('param').id));
    return c.body(null, 204);
  });
