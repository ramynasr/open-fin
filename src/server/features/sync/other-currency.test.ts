import { eq, isNull } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../../../db/client.ts';
import { importBatches, transactionExternalIds, transactions } from '../../../db/schema/index.ts';
import type { SyncConnection, WaitingRows } from '../../../shared/sync.ts';
import { addAccount, createTestDb, requester, testApp } from '../../lib/testing.ts';
import * as commit from '../imports/commit.ts';
import {
  changeTransaction,
  removeTransaction,
  restoreTransactions,
} from '../transactions/write.ts';
import { configureSync } from './setup.ts';
import { changeState } from './store.ts';
import { accessUrl, answerSigns, fakeBridge, seconds, setupToken } from './testing.ts';

// One test has something else happen just before an import is saved.
vi.mock(import('../imports/commit.ts'), async (load) => {
  const actual = await load();
  return { ...actual, commitBatch: vi.fn(actual.commitBatch) };
});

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

const moveTo = async ({ id }: SyncConnection, host: string) => {
  const answers = [{ status: 200, body: accessUrl.replace('bridge.example', host) }];
  bridge.answer = () => answers.shift() ?? { status: 200, body: JSON.stringify(bridge.set) };
  await ok('POST', `/sync/connections/${id}/relink`, { credential: setupToken });
  bridge.answer = null;
};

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

const amounts = (id: string) => others(id).map(({ amount }) => amount);

