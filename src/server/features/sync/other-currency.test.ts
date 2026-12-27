import { eq, isNull } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../../../db/client.ts';
import { transactionExternalIds, transactions } from '../../../db/schema/index.ts';
import type { SyncConnection, WaitingRows } from '../../../shared/sync.ts';
import { addAccount, createTestDb, requester, testApp } from '../../lib/testing.ts';
import {
  changeTransaction,
  removeTransaction,
  restoreTransactions,
} from '../transactions/write.ts';
import { configureSync } from './setup.ts';
import { answerSigns, fakeBridge, seconds, setupToken } from './testing.ts';

let db: Database;
let call: ReturnType<typeof requester>;
let bridge: ReturnType<typeof fakeBridge>;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-03-10T16:00:00Z'), toFake: ['Date'] });
  db = createTestDb();
  call = requester(testApp({ db }).app, '/api');
  bridge = fakeBridge();
  configureSync({ http: bridge.http });
});
afterEach(() => {
  configureSync({ http: null });
  vi.useRealTimers();
});

type Sent = Record<string, unknown>;
const at = (date: string) => seconds(`${date}T12:00:00Z`);
const posted = (id: string, date: string, amount: string, description = 'CAFE'): Sent => ({
  ...{ id, posted: at(date), amount, description },
});
const pending = (id: string, date: string, amount: string, description = 'CAFE'): Sent => ({
  ...{ id, posted: 0, transacted_at: at(date), pending: true, amount, description },
});
const sends = (...rows: Sent[]) => {
  Object.assign(bridge.set.accounts[0] ?? {}, { transactions: rows });
};
const days = (count: number) => vi.setSystemTime(Date.now() + count * 86_400_000);

async function ok(method: string, path: string, json?: object) {
  const { status, body } = await call(method, path, json);
  expect([200, 201], JSON.stringify(body)).toContain(status);
  return body;
}
const linkOf = ({ links }: SyncConnection) =>
  links.find(({ name }) => name.startsWith('Chequing')) ?? expect.fail();
const sync = ({ id }: SyncConnection): Promise<SyncConnection> =>
  ok('POST', `/sync/connections/${id}/sync`);
const agree = async (connection: SyncConnection) => {
  const path = `/sync/links/${linkOf(connection).id}`;
  await answerSigns(call, path);
  const { reading }: WaitingRows = await ok('GET', `${path}/waiting`);
  return ok('PATCH', path, { checkedFor: reading });
};
/** The rows of the first sync are imported. Another row keeps each answer from being empty. */
const other = posted('T0', '2026-03-09', '-1.00', 'BAKERY');
async function started(...rows: Sent[]): Promise<SyncConnection> {
  const { id: accountId } = addAccount(db);
  const token = { provider: 'simplefin', credential: setupToken };
  const connection = await ok('POST', '/sync/connections', token);
  await ok('PUT', `/sync/links/${linkOf(connection).id}/mapping`, { to: 'account', accountId });
  sends(other, ...rows);
  await sync(connection);
  await agree(connection);
  return connection;
}
const live = () =>
  db
    .select()
    .from(transactions)
    .where(isNull(transactions.deletedAt))
    .orderBy(transactions.amount)
    .all();

const cafe = pending('P1', '2026-03-10', '-4.50');
const paid = (id: string, day = '2026-03-11', amount = '-4.50') => posted(id, day, amount);
const only = () => live().find(({ amount }) => amount !== -100) ?? expect.fail('Nothing is there');
const errorsOf = ({ runs }: SyncConnection) => runs[0]?.errors.map(({ message }) => message) ?? [];
const next = async (connection: SyncConnection, ...rows: Sent[]) => {
  days(1);
  sends(other, ...rows);
  return sync(connection);
};
const settle = (connection: SyncConnection, transactionId: string, action: 'add' | 'leave') =>
  call('POST', `/sync/links/${linkOf(connection).id}/posted`, { transactionId, action });

/** Starts with these rows, and moves the transaction of the first one to an account in US dollars. */
async function moved(row: Sent = cafe) {
  const connection = await started(row);
  const { id, accountId } = only();
  const { id: dollars } = addAccount(db, { name: 'Dollars', currency: 'USD' });
  changeTransaction(db, id, { accountId: dollars });
  return { connection, id, accountId, dollars, before: read(id) };
}
const read = (id: string) => ({
  row: db.select().from(transactions).where(eq(transactions.id, id)).get(),
  ids: db
    .select()
    .from(transactionExternalIds)
    .where(eq(transactionExternalIds.transactionId, id))
    .all(),
});
const asked = (connection: SyncConnection) => linkOf(connection).otherCurrency;
const others = (id: string) =>
  live().flatMap((row) => (row.id === id || row.amount === -100 ? [] : [row]));
const says =
  /posted or corrected a transaction that you had moved to an account in another currency/;

