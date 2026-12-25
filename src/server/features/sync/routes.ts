import { Hono } from 'hono';
import { z } from 'zod';
import { idSchema } from '../../../shared/ids.ts';
import {
  connectionCreate,
  connectionRelink,
  linkMapping,
  linkUpdate,
  postedUpdate,
  vanishedUpdate,
} from '../../../shared/sync.ts';
import { emit, registerListener } from '../../lib/hooks.ts';
import { checkNotices, registerNoticeKind } from '../../lib/notices.ts';
import { validate } from '../../lib/validate.ts';
import { importWaiting, syncAndImportDaily } from './import.ts';
import { syncFailure } from './notices.ts';
import { settlePosted } from './posted.ts';
import { ProviderError } from './provider.ts';
import { runSync } from './run.ts';
import {
  connect,
  findLink,
  listAccounts,
  mapLink,
  readConnection,
  readOverview,
  readWaiting,
  refuse,
  relink,
  updateLink,
} from './service.ts';
import { findConnection, hasBudget, removeConnection } from './store.ts';
import { settleVanished } from './vanished.ts';

registerListener('daily', syncAndImportDaily, { name: 'sync', phase: 'fetch' });
registerNoticeKind(syncFailure);

const param = validate('param', z.object({ id: idSchema }));

export const syncRoutes = new Hono()
  .get('/', (c) => c.json(readOverview(c.var.db)))
  .post('/connections', validate('json', connectionCreate), async (c) =>
    c.json(await connect(c.var.db, c.req.valid('json')), 201),
  )
  .delete('/connections/:id', param, (c) => {
    removeConnection(c.var.db, c.req.valid('param').id);
    return c.body(null, 204);
  })
  .post('/connections/:id/relink', param, validate('json', connectionRelink), async (c) => {
    const { id } = c.req.valid('param');
    return c.json(await relink(c.var.db, id, c.req.valid('json').credential));
  })
  /** Looks for accounts that were added at the provider. */
  .post('/connections/:id/accounts', param, async (c) => {
    const { db } = c.var;
    const { id } = c.req.valid('param');
    if (!hasBudget(findConnection(db, id), 'manual')) refuse(new ProviderError('budget'));
    await listAccounts(db, id);
    return c.json(readConnection(db, id));
  })
  /** Answers with the connection also when the sync failed: that is in its history. */
  .post('/connections/:id/sync', param, async (c) => {
    const { id } = c.req.valid('param');
    await runSync(c.var.db, id, 'manual');
    await importWaiting(c.var.db, id);
    checkNotices(c.var.db, { only: [syncFailure.id] });
    return c.json(readConnection(c.var.db, id));
  })
  .put('/links/:id/mapping', param, validate('json', linkMapping), (c) =>
    c.json(mapLink(c.var.db, c.req.valid('param').id, c.req.valid('json'))),
  )
  /** What the owner agrees with is imported at once. */
  .patch('/links/:id', param, validate('json', linkUpdate), async (c) => {
    const { db } = c.var;
    const { id } = updateLink(db, c.req.valid('param').id, c.req.valid('json'));
    await importWaiting(db, id);
    return c.json(readConnection(db, id));
  })
  /** For a pending transaction that the bank no longer has and that the owner has worked on. */
  .post('/links/:id/vanished', param, validate('json', vanishedUpdate), async (c) => {
    const { db } = c.var;
    const { id } = c.req.valid('param');
    const transactionIds = settleVanished(db, id, c.req.valid('json'));
    if (transactionIds.length > 0) {
      await emit('transactions.changed', { db, transactionIds, source: 'manual' });
    }
    return c.json(readConnection(db, findLink(db, id).connectionId));
  })
  /** For what posted after the owner had deleted it as pending. */
  .post('/links/:id/posted', param, validate('json', postedUpdate), async (c) => {
    const { db } = c.var;
    const { id } = c.req.valid('param');
    const { connectionId } = findLink(db, id);
    const transactionIds = settlePosted(db, id, c.req.valid('json'));
    if (transactionIds.length > 0) {
      await emit('transactions.changed', { db, transactionIds, source: 'manual' });
    }
    // When the transaction itself is gone, the row is imported as a new one.
    await importWaiting(db, connectionId);
    return c.json(readConnection(db, connectionId));
  })
  .get('/links/:id/waiting', param, (c) => c.json(readWaiting(c.var.db, c.req.valid('param').id)));
