import { Hono } from 'hono';
import { z } from 'zod';
import { idSchema } from '../../../shared/ids.ts';
import {
  kindUpdate,
  noticeListQuery,
  noticesRead,
  noticeUpdate,
  pauseUpdate,
  type UnreadCount,
} from '../../../shared/notifications.ts';
import { registerListener } from '../../lib/hooks.ts';
import { checkNotices, registerNoticeKind } from '../../lib/notices.ts';
import { validate } from '../../lib/validate.ts';
import { largeDeposit, largeExpense } from './kinds/large-amounts.ts';
import { lowBalance } from './kinds/low-balance.ts';
import { projectedLowBalance } from './kinds/projected-low-balance.ts';
import { uncategorised } from './kinds/uncategorised.ts';
import {
  countUnread,
  listNotices,
  markNotice,
  markReadUpTo,
  readNoticeSettings,
  setPaused,
  updateKind,
} from './service.ts';

registerNoticeKind(largeExpense);
registerNoticeKind(largeDeposit);
registerNoticeKind(lowBalance);
registerNoticeKind(projectedLowBalance);
registerNoticeKind(uncategorised);

registerListener(
  'transactions.changed',
  ({ db, transactionIds }) => void checkNotices(db, { transactionIds }),
  { name: 'notifications.check', phase: 'notify' },
);
registerListener('daily', ({ db }) => void checkNotices(db, { isDaily: true }), {
  name: 'notifications.check',
  phase: 'notify',
});

export const notificationsRoutes = new Hono()
  .get('/', validate('query', noticeListQuery), (c) =>
    c.json(listNotices(c.var.db, c.req.valid('query'))),
  )
  .get('/unread', (c) => c.json<UnreadCount>({ count: countUnread(c.var.db) }))
  .post('/read', validate('json', noticesRead), (c) => {
    markReadUpTo(c.var.db, c.req.valid('json').upTo);
    return c.body(null, 204);
  })
  .get('/settings', (c) => c.json(readNoticeSettings(c.var.db)))
  .patch('/settings', validate('json', pauseUpdate), (c) => {
    setPaused(c.var.db, c.req.valid('json').isPaused);
    return c.json(readNoticeSettings(c.var.db));
  })
  .patch(
    '/settings/:kind',
    validate('param', z.object({ kind: z.string() })),
    validate('json', kindUpdate),
    (c) => c.json(updateKind(c.var.db, c.req.valid('param').kind, c.req.valid('json'))),
  )
  .patch(
    '/:id',
    validate('param', z.object({ id: idSchema })),
    validate('json', noticeUpdate),
    (c) => c.json(markNotice(c.var.db, c.req.valid('param').id, c.req.valid('json').isRead)),
  );
