import { isNull } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../../../db/client.ts';
import { transactions } from '../../../db/schema/index.ts';
import type { SyncConnection, SyncOverview, WaitingRows } from '../../../shared/sync.ts';
import { ledgerLines } from '../../lib/ledger.ts';
import { addAccount, createTestDb, requester, testApp } from '../../lib/testing.ts';
import { setParts, updateTransactions } from '../../lib/transactions.ts';
import { removeTransaction, restoreTransactions } from '../transactions/write.ts';
import { configureSync } from './setup.ts';
import { changeState } from './store.ts';
import { accessUrl, answerSigns, fakeBridge, seconds, setupToken } from './testing.ts';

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
const amounts = () => live().map(({ amount }) => amount);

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

describe('a pending transaction that the owner deleted', () => {
  const deleted = async () => {
    const connection = await started(cafe);
    const { id } = only();
    removeTransaction(db, id);
    return { connection, id };
  };

  it.each([
    ['the same day', paid('N1', '2026-03-10')],
    ['another day', paid('N1')],
    ['another amount', paid('N1', '2026-03-11', '-5.10')],
  ])(
    'is asked about when it posts under another id with %s, and is in no figure',
    async (_, row) => {
      const { connection, id } = await deleted();
      const after = await next(connection, row);
      const amount = row.amount === '-5.10' ? -510 : -450;
      expect(linkOf(after).posted).toMatchObject([{ id, amount, name: 'CAFE' }]);
      expect(errorsOf(after)).toEqual([expect.stringMatching(/you had deleted while pending/)]);
      expect(amounts()).toEqual([-100]);
      expect(ledgerLines(db, { scope: 'all' }).map((line) => line.amount)).toEqual([-100]);
      const later = await next(connection, row);
      expect(linkOf(later).posted, 'once').toHaveLength(1);
      expect(errorsOf(later)).toEqual([]);

      expect((await settle(connection, id, 'add')).status).toBe(200);
      expect(only()).toMatchObject({ id, amount, status: 'cleared' });
      expect(linkOf(await next(connection, row)).posted).toEqual([]);
      expect(live()).toHaveLength(2);
      expect((await settle(connection, id, 'add')).status).toBe(409);
    },
  );

  it('stays in the bin until the owner has said what it is', async () => {
    const { connection, id } = await deleted();
    await next(connection, paid('N1'));
    const purge = () => ok('POST', '/transactions/deleted/purge', { ids: [id] });
    expect(await purge()).toEqual({ purged: 0, kept: 1 });
    expect((await settle(connection, id, 'leave')).status).toBe(200);
    expect(await purge()).toEqual({ purged: 1, kept: 0 });
    expect(linkOf(await next(connection, paid('N1'))).posted).toEqual([]);
    expect(amounts()).toEqual([-100]);
  });

  it('stays deleted when the owner says so, also at another host', async () => {
    const { connection, id } = await deleted();
    await next(connection, paid('N1'));
    expect((await settle(connection, id, 'leave')).status).toBe(200);
    expect(linkOf(await next(connection, paid('N1'))).posted).toEqual([]);
    await moveTo(connection, 'other.example');
    sends(other, paid('X1'));
    await sync(connection);
    const after = await agree(connection);
    expect(linkOf(after).posted).toEqual([]);
    expect(amounts()).toEqual([-100]);
  });

  it('is asked about once when the bank corrects the row, or another host sends it', async () => {
    const { connection, id } = await deleted();
    await next(connection, paid('N1'));
    const corrected = await next(connection, paid('N1', '2026-03-11', '-4.75'));
    expect(linkOf(corrected).posted).toMatchObject([{ id, amount: -475 }]);
    await moveTo(connection, 'other.example');
    sends(other, paid('X1', '2026-03-11', '-4.75'));
    await sync(connection);
    expect(linkOf(await agree(connection)).posted).toMatchObject([{ id, amount: -475 }]);
    await settle(connection, id, 'add');
    expect(only()).toMatchObject({ id, amount: -475 });
  });

  it.each([
    ['add', [-475, -100]],
    ['leave', [-100]],
  ] as const)(
    'is known by the new id after "%s", so a correction asks nothing',
    async (action, left) => {
      const { connection, id } = await deleted();
      await next(connection, paid('N1'));
      await settle(connection, id, action);
      const after = await next(connection, paid('N1', '2026-03-11', '-4.75'));
      expect(linkOf(after).posted).toEqual([]);
      expect(amounts()).toEqual(left);
    },
  );

  it('stays deleted under its own id, and is not taken for a later purchase', async () => {
    const { connection } = await deleted();
    expect(linkOf(await next(connection, paid('P1'))).posted).toEqual([]);
    expect(amounts()).toEqual([-100]);
    const after = await next(connection, paid('P1'), paid('T2', '2026-03-12'));
    expect(linkOf(after).posted).toEqual([]);
    expect(amounts()).toEqual([-450, -100]);
  });

  it('is not what posted while the bank still has it as pending', async () => {
    const { connection } = await deleted();
    const after = await next(connection, cafe, paid('T2'));
    expect(linkOf(after).posted).toEqual([]);
    expect(amounts()).toEqual([-450, -100]);
  });

  it('holds up nothing else, and a second purchase is a new one', async () => {
    const { connection } = await deleted();
    const after = await next(connection, paid('N1'), posted('T5', '2026-03-11', '-8.00', 'BOOKS'));
    expect(after.runs[0]).toMatchObject({ added: 1, waiting: 0 });
    expect(amounts()).toEqual([-800, -100]);
    await next(connection, paid('N1'), paid('T6', '2026-03-12'));
    expect(amounts()).toEqual([-800, -450, -100]);
  });

  it('is settled when the owner brings it back in another way', async () => {
    const { connection, id } = await deleted();
    await next(connection, paid('N1'));
    restoreTransactions(db, [id]);
    expect(linkOf(await next(connection, paid('N1'))).posted).toEqual([]);
    expect(only()).toMatchObject({ id, status: 'cleared' });
    expect(live()).toHaveLength(2);
  });

  it('is no question any more once the rows go to another account here', async () => {
    const { connection, id } = await deleted();
    const link = linkOf(await next(connection, paid('N1')));
    expect(link.posted).toMatchObject([{ id }]);
    const { id: accountId } = addAccount(db, { name: 'Other' });
    await ok('PUT', `/sync/links/${link.id}/mapping`, { to: 'account', accountId });
    const { connections }: SyncOverview = await ok('GET', '/sync');
    expect(connections.map((one) => linkOf(one).posted)).toEqual([[]]);
  });

  it('can be added after its import was undone', async () => {
    const { connection, id } = await deleted();
    const [{ importBatchId } = expect.fail()] = live();
    await next(connection, paid('N1'));
    await ok('POST', `/imports/${importBatchId}/undo`, {});
    expect(linkOf(await next(connection, paid('N1'))).posted).toMatchObject([{ id }]);
    expect((await settle(connection, id, 'add')).status).toBe(200);
    expect(only()).toMatchObject({ amount: -450, status: 'cleared' });
    expect(linkOf(await next(connection, paid('N1'))).posted).toEqual([]);
    expect(live().filter(({ amount }) => amount === -450)).toHaveLength(1);
  });

  it('stays away after its import was undone, when the owner says so', async () => {
    const { connection, id } = await deleted();
    const [{ importBatchId } = expect.fail()] = live();
    await next(connection, paid('N1'));
    await ok('POST', `/imports/${importBatchId}/undo`, {});
    expect((await settle(connection, id, 'leave')).status).toBe(200);
    expect(linkOf(await next(connection, paid('N1'))).posted).toEqual([]);
    expect(live().filter(({ amount }) => amount === -450)).toEqual([]);
  });
});

