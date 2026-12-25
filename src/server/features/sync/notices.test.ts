import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { NoticeList } from '../../../shared/notifications.ts';
import type { SyncConnection } from '../../../shared/sync.ts';
import { checkNotices } from '../../lib/notices.ts';
import { addAccount, createTestDb, requester, testApp } from '../../lib/testing.ts';
import { syncAndImportDaily } from './import.ts';
import { configureSync } from './setup.ts';
import { answerSigns, fakeBridge, secrets, setupToken } from './testing.ts';

let db: ReturnType<typeof createTestDb>;
let call: ReturnType<typeof requester>;
let bridge: ReturnType<typeof fakeBridge>;
let connection: SyncConnection;

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2026-03-10T16:00:00Z'), toFake: ['Date'] });
  db = createTestDb();
  call = requester(testApp({ db }).app, '/api');
  bridge = fakeBridge();
  configureSync({ http: bridge.http });
  const token = { provider: 'simplefin', credential: setupToken };
  connection = (await call('POST', '/sync/connections', token)).body;
  const { id = '' } = connection.links.find(({ name }) => name.startsWith('Chequing')) ?? {};
  const { id: accountId } = addAccount(db);
  await call('PUT', `/sync/links/${id}/mapping`, { to: 'account', accountId });
  // The first look of a kind only learns how things are.
  checkNotices(db);
});
afterEach(() => {
  configureSync({ http: null });
  vi.useRealTimers();
});

const told = async () => {
  const { items } = (await call('GET', '/notifications')).body as NoticeList;
  return items.filter(({ kind }) => kind === 'sync_failure');
};
const later = (hours: number) => vi.setSystemTime(Date.now() + hours * 3_600_000);
const daily = async (date: string) => {
  later(1);
  await syncAndImportDaily({ db, date }).catch(() => {});
};
const answers = (status: number | null) => {
  bridge.answer = status === null ? null : () => ({ status, body: '' });
};
const syncNow = () => call('POST', `/sync/connections/${connection.id}/sync`);

it('comes once for failures that go on, and again when they begin anew', async () => {
  answers(500);
  await daily('2026-03-10');
  await daily('2026-03-10');
  expect(await told(), 'it can still pass by itself').toEqual([]);
  await daily('2026-03-10');
  expect(await told()).toMatchObject([
    {
      ...{ title: 'bridge.example does not sync', link: '/settings/connections' },
      text: [expect.any(String), ' This began on ', { date: '2026-03-10' }, '.'],
    },
  ]);
  later(24);
  await daily('2026-03-11');
  checkNotices(db, { isDaily: true });
  expect(await told()).toHaveLength(1);

  answers(null);
  await syncNow();
  answers(500);
  for (const day of ['2026-03-12', '2026-03-13', '2026-03-14']) {
    later(24);
    await daily(day);
  }
  expect(await told()).toHaveLength(2);
});

it('comes at once when only the owner can help, and never says the secret', async () => {
  answers(403);
  await syncNow();
  expect(await told()).toHaveLength(1);
  for (const secret of secrets) expect(JSON.stringify(await told())).not.toContain(secret);
});

it('says nothing about failures of syncs by hand, which the owner sees', async () => {
  answers(500);
  for (let count = 0; count < 4; count += 1) await syncNow();
  expect(await told()).toEqual([]);
});

it('comes when what the bank sent cannot be imported', async () => {
  await syncNow();
  const { id = '' } = connection.links.find(({ name }) => name.startsWith('Chequing')) ?? {};
  await answerSigns(call, `/sync/links/${id}`);
  const { reading } = (await call('GET', `/sync/links/${id}/waiting`)).body;
  db.$client.exec(`create trigger broken before update of import_batch_id on sync_runs
    begin select raise(abort, 'no room'); end`);
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  await call('PATCH', `/sync/links/${id}`, { checkedFor: reading });
  await syncNow();
  await syncNow();
  log.mockRestore();
  expect(await told()).toMatchObject([
    { text: { 0: expect.stringContaining('could not be added') } },
  ]);
});
