import { and, eq, isNull } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../../../db/client.ts';
import {
  accountBalanceAnchors,
  importBatches,
  syncConnections,
  transactions,
  transfers,
} from '../../../db/schema/index.ts';
import type { SyncConnection, WaitingRows } from '../../../shared/sync.ts';
import {
  addAccount,
  addCategory,
  addTransaction,
  createTestDb,
  requester,
  testApp,
} from '../../lib/testing.ts';
import { setParts, updateTransactions } from '../../lib/transactions.ts';
import { importCalls, statement } from '../imports/testing.ts';
import { purgeDeleted } from '../transactions/bin.ts';
import { removeTransaction } from '../transactions/write.ts';
import { nextHandover } from './handover.ts';
import { importWaiting, syncAndImportDaily } from './import.ts';
import { readConnection } from './service.ts';
import { configureSync } from './setup.ts';
import { accessUrl, answerSigns, fakeBridge, seconds, setupToken, syncOnly } from './testing.ts';

let db: Database;
let app: ReturnType<typeof testApp>['app'];
let call: ReturnType<typeof requester>;
let bridge: ReturnType<typeof fakeBridge>;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-03-10T16:00:00Z'), toFake: ['Date'] });
  db = createTestDb();
  ({ app } = testApp({ db }));
  call = requester(app, '/api/sync');
  bridge = fakeBridge();
  configureSync({ http: bridge.http });
});
afterEach(() => {
  configureSync({ http: null });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type Sent = Record<string, unknown>;
const at = (date: string) => seconds(`${date}T12:00:00Z`);
const posted = (id: string, date: string, amount: string, description = 'CAFE'): Sent => ({
  ...{ id, posted: at(date), amount, description },
});
const pending = (id: string, date: string, amount: string, description = 'CAFE'): Sent => ({
  ...{ id, posted: 0, transacted_at: at(date), pending: true, amount, description },
});
/** What the bank answers with for its first account. */
const sends = (...rows: Sent[]) => {
  Object.assign(bridge.set.accounts[0] ?? {}, { transactions: rows });
};
const days = (count: number) => vi.setSystemTime(Date.now() + count * 86_400_000);
const linkOf = ({ links }: SyncConnection, name = 'Chequing') =>
  links.find((link) => link.name.startsWith(name)) ?? expect.fail(`No ${name}`);
const connect = async (provider = 'simplefin', credential = setupToken) => {
  const { status, body } = await call('POST', '/connections', { provider, credential });
  expect(status).toBe(201);
  return body as SyncConnection;
};
const map = async (connection: SyncConnection, accountId: string | null, name?: string) => {
  const mapping = accountId ? { to: 'account', accountId } : { to: 'none' };
  const { status } = await call('PUT', `/links/${linkOf(connection, name).id}/mapping`, mapping);
  expect(status).toBe(200);
};
const sync = async ({ id }: SyncConnection) => {
  const { status, body } = await call('POST', `/connections/${id}/sync`);
  expect(status).toBe(200);
  return body as SyncConnection;
};
const agree = async (connection: SyncConnection, name?: string) => {
  const path = `/links/${linkOf(connection, name).id}`;
  await answerSigns(call, path);
  const { reading } = (await call('GET', `${path}/waiting`)).body as WaitingRows;
  const { status, body } = await call('PATCH', path, { checkedFor: reading });
  expect(status).toBe(200);
  return body as SyncConnection;
};
/** Goes to another host, or back to one. */
const moveTo = async ({ id }: SyncConnection, host: string) => {
  const answers = [{ status: 200, body: accessUrl.replace('bridge.example', host) }];
  bridge.answer = () => answers.shift() ?? { status: 200, body: JSON.stringify(bridge.set) };
  expect((await call('POST', `/connections/${id}/relink`, { credential: setupToken })).status).toBe(
    200,
  );
  bridge.answer = null;
};
/** The first account at the bank, whose first rows the owner agreed with. */
async function started(...rows: Sent[]) {
  const { id: accountId } = addAccount(db, { name: 'Everyday' });
  const connection = await connect();
  await map(connection, accountId);
  sends(...rows);
  await sync(connection);
  const after = await agree(connection);
  return { accountId, connection, after };
}

const purge = (id = '') => {
  removeTransaction(db, id);
  expect(purgeDeleted(db, [id])).toEqual({ purgedIds: [id], kept: 0 });
};
const splitUp = (id: string) =>
  void setParts(db, id, [{ amount: -400 }, { amount: -600 }], 'manual');
/** The owner says that it is one side of a transfer. */
const linkUp = (outTransactionId: string) => {
  const { id: to } = addAccount(db, { name: 'Savings' });
  const { id: inTransactionId } = addTransaction(db, { accountId: to, amount: 1000 });
  const sides = { outTransactionId, inTransactionId, outAmount: -1000, inAmount: 1000 };
  db.insert(transfers).values(sides).run();
};

const ledger = (accountId?: string) =>
  db
    .select()
    .from(transactions)
    .where(
      and(
        isNull(transactions.deletedAt),
        accountId ? eq(transactions.accountId, accountId) : undefined,
      ),
    )
    .orderBy(transactions.date, transactions.amount)
    .all();
const amounts = (accountId?: string) => ledger(accountId).map(({ amount }) => amount);
const batches = (status = 'committed') =>
  db
    .select()
    .from(importBatches)
    .where(eq(importBatches.status, status as 'committed'))
    .all();
const latest = ({ runs: [run] }: SyncConnection) => run;

describe('with the mock provider', () => {
  beforeEach(() => configureSync({ http: null }));

  it('syncs two accounts, and a second sync adds only what is new', async () => {
    const everyday = addAccount(db, { name: 'Everyday' });
    const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' });
    const connection = await connect('mock', 'demo');
    await map(connection, everyday.id, 'Day to Day');
    await map(connection, dollars.id, 'US Dollars');
    await sync(connection);
    expect(ledger(), 'the owner has seen nothing yet').toEqual([]);

    await agree(connection, 'Day to Day');
    const first = ledger(everyday.id).length;
    expect(first).toBeGreaterThan(10);
    expect(ledger(dollars.id), 'each account is checked by itself').toEqual([]);
    const both = await agree(connection, 'US Dollars');
    const all = ledger().length;
    expect(latest(both)).toMatchObject({ waiting: 0, matched: 0, added: all });

    expect(latest(await sync(connection))).toMatchObject({ waiting: 0, matched: 0, added: 2 });
    expect(ledger()).toHaveLength(all + 2);
    expect(ledger(everyday.id)).toHaveLength(first + 1);
  });

  it('shows why a sync failed, and adds the rows when it is tried again', async () => {
    const everyday = addAccount(db, { name: 'Everyday' });
    const connection = await connect('mock', 'demo-failing');
    await map(connection, everyday.id, 'Day to Day');
    const failed = await sync(connection);
    expect(failed.lastError).toMatch(/could not be reached/);
    expect(latest(failed)).toMatchObject({ status: 'failed', added: 0, waiting: 0 });
    expect(await sync(connection)).toMatchObject({ lastError: null });
    await agree(connection, 'Day to Day');
    expect(ledger().length).toBeGreaterThan(10);
  });
});

describe('what is in the accounts already', () => {
  it('is not added again after a file of the same days', async () => {
    const { id: accountId } = addAccount(db, { name: 'Everyday' });
    await importCalls(() => ({ app, accountId })).importFile(
      statement([
        ['F1', '2026-03-08', '-30.00', 'CORNER GROCER'],
        ['F2', '2026-03-09', '2140.50', 'PAYROLL'],
        ['F3', '2026-03-07', '-4.00', 'BAKERY'],
      ]),
    );
    const connection = await connect();
    await map(connection, accountId);
    sends(
      posted('T1', '2026-03-08', '-30.00', 'CORNER GROCER 0042'),
      posted('T2', '2026-03-09', '2140.5', 'PAYROLL'),
      posted('T3', '2026-03-09', '-6.00', 'BOOKSHOP'),
    );
    await sync(connection);
    expect(latest(await agree(connection))).toMatchObject({ added: 1, matched: 2, waiting: 0 });
    expect(amounts()).toEqual([-400, -3000, -600, 214_050]);
    expect(latest(await sync(connection))).toMatchObject({ added: 0, matched: 0 });
    expect(amounts()).toHaveLength(4);
  });

  it('follows the bank when that changes an amount or posts a row', async () => {
    const { connection } = await started(
      posted('T1', '2026-03-09', '-10.00'),
      pending('T2', '2026-03-10', '-20.00', 'GROCER'),
      pending('T3', '2026-03-10', '-30.00', 'FUEL'),
    );
    days(1);
    sends(
      posted('T1', '2026-03-09', '-12.50'),
      posted('T2', '2026-03-11', '-20.00', 'GROCER'),
      posted('T9', '2026-03-11', '-30.00', 'FUEL'),
    );
    const after = await sync(connection);
    expect(ledger().map(({ amount, status, date }) => [amount, status, date])).toEqual([
      [-1250, 'cleared', '2026-03-09'],
      [-3000, 'cleared', '2026-03-10'],
      [-2000, 'cleared', '2026-03-10'],
    ]);
    // They keep the day they were made on, and count in a balance of the bank from the day they posted.
    expect(ledger().map(({ clearedAt }) => clearedAt)).toEqual([null, '2026-03-11', '2026-03-11']);
    expect(latest(after)?.errors).toMatchObject([{ code: 'notice' }]);
  });

  it.each([
    [
      'changed the amount',
      (id: string) => void updateTransactions(db, [id], { amount: -999 }, 'manual'),
    ],
    ['split it', splitUp],
    ['linked it to a transfer', linkUp],
  ])(
    'stays as it is when the bank changes the amount after the owner %s',
    async (_name, change) => {
      const { connection } = await started(posted('T1', '2026-03-09', '-10.00'));
      change(ledger()[0]?.id ?? '');
      const before = ledger();
      days(1);
      sends(posted('T1', '2026-03-09', '-12.50'));
      const after = await sync(connection);
      expect(ledger()).toEqual(before);
      expect(latest(after)?.errors).toMatchObject([
        { code: 'changed', message: expect.stringContaining('It stays as you left it') },
      ]);
    },
  );

  it('does not take another purchase at the same shop for one that is still pending', async () => {
    const { connection } = await started(pending('T1', '2026-03-10', '-4.50'));
    days(1);
    sends(pending('T1', '2026-03-10', '-4.50'), posted('T2', '2026-03-11', '-4.75'));
    expect(latest(await sync(connection))).toMatchObject({ added: 1, matched: 0 });
    days(1);
    sends(posted('T1', '2026-03-12', '-4.50'), posted('T2', '2026-03-11', '-4.75'));
    await sync(connection);
    expect(
      ledger()
        .map(({ amount, status }) => [amount, status])
        .sort(),
    ).toEqual([
      [-450, 'cleared'],
      [-475, 'cleared'],
    ]);
  });

  const twin = (id: string, day = '2026-03-10') => posted(id, day, '-3.35', 'TRANSIT');
  it.each([
    ['posted', twin('T2')],
    ['pending', pending('T2', '2026-03-10', '-3.35', 'TRANSIT')],
  ])(
    'adds the second of two equal purchases of one day in a later sync (%s)',
    async (_, second) => {
      const { connection } = await started(twin('T1'));
      sends(twin('T1'), second);
      expect(latest(await sync(connection))).toMatchObject({ added: 1, matched: 0 });
      expect(amounts()).toEqual([-335, -335]);
      sends(twin('T1'), second, twin('T3'));
      expect(latest(await sync(connection))).toMatchObject({ added: 1, matched: 0 });
      expect(amounts()).toEqual([-335, -335, -335]);
    },
  );

  it('adds a purchase that looks as another did before that was corrected or deleted', async () => {
    const { connection } = await started(twin('T1'), posted('T2', '2026-03-09', '-10.00'));
    const { id = '' } = ledger().find(({ amount }) => amount === -335) ?? {};
    removeTransaction(db, id);
    const now = [twin('T1'), posted('T2', '2026-03-09', '-12.50')];
    sends(...now);
    await sync(connection);
    sends(...now, twin('T3'), posted('T4', '2026-03-09', '-10.00'));
    expect(latest(await sync(connection))).toMatchObject({ added: 2, matched: 0 });
    expect(amounts()).toEqual([-1250, -1000, -335]);
  });

  it.each([
    ['posted', twin('T1')],
    ['pending', pending('T1', '2026-03-10', '-3.35', 'TRANSIT')],
  ])('adds a purchase that looks as one did that went for good (%s)', async (_, first) => {
    const { connection } = await started(first);
    purge(ledger()[0]?.id);
    sends(first);
    await sync(connection);
    expect(amounts()).toEqual([]);
    sends(first, twin('T3'));
    expect(latest(await sync(connection))).toMatchObject({ added: 1, matched: 0, errors: [] });
    expect(amounts()).toEqual([-335]);
    sends(twin('T1'), twin('T3'));
    await sync(connection);
    expect(amounts(), 'the first one stays away').toEqual([-335]);
  });

  it.each(['T1', 'T2'])(
    'takes no other purchase for a split one that posted with a tip (as %s)',
    async (id) => {
      const { connection } = await started(pending('T1', '2026-03-09', '-10.00', 'BISTRO'));
      splitUp(ledger()[0]?.id ?? '');
      days(1);
      const withTip = posted(id, '2026-03-11', '-12.00', 'BISTRO');
      sends(withTip);
      const [error] = latest(await sync(connection))?.errors ?? [];
      expect(error).toMatchObject({ message: expect.stringContaining('It stays as you left it') });
      expect(ledger()[0]).toMatchObject({
        ...{ amount: -1000, status: 'cleared', clearedAt: '2026-03-11' },
      });
      days(2);
      sends(withTip, posted('T3', '2026-03-13', '-25.00', 'BISTRO'));
      const after = latest(await sync(connection));
      expect(after).toMatchObject({ added: 1, errors: [] });
      expect(amounts()).toContain(-2500);
    },
  );

  it('tells two purchases apart once an answer has both, after one that lacked the first', async () => {
    const { connection } = await started(pending('T1', '2026-03-10', '-3.35', 'TRANSIT'));
    days(1);
    sends(twin('T2', '2026-03-11'));
    bridge.set.errlist = [{ code: 'act.failed', msg: 'F', conn_id: 'C1', account_id: 'A1' }];
    await sync(connection);
    expect(amounts(), 'it can be the first one that posted').toEqual([-335]);
    bridge.set.errlist = [];
    sends(pending('T1', '2026-03-10', '-3.35', 'TRANSIT'), twin('T2', '2026-03-11'));
    await sync(connection);
    days(1);
    sends(twin('T1', '2026-03-12'), twin('T2', '2026-03-11'));
    await sync(connection);
    expect(ledger().map(({ amount, status }) => [amount, status])).toEqual([
      [-335, 'cleared'],
      [-335, 'cleared'],
    ]);
  });

  it('does not come again after the import was undone', async () => {
    const { connection } = await started(pending('T1', '2026-03-10', '-4.50'));
    const [{ id = '' } = {}] = batches();
    await importCalls(() => ({ app, accountId: '' })).undo(id);
    days(1);
    sends(pending('T1', '2026-03-10', '-4.50'), posted('T2', '2026-03-11', '-7.00'));
    await sync(connection);
    expect(amounts()).toEqual([-700]);
  });

  it('keeps what the owner gave a transaction whose amount the bank corrects', async () => {
    const { connection } = await started(posted('T1', '2026-03-09', '-10.00'));
    const [{ id = '' } = {}] = ledger();
    const { id: categoryId } = addCategory(db, 'Coffee');
    updateTransactions(db, [id], { categoryId, notes: 'with Robin' }, 'manual');
    days(1);
    sends(posted('T1', '2026-03-09', '-12.50'));
    await sync(connection);
    expect(ledger()).toMatchObject([{ id, amount: -1250, categoryId, notes: 'with Robin' }]);
  });

  it('stays deleted, whatever amount the bank sends for it', async () => {
    const { connection } = await started(
      posted('T1', '2026-03-09', '-10.00'),
      posted('T2', '2026-03-09', '-20.00'),
    );
    const { id = '' } = ledger().find(({ amount }) => amount === -1000) ?? {};
    removeTransaction(db, id);
    days(1);
    sends(posted('T1', '2026-03-09', '-12.50'), posted('T2', '2026-03-09', '-20.00'));
    const after = await sync(connection);
    expect(amounts()).toEqual([-2000]);
    expect(latest(after)?.errors).toEqual([]);
  });
});

describe('another host', () => {
  const old = [
    posted('T1', '2026-02-10', '-10.00'),
    posted('T2', '2026-03-09', '-20.00', 'GROCER'),
  ];

  it('brings nothing twice, and neither does the first one after a return', async () => {
    const { connection } = await started(...old, posted('T3', '2026-03-09', '-20.00', 'GROCER'));
    expect(amounts()).toHaveLength(3);
    // The same purchases under other ids, two of them alike, and one with an id that was used before.
    await moveTo(connection, 'other.example');
    sends(
      posted('X1', '2026-02-10', '-10.00'),
      posted('T1', '2026-03-09', '-20.00', 'GROCER'),
      posted('X3', '2026-03-09', '-20.00', 'GROCER'),
      posted('T2', '2026-03-10', '-5.00', 'BAKERY'),
    );
    await sync(connection);
    expect(amounts(), 'the owner has not agreed with the new one').toHaveLength(3);
    expect(latest(await agree(connection))).toMatchObject({ added: 1, matched: 3 });
    expect(amounts()).toEqual([-1000, -2000, -2000, -500]);

    days(20);
    await moveTo(connection, 'bridge.example');
    sends(
      ...old,
      posted('T3', '2026-03-09', '-20.00', 'GROCER'),
      posted('T4', '2026-03-10', '-5.00', 'BAKERY'),
    );
    await sync(connection);
    await agree(connection);
    expect(amounts()).toEqual([-1000, -2000, -2000, -500]);
  });

  it('hides no equal purchase that comes after the move', async () => {
    const first = posted('T1', '2026-03-10', '-10.00');
    const { connection } = await started(first);
    await moveTo(connection, 'other.example');
    sends(first);
    await sync(connection);
    await agree(connection);
    days(2);
    sends(first, posted('T2', '2026-03-12', '-10.00'));
    expect(latest(await sync(connection))).toMatchObject({ added: 1 });
    expect(ledger().map(({ date }) => date)).toEqual(['2026-03-10', '2026-03-12']);
  });

  it('hides no equal purchase after the move either when the first one went for good', async () => {
    const [first, second] = [
      posted('T1', '2026-03-10', '-10.00'),
      posted('T2', '2026-03-10', '-10.00'),
    ];
    const { connection } = await started(first);
    purge(ledger()[0]?.id);
    await moveTo(connection, 'other.example');
    sends(first);
    await sync(connection);
    await agree(connection);
    expect(amounts()).toEqual([]);
    sends(first, second);
    expect(latest(await sync(connection))).toMatchObject({ added: 1 });
    expect(amounts()).toEqual([-1000]);
  });

  it('adds no pending row of the first one beside the posted one, after an answer without rows', async () => {
    const { id: accountId } = addAccount(db);
    const connection = await connect();
    await map(connection, accountId);
    sends(...old, pending('P', '2026-03-10', '-7.00', 'FUEL'));
    await sync(connection);
    await moveTo(connection, 'other.example');
    days(1);
    const now = [...old, posted('P', '2026-03-11', '-7.00', 'FUEL')];
    sends(...now);
    bridge.set.errlist = [{ code: 'act.failed', msg: 'F', conn_id: 'C1', account_id: 'A1' }];
    await sync(connection);
    await agree(connection);
    bridge.set.errlist = [];
    for (const rows of [[], now]) {
      days(1);
      sends(...rows);
      await sync(connection);
    }
    expect(amounts()).toEqual([-1000, -2000, -700]);
  });

  it('never leads rows of the first one to another account', async () => {
    const { connection, accountId } = await started(...old);
    const { id: otherId } = addAccount(db, { name: 'Other' });
    days(1);
    // Something waits, because the first host changed how the account has to be read.
    const { id: linkId } = linkOf(connection);
    await call('PATCH', `/links/${linkId}`, { invertBalance: true });
    sends(...old, posted('T3', '2026-03-11', '-7.00'));
    await sync(connection);
    await moveTo(connection, 'other.example');
    await map(connection, otherId);
    sends(posted('T1', '2026-03-11', '-8.00', 'SOMEONE ELSE'));
    await sync(connection);
    await agree(connection);
    expect(amounts(otherId)).toEqual([-800]);
    expect(amounts(accountId)).toEqual([-1000, -2000]);
    expect(nextHandover(db, connection.id)).toBeNull();
  });
});

it('adds nothing twice when the account at the bank goes elsewhere, by way of nowhere', async () => {
  const rows = [posted('T1', '2026-03-08', '-10.00'), posted('T2', '2026-03-09', '-20.00')];
  const { connection, accountId } = await started(...rows);
  const { id: otherId } = addAccount(db, { name: 'Other' });
  await map(connection, null);
  await map(connection, otherId);
  days(1);
  sends(...rows, posted('T3', '2026-03-11', '-30.00'));
  await sync(connection);
  await agree(connection);
  expect(amounts(accountId)).toEqual([-1000, -2000]);
  expect(amounts(otherId)).toEqual([-3000]);
});

describe('the balance of the bank', () => {
  const anchors = () =>
    db
      .select()
      .from(accountBalanceAnchors)
      .orderBy(accountBalanceAnchors.date)
      .all()
      .map(({ date, balance, source }) => ({ date, balance, source }));

  it('counts for the end of the day before, without what posted since', async () => {
    await started(
      posted('T1', '2026-03-09', '-10.00'),
      posted('T2', '2026-03-10', '-20.75'),
      pending('T3', '2026-03-10', '-5.00'),
    );
    expect(anchors()).toEqual([{ date: '2026-03-09', balance: 154_150, source: 'sync' }]);
  });

  it('is saved without an import when nothing else is new, but never over the owner’s own', async () => {
    const { connection, accountId } = await started(posted('T1', '2026-03-09', '-10.00'));
    expect(batches()).toHaveLength(1);
    const own = { accountId, date: '2026-03-11', balance: 5, source: 'manual' } as const;
    db.insert(accountBalanceAnchors).values(own).run();
    for (const day of ['2026-03-11', '2026-03-12']) {
      days(1);
      Object.assign(bridge.set.accounts[0] ?? {}, { 'balance-date': at(day) });
      await sync(connection);
    }
    expect(batches(), 'an import without rows would only fill the list').toHaveLength(1);
    expect(anchors()).toEqual([
      { date: '2026-03-09', balance: 152_075, source: 'sync' },
      { date: '2026-03-10', balance: 152_075, source: 'sync' },
      { date: '2026-03-11', balance: 5, source: 'manual' },
    ]);
  });

  it('takes the place of one from a file for that day, also on the page of the account', async () => {
    const { connection, accountId } = await started(posted('T1', '2026-03-09', '-10.00'));
    const files = importCalls(() => ({ app, accountId }));
    const listed = async () =>
      (await requester(app, '/api/accounts')('GET', `/${accountId}`)).body.corrections;
    expect(await listed()).toEqual([]);
    const rows = '2026-03-09,SHOP,-5.00,95.00\n2026-03-10,SHOP,-6.00,89.00\n';
    await files.importFile(`Date,Description,Amount,Balance\n${rows}`);
    expect(await listed()).toMatchObject([{ date: '2026-03-10', balance: 8900, source: 'import' }]);

    days(1);
    Object.assign(bridge.set.accounts[0] ?? {}, { 'balance-date': at('2026-03-11') });
    await sync(connection);
    expect(anchors()).toMatchObject([
      { date: '2026-03-09', source: 'sync' },
      { date: '2026-03-10', source: 'sync' },
    ]);
    expect(await listed()).toEqual([]);
  });

  it.each([
    ['the same', '89.00'],
    ['another amount', '70.00'],
  ])('stays when a file that gave %s for that day is undone', async (_name, balance) => {
    const { connection, accountId } = await started(posted('T1', '2026-03-09', '-10.00'));
    const files = importCalls(() => ({ app, accountId }));
    const { id } = await files.importFile(
      'Date,Description,Amount,Balance\n2026-03-09,SHOP,-5.00,95.00\n2026-03-10,SHOP,-6.00,89.00\n',
    );
    expect(anchors()[1]).toEqual({ date: '2026-03-10', balance: 8900, source: 'import' });
    days(1);
    Object.assign(bridge.set.accounts[0] ?? {}, { balance, 'balance-date': at('2026-03-11') });
    await sync(connection);
    const known = anchors();
    expect(known[1]).toMatchObject({ balance: Number(balance) * 100, source: 'sync' });
    expect(await files.call('GET', `/${id}/undo`)).toMatchObject({ balances: 0 });
    await files.undo(id);
    expect(anchors()).toEqual(known);
  });

  it('goes with the import of the sync that gave it', async () => {
    const { accountId } = await started(posted('T1', '2026-03-09', '-10.00'));
    expect(anchors()).toMatchObject([{ date: '2026-03-09', source: 'sync' }]);
    const { call: ask, undo } = importCalls(() => ({ app, accountId }));
    const id = batches()[0]?.id ?? '';
    expect(await ask('GET', `/${id}/undo`)).toMatchObject({ balances: 1 });
    await undo(id);
    expect(anchors()).toEqual([]);
  });

  it('stays when an earlier sync is undone that gave another amount for that day', async () => {
    const { connection, accountId } = await started(posted('T1', '2026-03-09', '-10.00'));
    const { call: ask, undo } = importCalls(() => ({ app, accountId }));
    Object.assign(bridge.set.accounts[0] ?? {}, { balance: '70.00' });
    await sync(connection);
    expect(batches(), 'the later one brings no rows').toHaveLength(1);
    const known = [{ date: '2026-03-09', balance: 7000, source: 'sync' }];
    expect(anchors()).toEqual(known);
    const id = batches()[0]?.id ?? '';
    expect(await ask('GET', `/${id}/undo`)).toMatchObject({ balances: 0 });
    await undo(id);
    expect(anchors()).toEqual(known);
  });

  it.each([
    ['corrects an amount', [posted('T1', '2026-03-08', '-12.50')], '997.50'],
    [
      'posts a row late under an older day',
      [posted('T1', '2026-03-08', '-10.00'), posted('T2', '2026-03-07', '-7.00')],
      '993.00',
    ],
  ])('is not said to be off in an import when the bank %s', async (_name, rows, balance) => {
    Object.assign(bridge.set.accounts[0] ?? {}, { balance: '1000.00' });
    const { connection } = await started(posted('T1', '2026-03-08', '-10.00'));
    days(1);
    const asOf = seconds('2026-03-11T15:00:00Z');
    Object.assign(bridge.set.accounts[0] ?? {}, { balance, 'balance-date': asOf });
    sends(...rows);
    await sync(connection);
    const [, second] = batches();
    // What was kept does differ: the bank changed a day that an earlier balance had counted already.
    expect(second).toMatchObject({
      source: 'sync',
      changes: { balances: [{ balance: Number(balance) * 100, ledger: 100_000 }] },
    });
    const { body } = await requester(app, '/api/imports')('GET', `/${second?.id}`);
    expect(body).toMatchObject({ status: 'committed', gaps: [] });
  });
});

describe('when the import does not work', () => {
  it('saves nothing, says so, and adds the rows the next time', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { connection } = await started(posted('T1', '2026-03-09', '-10.00'));
    days(1);
    sends(posted('T1', '2026-03-09', '-10.00'), posted('T2', '2026-03-11', '-20.00'));
    // The last step of all fails, when the transactions are saved already.
    db.$client.exec(`create trigger broken before update of import_batch_id on sync_runs
      begin select raise(abort, 'no room'); end`);
    const failed = await sync(connection);
    expect(failed.lastError).toMatch(/could not be added to your accounts/);
    expect(latest(failed)).toMatchObject({ status: 'succeeded', waiting: 1, added: 0 });
    expect(amounts()).toEqual([-1000]);
    expect([batches('preview'), batches()].map(({ length }) => length)).toEqual([0, 1]);
    expect(log).toHaveBeenCalled();

    db.$client.exec('drop trigger broken');
    expect(await sync(connection)).toMatchObject({ lastError: null });
    expect(amounts()).toEqual([-1000, -2000]);
  });

  it('imports once when two do it at the same time', async () => {
    const { connection } = await started(posted('T1', '2026-03-09', '-10.00'));
    days(1);
    sends(posted('T1', '2026-03-09', '-10.00'), posted('T2', '2026-03-11', '-20.00'));
    await syncOnly(db, connection.id);
    const both = [importWaiting(db, connection.id), importWaiting(db, connection.id)];
    await Promise.all(both);
    expect(readConnection(db, connection.id)).toMatchObject({ lastError: null });
    expect(amounts()).toEqual([-1000, -2000]);
    expect(batches('preview')).toEqual([]);
  });
});

it('is part of the daily work, also for the others when one connection fails', async () => {
  const { connection } = await started(posted('T1', '2026-03-09', '-10.00'));
  const { id: savings } = addAccount(db, { name: 'Savings' });
  configureSync({ http: null });
  const other = await connect('mock', 'demo');
  await map(other, savings, 'Day to Day');
  await sync(other);
  await agree(other, 'Day to Day');
  const before = ledger(savings).length;
  days(1);
  configureSync({ http: bridge.http });
  bridge.answer = () => ({ status: 500, body: '' });
  const daily = syncAndImportDaily({ db, date: '2026-03-11' });
  await expect(daily, 'so that the server tries again later').rejects.toThrow('could not sync');
  expect(ledger(savings).length).toBeGreaterThan(before);
  const state = db
    .select()
    .from(syncConnections)
    .where(eq(syncConnections.id, connection.id))
    .get();
  expect(state?.lastError).toBeTruthy();
});
