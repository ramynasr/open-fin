import { eq, isNull } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../../../db/client.ts';
import { attachments, importBatches, transactions, transfers } from '../../../db/schema/index.ts';
import type { UndoPlan } from '../../../shared/imports.ts';
import type { SyncConnection, WaitingRows } from '../../../shared/sync.ts';
import { ledgerLines } from '../../lib/ledger.ts';
import { addAccount, addTransaction, createTestDb, requester, testApp } from '../../lib/testing.ts';
import { setParts, updateTransactions } from '../../lib/transactions.ts';
import { configureSync } from './setup.ts';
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
const hold = () => live().find(({ amount }) => amount === -9000) ?? expect.fail('It is gone');
const hotel = pending('H', '2026-03-10', '-90.00', 'HOTEL');
const vanishedOf = (connection: SyncConnection) => linkOf(connection).vanished;

describe('a pending row that the bank no longer has', () => {
  it('goes once it was missing on two days, and the history says so', async () => {
    const connection = await started(hotel);
    sends(other);
    await sync(connection);
    await sync(connection);
    expect(amounts(), 'two syncs of one day prove little').toEqual([-9000, -100]);
    days(1);
    const { runs } = await sync(connection);
    expect(amounts()).toEqual([-100]);
    expect(runs[0]).toMatchObject({ status: 'succeeded', added: 0, removed: 1 });
    expect(runs[0]?.errors).toEqual([
      { code: 'notice', message: 'Removed, because your bank no longer has it as pending: Hotel.' },
    ]);
    days(1);
    expect((await sync(connection)).runs[0]).toMatchObject({ removed: 0, errors: [] });
  });

  it('counts in no figure from then on', async () => {
    const connection = await started(hotel);
    const figures = async () => {
      const accounts = JSON.stringify(await ok('GET', '/accounts'));
      return {
        accounts,
        lines: ledgerLines(db, { scope: 'reports' }).map(({ amount }) => amount),
      };
    };
    const before = await figures();
    expect(before.lines).toContain(-9000);
    sends(other);
    await sync(connection);
    days(1);
    await sync(connection);
    const after = await figures();
    expect(after.lines).toEqual([-100]);
    expect(after.accounts).not.toBe(before.accounts);
  });

  it.each([
    ['another id', 'N1', '-90.00'],
    ['another id and amount', 'N1', '-97.00'],
    ['its own id', 'H', '-90.00'],
    ['its own id and another amount', 'H', '-97.00'],
  ])(
    'is not lost when it posts late, with a day before those asked for again, under %s',
    async (_, id, amount) => {
      const connection = await started(hotel);
      const daily = (day: number) =>
        posted(`D${day}`, new Date().toISOString().slice(0, 10), `-2.${10 + day}`, 'DAILY');
      for (let day = 0; day < 10; day += 1) {
        days(1);
        sends(daily(day), hotel);
        await sync(connection);
      }
      for (let day = 10; day < 13; day += 1) {
        days(1);
        sends(daily(day), posted(id, '2026-03-11', amount, 'HOTEL'));
        await sync(connection);
      }
      const hotels = live().filter(({ originalDescription }) => originalDescription === 'HOTEL');
      expect(hotels).toMatchObject([{ amount: Number(amount) * 100, status: 'cleared' }]);
    },
  );

  it('does not bring back older rows of an import that the owner undid', async () => {
    const shop = posted('S1', '2026-03-05', '-30.00', 'HOTEL');
    const connection = await started(shop);
    const batchId = live()[0]?.importBatchId;
    await ok('POST', `/imports/${batchId}/undo`, {});
    const daily = (day: number) =>
      posted(`D${day}`, new Date().toISOString().slice(0, 10), `-2.${10 + day}`, 'DAILY');
    for (let day = 0; day < 13; day += 1) {
      days(1);
      sends(daily(day), shop, ...(day < 10 ? [pending('H', '2026-03-11', '-90.00', 'HOTEL')] : []));
      await sync(connection);
    }
    expect(amounts().filter((amount) => amount <= -3000)).toEqual([]);
  });

  it('is found also when it is older than what a sync asks for again', async () => {
    const connection = await started(hotel);
    for (let day = 0; day < 12; day += 1) {
      days(1);
      const date = new Date().toISOString().slice(0, 10);
      sends(posted(`D${day}`, date, `-2.${10 + day}`), hotel);
      await sync(connection);
    }
    expect(amounts()).toContain(-9000);
    sends(posted('D11', '2026-03-22', '-2.21'));
    await sync(connection);
    days(1);
    await sync(connection);
    expect(amounts()).not.toContain(-9000);
  });

  it.each([
    ['is empty', () => sends()],
    [
      'may lack some',
      () => {
        bridge.set.errlist = [{ code: 'act.failed', msg: 'F', conn_id: 'C1', account_id: 'A1' }];
      },
    ],
  ])('stays when the answer %s', async (_name, change) => {
    const connection = await started(hotel);
    sends(other);
    change();
    for (let day = 0; day < 3; day += 1) {
      days(1);
      await sync(connection);
    }
    expect(amounts()).toContain(-9000);
  });

  it('stays when the bank has it again in between', async () => {
    const connection = await started(hotel);
    for (const rows of [[other], [other, hotel], [other]]) {
      days(1);
      sends(...rows);
      await sync(connection);
    }
    expect(amounts()).toEqual([-9000, -100]);
  });

  it.each([
    ['under its id', posted('H', '2026-03-13', '-90.00', 'HOTEL')],
    ['under another id', posted('N', '2026-03-13', '-90.00', 'HOTEL')],
    ['with the same day and text', posted('N', '2026-03-10', '-90.00', 'HOTEL')],
    ['as pending again', hotel],
  ])('comes back once when it returns after it was removed: %s', async (_name, row) => {
    const connection = await started(hotel);
    sends(other);
    await sync(connection);
    days(1);
    await sync(connection);
    expect(amounts()).toEqual([-100]);
    days(2);
    sends(other, row);
    await sync(connection);
    await sync(connection);
    expect(amounts()).toEqual([-9000, -100]);
  });

  it('leaves an import that can be undone, without a word about edited ones', async () => {
    const connection = await started(hotel);
    sends(other);
    await sync(connection);
    days(1);
    await sync(connection);
    const [batch] = db
      .select()
      .from(importBatches)
      .where(eq(importBatches.status, 'committed'))
      .all();
    const plan: UndoPlan = await ok('GET', `/imports/${batch?.id}/undo`);
    // The one that the sync deleted goes for good too.
    expect(plan).toMatchObject({ edited: 0, removed: 2, blockedBy: [] });
    await ok('POST', `/imports/${batch?.id}/undo`, {});
    expect(db.select().from(transactions).all()).toEqual([]);
    // It is not remembered as one that the owner deleted.
    days(1);
    sends(other, posted('H', '2026-03-12', '-90.00', 'HOTEL'));
    await sync(connection);
    expect(amounts()).toEqual([-9000]);
  });
});

