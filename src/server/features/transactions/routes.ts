import { Hono } from 'hono';
import { z } from 'zod';
import { today } from '../../../shared/dates.ts';
import { filterQuery } from '../../../shared/filters.ts';
import { idSchema } from '../../../shared/ids.ts';
import { savedFilterCreate, savedFilterUpdate } from '../../../shared/saved-filters.ts';
import {
  type BulkRestoration,
  type BulkResult,
  type BulkUndone,
  bulkDelete,
  bulkRestore,
  bulkUndo,
  bulkUpdate,
  exportName,
  exportSelected,
  type PurgeResult,
  purgeInput,
  type RestoredTransaction,
  transactionCreate,
  transactionListQuery,
  transactionTotalsQuery,
  transactionUpdate,
} from '../../../shared/transactions.ts';
import { emit, emitChanged } from '../../lib/hooks.ts';
import { validate } from '../../lib/validate.ts';
import { listDeleted, purgeDeleted } from './bin.ts';
import { checkRemoval, removeInBulk } from './bulk.ts';
import { changeForUndo, undoChange } from './bulk-undo.ts';
import { exportTarget, exportTransactions } from './export.ts';
import { readSides } from './links.ts';
import {
  ledgerFilterOf,
  listTransactions,
  readTransaction,
  recentTransactions,
  totalTransactions,
} from './read.ts';
import {
  createSavedFilter,
  deleteSavedFilter,
  listSavedFilters,
  updateSavedFilter,
} from './saved.ts';
import {
  addTransaction,
  changeTransaction,
  removeTransaction,
  restoreTransactions,
} from './write.ts';

const param = validate('param', z.object({ id: idSchema }));

const fileHeaders = () => ({
  'Content-Type': 'text/csv; charset=utf-8',
  'Content-Disposition': `attachment; filename="${exportName(today())}"`,
  'Cache-Control': 'no-store',
});

// Later features react to a change, for example to match a bill, so read the answer afterwards.
export const transactionsRoutes = new Hono()
  .get('/', validate('query', transactionListQuery.and(filterQuery)), (c) => {
    const { sort, order, cursor, limit, ...filter } = c.req.valid('query');
    return c.json(listTransactions(c.var.db, filter, { sort, order, cursor, limit }));
  })
  .get('/totals', validate('query', transactionTotalsQuery.and(filterQuery)), (c) =>
    c.json(totalTransactions(c.var.db, c.req.valid('query'))),
  )
  .get('/recent', (c) => c.json(recentTransactions(c.var.db)))
  .get('/export', validate('query', transactionTotalsQuery.and(filterQuery)), (c) => {
    const filter = ledgerFilterOf(c.req.valid('query'));
    return c.body(exportTransactions(c.var.db, filter), 200, fileHeaders());
  })
  .post('/export', validate('json', exportSelected), (c) =>
    c.body(exportTarget(c.var.db, c.req.valid('json').target), 200, fileHeaders()),
  )
  .get('/saved', (c) => c.json(listSavedFilters(c.var.db)))
  .post('/saved', validate('json', savedFilterCreate), (c) =>
    c.json(createSavedFilter(c.var.db, c.req.valid('json')), 201),
  )
  .patch('/saved/:id', param, validate('json', savedFilterUpdate), (c) => {
    updateSavedFilter(c.var.db, c.req.valid('param').id, c.req.valid('json'));
    return c.body(null, 204);
  })
  .delete('/saved/:id', param, (c) => {
    deleteSavedFilter(c.var.db, c.req.valid('param').id);
    return c.body(null, 204);
  })
  .post('/', validate('json', transactionCreate), async (c) => {
    const { db } = c.var;
    const values = c.req.valid('json');
    const ids = addTransaction(db, values);
    // Rules for entries by hand are not for the other side of a transfer that was there already.
    const links = [values, ...(values.parts ?? [])].map(({ transfer }) => transfer);
    const lineIds = links.flatMap((link) => (link && 'lineId' in link ? link.lineId : []));
    const sides = [...readSides(db, lineIds).values()];
    const linked = new Set(sides.map(({ transactionId }) => transactionId));
    const newIds = ids.filter((id) => !linked.has(id));
    const transactionIds = [...newIds, ...linked];
    await emit('transactions.changed', { db, transactionIds, newIds, source: 'manual' });
    return c.json(readTransaction(db, ids[0] as string), 201);
  })
  .post('/bulk', validate('json', bulkUpdate), async (c) => {
    const { target, changes } = c.req.valid('json');
    const { changedIds, ...counts } = changeForUndo(c.var.db, target, changes);
    await emitChanged(c.var.db, changedIds);
    return c.json<BulkResult>({ changed: changedIds.length, ...counts });
  })
  .post('/bulk/undo', validate('json', bulkUndo), async (c) => {
    const { changedIds, stayed } = undoChange(c.var.db, c.req.valid('json'));
    await emitChanged(c.var.db, changedIds);
    return c.json<BulkUndone>({ changed: changedIds.length, stayed });
  })
  .post('/bulk/delete', validate('json', bulkDelete), async (c) => {
    const deletion = removeInBulk(c.var.db, c.req.valid('json').target);
    await emitChanged(c.var.db, deletion.ids);
    return c.json(deletion);
  })
  .post('/bulk/delete/check', validate('json', bulkDelete), (c) =>
    c.json(checkRemoval(c.var.db, c.req.valid('json').target)),
  )
  .post('/bulk/restore', validate('json', bulkRestore), async (c) => {
    const { changedIds, unlinkedIds } = restoreTransactions(c.var.db, c.req.valid('json').ids);
    await emitChanged(c.var.db, changedIds);
    return c.json<BulkRestoration>({ changed: changedIds.length, unlinked: unlinkedIds.length });
  })
  .get('/deleted', (c) => c.json(listDeleted(c.var.db)))
  .post('/deleted/purge', validate('json', purgeInput), async (c) => {
    const { purgedIds, kept } = purgeDeleted(c.var.db, c.req.valid('json').ids);
    await emitChanged(c.var.db, purgedIds);
    return c.json<PurgeResult>({ purged: purgedIds.length, kept });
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