describe('a hold that the owner deleted, and that posts after more than a week', () => {
  /** The bank has it as pending all the time. */
  const held = async (count: number) => {
    const connection = await started(cafe);
    const { id } = only();
    removeTransaction(db, id);
    for (let day = 0; day < count; day += 1) {
      const after = await next(connection, cafe);
      expect(linkOf(after).posted).toEqual([]);
    }
    return { connection, id };
  };

  it.each([
    ['10 days', 10, paid('N1', '2026-03-20')],
    ['10 days, with another amount', 10, paid('N1', '2026-03-20', '-5.10')],
    ['31 days', 31, paid('N1', '2026-04-10')],
  ])('is asked about after %s, and once', async (_, count, row) => {
    const { connection, id } = await held(count);
    const amount = row.amount === '-5.10' ? -510 : -450;
    expect(linkOf(await next(connection, row)).posted).toMatchObject([{ id, amount }]);
    expect(amounts()).toEqual([-100]);
    expect((await settle(connection, id, 'leave')).status).toBe(200);
    const day = new Date(Date.now()).toISOString().slice(0, 10);
    const after = await next(connection, row, paid('T9', day));
    expect(linkOf(after).posted, 'another purchase').toEqual([]);
    expect(amounts()).toEqual([-450, -100]);
  });

  it.each([
    ['add', [-475, -100]],
    ['leave', [-100]],
  ] as const)('is not there twice when the bank corrects it after "%s"', async (action, left) => {
    const { connection, id } = await held(10);
    await next(connection, paid('N1', '2026-03-20'));
    await settle(connection, id, action);
    const after = await next(connection, paid('N1', '2026-03-20', '-4.75'));
    expect(linkOf(after).posted).toEqual([]);
    expect(amounts()).toEqual(left);
  });

  it('is no longer looked for after 31 days', async () => {
    const { connection } = await held(32);
    expect(linkOf(await next(connection, paid('N1', '2026-04-11'))).posted).toEqual([]);
    expect(amounts()).toEqual([-450, -100]);
  });

  it('goes to the row with its amount, and only one is asked about', async () => {
    const { connection, id } = await held(10);
    const rows = [paid('N1', '2026-03-20', '-5.10'), paid('N2', '2026-03-20')];
    const after = await next(connection, ...rows);
    expect(linkOf(after).posted).toMatchObject([{ id, amount: -450 }]);
    expect(amounts()).toEqual([-510, -100]);
  });

  it('is asked for as far back as it is, so that the bank can say it still has it', async () => {
    const { connection } = await held(10);
    const { url } = bridge.requests.at(-1) ?? expect.fail('Nothing was asked');
    expect(Number(url.searchParams.get('start-date'))).toBeLessThanOrEqual(
      seconds('2026-03-10T00:00:00Z'),
    );
    const after = await next(connection, cafe, paid('T2', '2026-03-20'));
    expect(linkOf(after).posted).toEqual([]);
    expect(amounts()).toEqual([-450, -100]);
  });

  it.each(['-4.50', '-5.10'])(
    'takes no later purchase after it posted under its own id with %s',
    async (amount) => {
      const { connection } = await held(1);
      for (let day = 0; day < 10; day += 1)
        await next(connection, paid('P1', '2026-03-12', amount));
      const own = amount === '-4.50' ? [] : [Number(amount) * 100];
      const after = await next(connection, paid('T2', '2026-03-22', '-4.40'));
      expect(linkOf(after).posted).toEqual([]);
      expect(amounts().filter((one) => !own.includes(one))).toEqual([-440, -100]);
    },
  );
});