describe('a question about one that was moved', () => {
  it('and is answered with "Add" takes no other purchase for the row', async () => {
    const { connection, id } = await moved();
    const lunch = pending('P2', '2026-03-11', '-20.00');
    await next(connection, paid('P1', '2026-03-11', '-5.10'), lunch);
    expect(others(id)).toMatchObject([{ amount: -2000, status: 'pending' }]);
    const [{ id: lunchId } = expect.fail()] = others(id);
    await settle(connection, id, 'add');
    const both = [
      { id: lunchId, amount: -2000, status: 'pending' },
      { amount: -510, status: 'cleared' },
    ];
    expect(others(id)).toMatchObject(both);
    await next(connection, paid('P1', '2026-03-11', '-5.10'), lunch);
    expect(others(id)).toMatchObject(both);
  });

  it('is not given to another purchase when the bank corrects the row', async () => {
    const { connection, id } = await moved();
    await next(connection, paid('N1', '2026-03-10'), pending('P2', '2026-03-10', '-20.00'));
    const after = await next(connection, paid('N1', '2026-03-10', '-5.10'));
    expect(asked(after)).toMatchObject([{ id, amount: -510 }]);
    expect(others(id)).toMatchObject([{ amount: -2000, status: 'pending' }]);
  });

  it('is no second question about one that was deleted, after "Add"', async () => {
    const { connection, id } = await moved();
    await next(connection, cafe, pending('P2', '2026-03-10', '-20.00'));
    removeTransaction(db, others(id)[0]?.id ?? '');
    await next(connection, paid('P1', '2026-03-11', '-5.10'));
    const { body } = await settle(connection, id, 'add');
    expect(linkOf(body).posted).toEqual([]);
    expect(amounts(id)).toEqual([-510]);
  });

  it('gives the id to the added row only, after the owner turned the amounts round', async () => {
    const { connection, id } = await moved();
    await next(connection, cafe, pending('P2', '2026-03-10', '5.10'));
    const [{ id: lunch } = expect.fail()] = others(id);
    const path = `/sync/links/${linkOf(connection).id}`;
    await ok('PATCH', path, { amounts: { host: 'bridge.example', isInverted: true } });
    const row = paid('P1', '2026-03-11', '5.10');
    await next(connection, row);
    const { reading }: WaitingRows = await ok('GET', `${path}/waiting`);
    expect(asked(await ok('PATCH', path, { checkedFor: reading }))).toMatchObject([{ id }]);
    await settle(connection, id, 'add');
    expect(amounts(id)).toEqual([-510, 510]);
    expect(read(lunch).ids.map(({ externalId }) => externalId)).toEqual([
      expect.stringMatching(/P2$/),
    ]);
  });

  it.each([
    ['corrects', paid('P1', '2026-03-10', '-5.10')],
    ['posts', pending('P1', '2026-03-10', '-5.10')],
  ])('is asked when the bank %s it to look the same as another purchase', async (_, first) => {
    const connection = await started(first, paid('P2', '2026-03-10'));
    const it = live().find(({ id }) => read(id).ids.some((own) => own.externalId.endsWith('P1')));
    const { id } = it ?? expect.fail();
    changeTransaction(db, id, { accountId: addAccount(db, { currency: 'USD' }).id });
    const before = read(id);
    const after = await next(connection, paid('P1', '2026-03-10'));
    expect(read(id)).toEqual(before);
    expect(asked(after)).toMatchObject([{ id, amount: -450 }]);
    expect(amounts(id)).toEqual([-450]);
    await settle(connection, id, 'add');
    expect([amounts(id), read(id).row]).toEqual([[-450, -450], before.row]);
  });

  it('is over when the bank takes back a correction to what another purchase looks like', async () => {
    const connection = await started(paid('P1', '2026-03-10'), paid('P2', '2026-03-10'));
    const [{ id } = expect.fail()] = live();
    changeTransaction(db, id, { accountId: addAccount(db, { currency: 'USD' }).id });
    const [{ externalId } = expect.fail()] = read(id).ids;
    const own = externalId.slice(-2);
    const before = read(id);
    expect(asked(await next(connection, paid(own, '2026-03-10', '-5.10')))).toHaveLength(1);
    expect(asked(await next(connection, paid(own, '2026-03-10')))).toEqual([]);
    expect([read(id), amounts(id)]).toEqual([before, [-450]]);
  });

  it('is not brought back from the bin by "Add"', async () => {
    const { connection, id, accountId } = await moved();
    const row = paid('T7', '2026-03-10', '-5.10');
    await next(connection, row);
    const [{ id: binned } = expect.fail()] = others(id);
    removeTransaction(db, binned);
    await next(connection, row, paid('P1', '2026-03-10', '-5.10'));
    await settle(connection, id, 'add');
    expect(others(id)).toMatchObject([{ accountId, amount: -510 }]);
    expect(others(id)[0]?.id).not.toBe(binned);
  });

  it('stays when another purchase looks the same as the transaction', async () => {
    const { connection, id, before } = await moved();
    const row = paid('P1', '2026-03-11', '-5.10');
    await next(connection, row);
    const after = await next(connection, row, paid('N2', '2026-03-10'));
    expect(asked(after)).toMatchObject([{ id, amount: -510 }]);
    expect(amounts(id), 'it comes in as any other').toEqual([-450]);
    expect(read(id)).toEqual(before);
  });

  it('is about the row with the id of the transaction, and the one before comes in', async () => {
    const { connection, id, before } = await moved();
    await next(connection, paid('N1', '2026-03-10'));
    const rows = [paid('N1', '2026-03-10'), paid('P1', '2026-03-10', '-5.10')];
    expect(asked(await next(connection, ...rows))).toMatchObject([{ id, amount: -510 }]);
    expect(amounts(id)).toEqual([-450]);
    expect(asked(await next(connection, ...rows))).toHaveLength(1);
    expect(amounts(id)).toEqual([-450]);
    expect(read(id)).toEqual(before);
  });

  it.each([
    ['another text', posted('P1', '2026-03-11', '-4.50', 'HARBOUR INN')],
    ['another amount and text', posted('P1', '2026-03-11', '-5.10', 'HARBOUR INN')],
    ['another amount nine days later', paid('P1', '2026-03-19', '-5.10')],
  ])('comes up for %s, when the owner had given the amount there', async (_, row) => {
    const { connection, id } = await moved();
    changeTransaction(db, id, { amount: -330 });
    const before = read(id);
    const after = await next(connection, row);
    expect(asked(after)).toHaveLength(1);
    expect(others(id)).toEqual([]);
    const corrected = await next(connection, { ...row, amount: '-6.00', description: 'PIER 9' });
    expect(asked(corrected)).toMatchObject([{ id, amount: -600 }]);
    expect(others(id)).toEqual([]);
    expect(read(id)).toEqual(before);
  });

  it('comes up for the id of one that is long known, with another amount and text', async () => {
    const { connection, id, before } = await moved(paid('P1', '2026-03-10'));
    changeState(db, connection.id, () => ({ handedOver: {} }));
    const after = await next(connection, posted('P1', '2026-03-11', '-5.10', 'HARBOUR INN'));
    expect(asked(after)).toMatchObject([{ id, amount: -510 }]);
    expect(read(id)).toEqual(before);
    expect(others(id)).toEqual([]);
  });

  it('goes when the bank takes its correction back', async () => {
    const { connection, id, before } = await moved(paid('P1', '2026-03-10'));
    await next(connection, paid('P1', '2026-03-10', '-5.10'));
    await next(connection, paid('P1', '2026-03-10', '-5.30'));
    const after = await next(connection, paid('P1', '2026-03-10'));
    expect([asked(after), errorsOf(after)]).toEqual([[], []]);
    expect(read(id)).toEqual(before);
    expect(others(id)).toEqual([]);
    const again = await next(connection, paid('P1', '2026-03-10', '-5.10'));
    expect(asked(again)).toMatchObject([{ id, amount: -510 }]);
  });

  it('comes up for a correction to the amount that the owner gave it there', async () => {
    const { connection, id } = await moved(paid('P1', '2026-03-10'));
    changeTransaction(db, id, { amount: -510 });
    const row = paid('P1', '2026-03-10', '-5.10');
    expect(asked(await next(connection, row))).toMatchObject([{ id, amount: -510 }]);
    await settle(connection, id, 'add');
    expect(amounts(id)).toEqual([-510]);
    const corrected = await next(connection, paid('P1', '2026-03-10', '-6.00'));
    expect([asked(corrected), amounts(id)]).toEqual([[], [-600]]);
  });

  it('leaves the latest amount when the owner moves it back', async () => {
    const { connection, id, accountId } = await moved(paid('P1', '2026-03-10'));
    await next(connection, paid('P1', '2026-03-10', '-5.10'));
    changeTransaction(db, id, { accountId });
    await next(connection, paid('P1', '2026-03-10', '-6.00'));
    expect(read(id).row).toMatchObject({ amount: -600 });
    expect(others(id)).toEqual([]);
  });

  it('cannot be answered any more once it was moved back', async () => {
    const { connection, id, accountId } = await moved();
    await next(connection, paid('P1', '2026-03-11', '-5.10'));
    changeTransaction(db, id, { accountId });
    expect((await settle(connection, id, 'add')).status).toBe(409);
    expect(others(id)).toEqual([]);
  });

  it('is the same one when another host sends the row, and is remembered there', async () => {
    const { connection, id, before } = await moved(paid('P1', '2026-03-10'));
    const row = (name: string) => paid(name, '2026-03-10', '-5.10');
    await next(connection, row('P1'));
    await moveTo(connection, 'other.example');
    sends(other, row('X1'));
    await sync(connection);
    const after = await agree(connection);
    expect([linkOf(after).posted, asked(after)]).toMatchObject([[], [{ id, amount: -510 }]]);
    expect(errorsOf(after)).toEqual([expect.stringMatching(says)]);
    expect(others(id)).toEqual([]);
    await settle(connection, id, 'leave');
    await moveTo(connection, 'third.example');
    sends(other, row('Y1'));
    await sync(connection);
    expect(asked(await agree(connection))).toEqual([]);
    expect(others(id)).toEqual([]);
    expect(read(id).row).toEqual(before.row);
  });

  /** Another host answers for the bank from now on. */
  const switched = async (connection: SyncConnection, host: string, ...rows: Sent[]) => {
    await moveTo(connection, host);
    sends(other, ...rows);
    await sync(connection);
    return agree(connection);
  };

  it.each([
    ['is deleted', true],
    ['is there too', false],
  ])('comes up for a row that looks the same as another moved one, which %s', async (_, isGone) => {
    const connection = await started(
      paid('P1', '2026-03-10', '-5.10'),
      paid('P2', '2026-03-10', '-4.50'),
    );
    const { id: accountId } = addAccount(db, { name: 'Dollars', currency: 'USD' });
    const [first, second] = [-510, -450].map(
      (amount) => live().find((row) => row.amount === amount)?.id ?? expect.fail(),
    ) as [string, string];
    for (const id of [first, second]) changeTransaction(db, id, { accountId });
    if (isGone) removeTransaction(db, second);
    const before = [read(first), read(second)];
    const after = await next(connection, paid('P1', '2026-03-10', '-4.50'));
    expect([read(first), read(second)]).toEqual(before);
    expect(asked(after)).toMatchObject([{ id: first, amount: -450 }]);
    expect(live()).toHaveLength(isGone ? 2 : 3);
  });

  it('goes when another host still has the row as it was', async () => {
    const { connection, id, before } = await moved(paid('P1', '2026-03-10'));
    await next(connection, paid('P1', '2026-03-10', '-5.10'));
    const after = await switched(connection, 'other.example', paid('X1', '2026-03-10'));
    expect([asked(after), amounts(id)]).toEqual([[], []]);
    expect(read(id).row).toEqual(before.row);
    const again = await next(connection, paid('X1', '2026-03-10', '-5.10'));
    expect(asked(again)).toMatchObject([{ id, amount: -510 }]);
    expect([read(id).row, amounts(id)]).toEqual([before.row, []]);
  });

  it('stays when another host has the row and another purchase like the transaction', async () => {
    const { connection, id, before } = await moved(paid('P1', '2026-03-10'));
    await next(connection, paid('P1', '2026-03-10', '-5.10'));
    const rows = [paid('X1', '2026-03-10', '-5.10'), paid('X2', '2026-03-10')];
    const after = await switched(connection, 'other.example', ...rows);
    expect(asked(after)).toMatchObject([{ id, amount: -510 }]);
    expect([read(id).row, amounts(id)]).toEqual([before.row, [-450]]);
  });

  it('is the same one when another host sends the row as pending', async () => {
    const { connection, id, before } = await moved();
    await next(connection, pending('P1', '2026-03-10', '-5.10'));
    const row = pending('X1', '2026-03-10', '-5.10');
    const after = await switched(connection, 'other.example', row);
    expect(asked(after)).toMatchObject([{ id, amount: -510 }]);
    expect([read(id).row, amounts(id)]).toEqual([before.row, []]);
  });

  it.each([
    ['its own first', (rows: Sent[]) => rows],
    ['its own last', (rows: Sent[]) => rows.toReversed()],
  ])('is about one row when two for the transaction change at once, %s', async (_, inOrder) => {
    const { connection, id, before } = await moved();
    await next(connection, paid('N1', '2026-03-10'));
    const changed = [paid('P1', '2026-03-11', '-5.10'), paid('N1', '2026-03-10', '-4.60')];
    const rows = inOrder(changed);
    const after = await next(connection, ...rows);
    expect(asked(after)).toMatchObject([{ id, amount: -510 }]);
    expect(errorsOf(after)).toEqual([expect.stringMatching(says)]);
    expect(amounts(id)).toEqual([-460]);
    expect(asked(await next(connection, ...rows))).toHaveLength(1);
    expect([read(id), amounts(id)]).toEqual([before, [-460]]);
  });

  it.each([
    ['posted', paid('P1', '2026-03-10'), paid('P1', '2026-03-10', '-5.10'), '-5.10'],
    ['pending', cafe, paid('N1', '2026-03-10'), '-4.50'],
    ['pending, by its own id', cafe, paid('P1', '2026-03-10'), '-4.50'],
    ['pending, with another amount', cafe, paid('P1', '2026-03-10', '-5.10'), '-5.10'],
  ])(
    'left out for one that is %s stays out beside an equal purchase',
    async (_, first, row, same) => {
      const { connection, id, before } = await moved(first);
      await next(connection, row);
      await settle(connection, id, 'leave');
      const second = paid('N2', '2026-03-10', same);
      for (let day = 0; day < 3; day += 1) {
        const after = await next(connection, row, second);
        expect([asked(after), errorsOf(after)]).toEqual([[], []]);
        expect(after.runs[0]).toMatchObject({ added: day === 0 ? 1 : 0, matched: 0 });
      }
      expect(read(id).row).toEqual(before.row);
      expect(others(id)).toMatchObject([{ amount: Math.round(Number(same) * 100) }]);
    },
  );

  it('comes up again at another host for a correction that was taken back', async () => {
    const { connection, id, before } = await moved(paid('P1', '2026-03-10'));
    await next(connection, paid('P1', '2026-03-10', '-5.10'));
    const row = paid('X1', '2026-03-10', '-5.10');
    expect(asked(await switched(connection, 'other.example', row))).toHaveLength(1);
    expect(asked(await next(connection, paid('X1', '2026-03-10')))).toEqual([]);
    expect(asked(await next(connection, row))).toMatchObject([{ id, amount: -510 }]);
    expect([read(id).row, amounts(id)]).toEqual([before.row, []]);
  });

  it('is the only one, also when the bank stops sending the row', async () => {
    const { connection, id } = await moved();
    await next(connection, paid('P1', '2026-03-11', '-5.10'));
    for (let day = 0; day < 3; day += 1) {
      const after = await next(connection);
      expect([asked(after).length, linkOf(after).vanished]).toEqual([1, []]);
    }
    await settle(connection, id, 'leave');
    await next(connection);
    expect(linkOf(await next(connection)).vanished).toMatchObject([{ id }]);
  });

  it('does not keep a transaction in the bin', async () => {
    const { connection, id } = await moved();
    await next(connection, paid('P1', '2026-03-11', '-5.10'));
    removeTransaction(db, id);
    expect(await ok('POST', '/transactions/deleted/purge', { ids: [id] })).toEqual({
      ...{ purged: 1, kept: 0 },
    });
    expect(asked(await next(connection, paid('P1', '2026-03-11', '-5.10')))).toEqual([]);
    expect(others(id)).toEqual([]);
  });

  it('goes along when the rows go to another account here', async () => {
    const { connection, id, before } = await moved(paid('P1', '2026-03-10'));
    const row = paid('P1', '2026-03-10', '-5.10');
    const { id: linkId } = linkOf(await next(connection, row));
    const { id: accountId } = addAccount(db, { name: 'Second' });
    await ok('PUT', `/sync/links/${linkId}/mapping`, { to: 'none' });
    await ok('PUT', `/sync/links/${linkId}/mapping`, { to: 'account', accountId });
    await next(connection, row);
    expect(asked(await agree(connection))).toMatchObject([{ id, amount: -510 }]);
    expect(read(id).row).toEqual(before.row);
    await settle(connection, id, 'add');
    expect(others(id)).toMatchObject([{ accountId, amount: -510 }]);
  });

  it('is answered for two at once, and both come in', async () => {
    const { connection, id, dollars } = await moved();
    const books = pending('P5', '2026-03-11', '-8.00', 'BOOKS');
    await next(connection, cafe, books);
    const [{ id: second } = expect.fail()] = others(id);
    changeTransaction(db, second, { accountId: dollars });
    const rows = [paid('P1', '2026-03-12', '-5.10'), posted('P5', '2026-03-12', '-9.00', 'BOOKS')];
    expect(asked(await next(connection, ...rows))).toHaveLength(2);
    for (const one of [id, second])
      changeTransaction(db, one, { accountId: read(id).ids[0]?.accountId });
    await next(connection, ...rows);
    expect(live().map(({ amount }) => amount)).toEqual([-900, -510, -100]);
  });

  it('of one deleted while pending changes nothing when it stays deleted', async () => {
    const { connection, id } = await moved();
    removeTransaction(db, id);
    const before = read(id);
    await next(connection, paid('N1', '2026-03-10'));
    expect((await settle(connection, id, 'leave')).status).toBe(200);
    expect(read(id).row).toEqual(before.row);
    const after = await next(connection, paid('N1', '2026-03-10', '-5.10'));
    expect([linkOf(after).posted, asked(after), others(id)]).toEqual([[], [], []]);
  });
});

describe('one that is moved just as a sync saves its import', () => {
  it.each([
    ['a correction', paid('P1', '2026-03-10'), paid('P1', '2026-03-10', '-5.10')],
    ['a posting', cafe, paid('P1', '2026-03-11', '-5.10')],
  ])('is asked about for %s', async (_, first, row) => {
    const connection = await started(first);
    const { id } = only();
    const { id: accountId } = addAccount(db, { name: 'Dollars', currency: 'USD' });
    let before: ReturnType<typeof read> | undefined;
    const { commitBatch } =
      await vi.importActual<typeof import('../imports/commit.ts')>('../imports/commit.ts');
    vi.mocked(commit.commitBatch).mockImplementationOnce((...args) => {
      changeTransaction(db, id, { accountId });
      before = read(id);
      return commitBatch(...args);
    });
    const after = await next(connection, row);
    expect(before).toBeDefined();
    expect(read(id)).toEqual(before);
    expect(asked(after)).toMatchObject([{ id, amount: -510 }]);
    expect(after.lastError).toBeNull();
    expect(others(id)).toEqual([]);
    const isOpen = eq(importBatches.status, 'preview');
    expect(db.select().from(importBatches).where(isOpen).all()).toEqual([]);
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