const edits: [string, (id: string) => unknown][] = [
  ['changed', (id) => updateTransactions(db, [id], { notes: 'Trip' }, 'manual')],
  ['changed the amount of', (id) => updateTransactions(db, [id], { amount: -9001 }, 'manual')],
  ['moved the day of', (id) => updateTransactions(db, [id], { date: '2026-03-11' }, 'manual')],
  ['flagged', (id) => updateTransactions(db, [id], { flag: 'red' as never }, 'manual')],
  ['reviewed', (id) => updateTransactions(db, [id], { reviewed: true }, 'manual')],
  ['split', (id) => setParts(db, id, [{ amount: -4000 }, { amount: -5000 }], 'manual')],
  [
    'linked',
    (outTransactionId) => {
      const { id: accountId } = addAccount(db);
      const { id: inTransactionId } = addTransaction(db, { accountId, amount: 9000 });
      db.insert(transfers).values({ outTransactionId, inTransactionId }).run();
    },
  ],
  [
    'added a file to',
    (transactionId) =>
      db
        .insert(attachments)
        .values({
          transactionId,
          fileName: 'a.pdf',
          mimeType: 'application/pdf',
          size: 1,
          storageKey: 'a',
          sha256: 'a',
        } as never)
        .run(),
  ],
];

describe('one that the owner has worked on', () => {
  it.each(edits)('waits for the owner who %s it, whatever the bank says', async (_name, edit) => {
    const connection = await started(hotel);
    const { id } = hold();
    edit(id);
    sends(other);
    expect(vanishedOf(await sync(connection))).toEqual([]);
    let after = connection;
    for (let day = 0; day < 3; day += 1) {
      days(1);
      after = await sync(connection);
    }
    expect(vanishedOf(after)).toMatchObject([{ id, name: 'Hotel' }]);
    expect(live().some((row) => row.id === id)).toBe(true);
    const asked = after.runs.flatMap(({ errors }) => errors);
    expect(asked, 'told once').toMatchObject([{ code: 'notice' }]);
  });

  async function asked() {
    const connection = await started(hotel);
    updateTransactions(db, [hold().id], { notes: 'Trip' }, 'manual');
    sends(other);
    await sync(connection);
    days(1);
    await sync(connection);
    const settle = (action: string, transactionId = hold().id) =>
      call('POST', `/sync/links/${linkOf(connection).id}/vanished`, { transactionId, action });
    return { connection, settle };
  }

  it('goes when the owner says so, and is not asked about when they keep it', async () => {
    const { connection, settle } = await asked();
    const kept = await settle('keep');
    expect(vanishedOf(kept.body)).toEqual([]);
    days(1);
    expect(vanishedOf(await sync(connection))).toEqual([]);
    expect(amounts()).toContain(-9000);
    expect((await settle('remove')).status, 'it is decided').toBe(409);
  });

  it('is removed for good, and comes back when it posts', async () => {
    const { connection, settle } = await asked();
    expect(vanishedOf((await settle('remove')).body)).toEqual([]);
    expect(amounts()).toEqual([-100]);
    days(1);
    sends(other, posted('H', '2026-03-12', '-90.00', 'HOTEL'));
    await sync(connection);
    expect(amounts()).toEqual([-9000, -100]);
  });

  it.each([
    ['amount', { amount: -9001 }],
    ['day', { date: '2026-03-11' }],
  ])(
    'is asked about when its import is undone, with another %s, though it went',
    async (_, edit) => {
      const { settle } = await asked();
      const { id } = hold();
      updateTransactions(db, [id], { ...edit, notes: null }, 'manual');
      // Only the day or the amount is left to tell.
      db.update(transactions).set({ manualFields: [] }).run();
      expect((await settle('remove', id)).status).toBe(200);
      const batch = db.select().from(importBatches).all().at(0);
      const plan: UndoPlan = await ok('GET', `/imports/${batch?.id}/undo`);
      expect(plan).toMatchObject({ edited: 1 });
      db.update(transactions)
        .set({ amount: -9000, date: '2026-03-10' })
        .where(eq(transactions.id, id))
        .run();
      expect(await ok('GET', `/imports/${batch?.id}/undo`)).toMatchObject({ edited: 0 });
    },
  );

  it('is no question any more when it posts or the bank has it again', async () => {
    const { connection } = await asked();
    sends(other, hotel);
    expect(vanishedOf(await sync(connection))).toEqual([]);
    expect(hold().notes).toBe('Trip');
  });

  it('is one entered by hand, too, that a sync only found', async () => {
    const { id: accountId } = addAccount(db);
    addTransaction(
      db,
      { accountId, amount: -9000, status: 'pending', date: '2026-03-10' },
      'manual',
    );
    const token = { provider: 'simplefin', credential: setupToken };
    const connection = await ok('POST', '/sync/connections', token);
    await ok('PUT', `/sync/links/${linkOf(connection).id}/mapping`, { to: 'account', accountId });
    sends(other, hotel);
    await sync(connection);
    await agree(connection);
    expect(amounts()).toEqual([-9000, -100]);
    sends(other);
    await sync(connection);
    days(1);
    expect(vanishedOf(await sync(connection))).toHaveLength(1);
    expect(amounts()).toEqual([-9000, -100]);
  });

  it('is one of an earlier host, about which the present one can say nothing', async () => {
    const connection = await started(hotel);
    const answers = [accessUrl.replace('bridge.example', 'other.example')];
    bridge.answer = () => ({ status: 200, body: answers.shift() ?? JSON.stringify(bridge.set) });
    await ok('POST', `/sync/connections/${connection.id}/relink`, { credential: setupToken });
    bridge.answer = null;
    sends(other);
    await sync(connection);
    await agree(connection);
    days(1);
    await sync(connection);
    days(1);
    expect(vanishedOf(await sync(connection))).toHaveLength(1);
    expect(amounts()).toContain(-9000);
  });
});

it('asks nothing about an amount that only the bank corrected, neither here nor when undoing', async () => {
  const connection = await started(hotel);
  sends(other, pending('H', '2026-03-10', '-95.00', 'HOTEL'));
  await sync(connection);
  expect(amounts()).toEqual([-9500, -100]);
  const [batch] = db
    .select()
    .from(importBatches)
    .where(eq(importBatches.status, 'committed'))
    .all();
  expect(await ok('GET', `/imports/${batch?.id}/undo`)).toMatchObject({ edited: 0, removed: 2 });
  sends(other);
  await sync(connection);
  days(1);
  expect((await sync(connection)).runs[0]).toMatchObject({ removed: 1 });
  expect(amounts()).toEqual([-100]);
});