describe('a transaction that the owner moved to another currency', () => {
  it.each([
    ['posts with another amount', cafe, paid('P1', '2026-03-11', '-5.10'), -510],
    ['posts with the same amount', cafe, paid('P1'), -450],
    ['posts under another id, the same in all else', cafe, paid('N1', '2026-03-10'), -450],
    ['changes while it is pending', cafe, pending('P1', '2026-03-10', '-5.10'), -510],
    ['is corrected', paid('P1', '2026-03-10'), paid('P1', '2026-03-10', '-5.10'), -510],
  ])('stays as it is when it %s, and the owner is asked once', async (_, first, row, amount) => {
    const { connection, id, before } = await moved(first);
    const after = await next(connection, row);
    expect(read(id)).toEqual(before);
    expect(others(id)).toEqual([]);
    expect(asked(after)).toMatchObject([{ id, amount, name: 'CAFE' }]);
    expect(errorsOf(after)).toEqual([expect.stringMatching(says)]);

    const later = await next(connection, row);
    expect(asked(later), 'still the same question').toHaveLength(1);
    expect(errorsOf(later)).toEqual([]);
    expect(read(id)).toEqual(before);

    expect((await settle(connection, id, 'leave')).status).toBe(200);
    for (let day = 0; day < 3; day += 1) {
      const settled = await next(connection, row);
      expect([asked(settled), linkOf(settled).vanished, errorsOf(settled)]).toEqual([[], [], []]);
    }
    expect(read(id).row).toEqual(before.row);
    expect(others(id)).toEqual([]);
    expect((await settle(connection, id, 'leave')).status).toBe(409);
  });

  it.each([
    ['another amount', paid('P1', '2026-03-11', '-5.10'), -510],
    ['the same day and amount', paid('P1', '2026-03-10'), -450],
  ])('has the row beside it once the owner adds that, with %s', async (_, row, amount) => {
    const { connection, id, accountId, before } = await moved();
    await next(connection, row);
    expect((await settle(connection, id, 'add')).status).toBe(200);
    expect(others(id)).toMatchObject([{ accountId, amount, status: 'cleared' }]);
    expect(read(id).row).toEqual(before.row);
    const again = await next(connection, row);
    expect([asked(again), errorsOf(again)]).toEqual([[], []]);
    const corrected = await next(connection, { ...row, amount: '-6.00' });
    expect(asked(corrected)).toEqual([]);
    expect(others(id), 'the correction is for the added one').toMatchObject([{ amount: -600 }]);
    expect(read(id).row).toEqual(before.row);
  });

  it('is asked about with the latest that the bank sent', async () => {
    const { connection, id, before } = await moved();
    await next(connection, paid('N1', '2026-03-10'));
    const after = await next(connection, paid('N1', '2026-03-10', '-5.10'));
    expect(asked(after)).toMatchObject([{ id, amount: -510 }]);
    expect(linkOf(after).posted).toEqual([]);
    expect(read(id)).toEqual(before);
    expect(others(id)).toEqual([]);
  });

  it('holds up no other row', async () => {
    const { connection, id } = await moved();
    const books = posted('T5', '2026-03-11', '-8.00', 'BOOKS');
    const after = await next(connection, paid('P1'), books);
    expect(after.runs[0]).toMatchObject({ added: 1, waiting: 0 });
    expect(others(id)).toMatchObject([{ amount: -800 }]);
  });

  it.each([
    ['a posting', cafe, paid('P1', '2026-03-11', '-5.10')],
    ['a correction', paid('P1', '2026-03-10'), paid('P1', '2026-03-10', '-5.10')],
  ])('gets %s after all when the owner moves it back', async (_, first, row) => {
    const { connection, id, accountId } = await moved(first);
    await next(connection, row);
    changeTransaction(db, id, { accountId });
    const after = await next(connection, row);
    expect(read(id).row).toMatchObject({ amount: -510, status: 'cleared' });
    expect(asked(after)).toEqual([]);
    expect(others(id)).toEqual([]);
  });

  it('is no question any more once the owner deletes it', async () => {
    const { connection, id } = await moved();
    await next(connection, paid('P1', '2026-03-11', '-5.10'));
    removeTransaction(db, id);
    const before = read(id);
    const after = await next(connection, paid('P1', '2026-03-11', '-5.10'));
    expect([asked(after), linkOf(after).posted]).toEqual([[], []]);
    expect(read(id)).toEqual(before);
    expect(others(id)).toEqual([]);
  });

  it('comes back from the bin as it was, and is asked about then', async () => {
    const { connection, id, before } = await moved();
    removeTransaction(db, id);
    const after = await next(connection, paid('N1', '2026-03-10'));
    expect(linkOf(after).posted).toMatchObject([{ id }]);
    restoreTransactions(db, [id]);
    const back = await next(connection, paid('N1', '2026-03-10'));
    expect([linkOf(back).posted, asked(back)]).toMatchObject([[], [{ id }]]);
    expect(read(id).row).toMatchObject({ status: 'pending', amount: before.row?.amount });
  });
});

it.each([
  ['posted', cafe, paid('P1', '2026-03-11', '-5.10')],
  ['corrected', paid('P1', '2026-03-10'), paid('P1', '2026-03-10', '-5.10')],
])(
  'one that is in another account of the same currency is %s by the bank',
  async (_, first, row) => {
    const connection = await started(first);
    const { id } = only();
    const { id: accountId } = addAccount(db, { name: 'Savings' });
    changeTransaction(db, id, { accountId });
    await next(connection, row);
    expect(read(id).row).toMatchObject({ accountId, amount: -510, status: 'cleared' });
    expect(others(id)).toEqual([]);
  },
);