describe('one that is asked about', () => {
  it('and has parts says so when the bank posted another amount', async () => {
    const connection = await started(cafe);
    const { id } = only();
    setParts(db, id, [{ amount: -200 }, { amount: -250 }], 'manual');
    removeTransaction(db, id);
    await next(connection, paid('N1', '2026-03-11', '-5.10'));
    expect((await settle(connection, id, 'add')).status).toBe(200);
    expect(live().find((one) => one.id === id)).toMatchObject({ amount: -450, status: 'cleared' });
    const { connections }: SyncOverview = await ok('GET', '/sync');
    expect(connections[0]?.runs.flatMap(({ errors }) => errors)).toContainEqual({
      code: 'changed',
      message: expect.stringMatching(/It stays as you left it/),
    });
  });

  it('is not replaced by another purchase that another host sends', async () => {
    const connection = await started(cafe);
    const { id } = only();
    removeTransaction(db, id);
    await next(connection, paid('N1'));
    await moveTo(connection, 'other.example');
    sends(other, paid('X2', '2026-03-13'));
    await sync(connection);
    const after = await agree(connection);
    expect(linkOf(after).posted).toMatchObject([{ id, date: '2026-03-11' }]);
    expect(live()).toMatchObject([{ amount: -450, date: '2026-03-13' }, { amount: -100 }]);
  });
});

it('adds a purchase that equals one that the owner deleted, after a move to another host', async () => {
  const connection = await started(paid('T1', '2026-03-10'));
  removeTransaction(db, only().id);
  await moveTo(connection, 'other.example');
  sends(other, paid('X1', '2026-03-10'));
  await sync(connection);
  await agree(connection);
  expect(amounts(), 'the deleted one stays deleted').toEqual([-100]);
  await next(connection, paid('X1', '2026-03-10'), paid('X2', '2026-03-10'));
  expect(amounts()).toEqual([-450, -100]);
});

