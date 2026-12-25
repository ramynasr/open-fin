import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Db } from '../../../db/client.ts';
import { accounts } from '../../../db/schema/index.ts';
import type { NoticeList, NoticeSettings } from '../../../shared/notifications.ts';
import { checkNotices } from '../../lib/notices.ts';
import { addAccount, addTransaction, requester, testApp } from '../../lib/testing.ts';

let db: Db;
let call: ReturnType<typeof requester>;
let accountId: string;
const goTo = (date: string) => vi.setSystemTime(new Date(`${date}T12:00:00`));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-01T12:00:00') });
  const made = testApp();
  db = made.db;
  call = requester(made.app, '/api');
  accountId = addAccount(db).id;
  // The first look only learns how things are.
  checkNotices(db);
});
afterEach(() => {
  vi.useRealTimers();
});

const add = async (expectedDate: string) =>
  (
    await call('POST', '/refunds', {
      ...{ payeeName: 'Left Radish Shoes', amount: 8000, accountId, expectedDate },
    })
  ).body;
async function toldOn(date: string) {
  goTo(date);
  checkNotices(db, { isDaily: true });
  const { items } = (await call('GET', '/notifications')).body as NoticeList;
  return items.filter(({ kind }) => kind === 'refund_overdue');
}

it('tells once that a refund has not come, from the day after', async () => {
  await add('2026-03-05');
  expect(await toldOn('2026-03-05')).toEqual([]);
  expect(await toldOn('2026-03-06')).toMatchObject([
    {
      title: 'Refund overdue: Left Radish Shoes',
      text: [{ amount: 8000, currency: 'CAD' }, ' was expected on ', { date: '2026-03-05' }],
      link: '/calendar/refunds',
    },
  ]);
  expect(await toldOn('2026-03-07')).toHaveLength(1);
});

it('tells it later when the server was off, and again for a new day', async () => {
  const { id, version } = await add('2026-03-05');
  expect(await toldOn('2026-04-20')).toHaveLength(1);
  await call('PATCH', `/refunds/${id}`, { version, expectedDate: '2026-04-25' });
  expect(await toldOn('2026-04-25')).toHaveLength(1);
  expect(await toldOn('2026-04-26')).toHaveLength(2);
});

it('says nothing of one that came, or was overdue when it was entered', async () => {
  const { id, version } = await add('2026-03-05');
  await add('2026-02-20');
  const { id: transactionId } = addTransaction(db, { accountId, amount: 8000, date: '2026-03-04' });
  goTo('2026-03-04');
  await call('POST', `/refunds/${id}/link`, { transactionId, version });
  expect(await toldOn('2026-03-20')).toEqual([]);
});

it('says nothing of one in a closed account', async () => {
  await add('2026-03-05');
  const closedAt = '2026-03-03T17:00:00.000Z';
  db.update(accounts).set({ closedAt }).where(eq(accounts.id, accountId)).run();
  expect(await toldOn('2026-03-20')).toEqual([]);
});

it('waits as long as the owner wants', async () => {
  await add('2026-03-05');
  const { kinds } = (await call('GET', '/notifications/settings')).body as NoticeSettings;
  const version = kinds.find(({ id }) => id === 'refund_overdue')?.version;
  const change = { settings: { days: 10 }, version };
  expect((await call('PATCH', '/notifications/settings/refund_overdue', change)).status).toBe(200);
  expect(await toldOn('2026-03-14')).toEqual([]);
  expect(await toldOn('2026-03-15')).toHaveLength(1);
});

it('says nothing of a day that was over when the refund was moved to it', async () => {
  const { id, version } = await add('2026-03-20');
  goTo('2026-03-10');
  const move = { version, expectedDate: '2026-03-05' };
  const { body: moved } = await call('PATCH', `/refunds/${id}`, move);
  expect(await toldOn('2026-03-19')).toEqual([]);
  // Another day is news again, and a change of something else does not keep it from being told.
  const next = { version: moved.version, expectedDate: '2026-03-25' };
  const { body: later } = await call('PATCH', `/refunds/${id}`, next);
  goTo('2026-03-26');
  await call('PATCH', `/refunds/${id}`, { version: later.version, notes: 'They were called' });
  expect(await toldOn('2026-03-26')).toHaveLength(1);
});