describe('an amount that the owner gave a pending transaction', () => {
  it.each(['P1', 'N1'])('stays when it posts as the bank had it (as %s)', async (id) => {
    const connection = await started(cafe);
    updateTransactions(db, [only().id], { amount: -500 }, 'manual');
    const after = await next(connection, paid(id));
    expect(only()).toMatchObject({ amount: -500, status: 'cleared', clearedAt: '2026-03-11' });
    expect(errorsOf(after)).toEqual([expect.stringMatching(/Cafe.*yours stays/)]);
    const later = await next(connection, paid(id));
    expect(only()).toMatchObject({ amount: -500 });
    expect(live()).toHaveLength(2);
    expect(errorsOf(later)).toEqual([]);
  });

  it('gives way to a new one of the bank, and the sync says so', async () => {
    const connection = await started(cafe);
    updateTransactions(db, [only().id], { amount: -500 }, 'manual');
    const after = await next(connection, paid('N1', '2026-03-11', '-5.10'));
    expect(only()).toMatchObject({ amount: -510, status: 'cleared' });
    expect(errorsOf(after)).toEqual([expect.stringMatching(/Cafe with a new amount/)]);
  });

  it.each([
    ['P1', '-4.80', -480, /Cafe with a new amount/],
    ['N1', '-4.80', -480, /Cafe with a new amount/],
    ['P1', '-4.50', -500, /Cafe.*yours stays/],
  ])(
    'gives way to one that the bank changed while it was pending (as %s with %s)',
    async (id, amount, left, says) => {
      const connection = await started(cafe);
      updateTransactions(db, [only().id], { amount: -500 }, 'manual');
      await next(connection, pending('P1', '2026-03-10', '-4.80'));
      expect(only(), 'until it posts').toMatchObject({ amount: -500, status: 'pending' });
      if (amount === '-4.50') await next(connection, cafe);
      const after = await next(connection, paid(id, '2026-03-11', amount));
      expect(only()).toMatchObject({ amount: left, status: 'cleared' });
      expect(errorsOf(after)).toEqual([expect.stringMatching(says)]);
      expect(live()).toHaveLength(2);
    },
  );

  it('stays when the bank had changed its own before', async () => {
    const connection = await started(cafe);
    await next(connection, pending('P1', '2026-03-10', '-4.80'));
    expect(only()).toMatchObject({ amount: -480 });
    updateTransactions(db, [only().id], { amount: -500 }, 'manual');
    await next(connection, paid('N1', '2026-03-11', '-4.80'));
    expect(only()).toMatchObject({ amount: -500, status: 'cleared' });
  });

  it('is known also when the sync has long forgotten what the bank sent', async () => {
    const connection = await started(cafe);
    changeState(db, connection.id, () => ({ handedOver: {} }));
    updateTransactions(db, [only().id], { amount: -500 }, 'manual');
    await next(connection, paid('N1'));
    expect(only()).toMatchObject({ amount: -500, status: 'cleared' });
  });

  it('is not spoken of when only the bank changed its amount', async () => {
    const connection = await started(cafe);
    const after = await next(connection, paid('N1', '2026-03-11', '-5.10'));
    expect(only()).toMatchObject({ amount: -510 });
    expect(errorsOf(after)).toEqual([]);
  });
});

describe('a correction of the bank', () => {
  const shop = (amount: string, text = 'SHOP') => posted('T1', '2026-03-09', amount, text);

  it('is told, and undoing the import of that sync leaves it', async () => {
    const connection = await started(shop('-10.00'));
    const after = await next(connection, shop('-12.00'), paid('T2'));
    expect(errorsOf(after)).toEqual([expect.stringMatching(/corrected the amount of Shop.*undo/)]);
    const batchId = live().find(({ amount }) => amount === -450)?.importBatchId;
    await ok('POST', `/imports/${batchId}/undo`, {});
    expect(amounts()).toEqual([-1200, -100]);
  });

  it('with another text changes nothing, and does not say that the owner did', async () => {
    const connection = await started(shop('-10.00'));
    const after = await next(connection, shop('-12.00', 'SHOP DOWNTOWN 12'));
    expect(amounts()).toEqual([-1000, -100]);
    expect(errorsOf(after)).toEqual([
      'Your bank changed both the amount and the text of a transaction. It may stand for another purchase now, so nothing was changed here. Check it at your bank.',
    ]);
    const another = await next(connection, shop('-14.00', 'GARAGE'));
    expect(amounts(), 'that is another purchase for sure').toEqual([-1400, -1000, -100]);
    expect(errorsOf(another)).toEqual([]);
  });
});
