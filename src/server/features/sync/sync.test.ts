import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, type Database, openDatabase } from '../../../db/client.ts';
import {
  accounts,
  importBatches,
  syncConnections,
  syncRuns,
  transactionExternalIds,
} from '../../../db/schema/index.ts';
import type { SyncConnection, SyncOverview, WaitingRows } from '../../../shared/sync.ts';
import { saveAnchor } from '../../lib/anchors.ts';
import { addAccount, addTransaction, createTestDb, requester, testApp } from '../../lib/testing.ts';
import { finishHandover, nextHandover } from './handover.ts';
import { syncDaily } from './run.ts';
import { configureSync } from './setup.ts';
import {
  accessUrl,
  fakeBridge,
  seconds,
  secrets,
  setupToken,
  syncOnly,
  updateOnly,
} from './testing.ts';

let db: Database;
let call: ReturnType<typeof requester>;
let bridge: ReturnType<typeof fakeBridge>;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-03-10T16:00:00Z'), toFake: ['Date'] });
  db = createTestDb();
  call = requester(testApp({ db }).app, '/api/sync');
  bridge = fakeBridge();
  configureSync({ http: bridge.http });
});
afterEach(() => {
  configureSync({ http: null });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const later = (hours: number) => vi.setSystemTime(Date.now() + hours * 3_600_000);
const connect = async (credential = setupToken, provider = 'simplefin') =>
  (await call('POST', '/connections', { provider, credential })).body as SyncConnection;
const overview = async () => (await call('GET', '')).body as SyncOverview;
const now = async () => (await overview()).connections[0] as SyncConnection;
const sync = ({ id }: SyncConnection) => syncOnly(db, id);
const linkOf = ({ links }: SyncConnection, name: string) =>
  links.find((link) => link.name.startsWith(name)) ?? expect.fail(`No ${name}`);
const map = (connection: SyncConnection, name: string, mapping: object) =>
  call('PUT', `/links/${linkOf(connection, name).id}/mapping`, mapping);
const waitingFor = async (connection: SyncConnection, name: string) =>
  (await call('GET', `/links/${linkOf(connection, name).id}/waiting`)).body as WaitingRows;

/** The owner agrees with what they see for an account. */
const agree = async (connection: SyncConnection, name: string) => {
  const { id } = linkOf(connection, name);
  for (const { host } of (await waitingFor(connection, name)).signs) {
    updateOnly(db, id, { amounts: { host, isInverted: false } });
  }
  const { reading } = await waitingFor(connection, name);
  return updateOnly(db, id, { checkedFor: reading });
};
/** Gives the connection a new token, which leads to an access URL. */
const relink = async ({ id }: SyncConnection, url: string) => {
  const { answer } = bridge;
  const answers = [{ status: 200, body: url }];
  bridge.answer = () => answers.shift() ?? { status: 200, body: JSON.stringify(bridge.set) };
  const { body } = await call('POST', `/connections/${id}/relink`, { credential: setupToken });
  bridge.answer = answer;
  return body as SyncConnection;
};
const addBatch = () =>
  db.insert(importBatches).values({ source: 'sync', status: 'preview' }).returning().get().id;
/** Hands the oldest result that is ready over, as the import will. */
const handOver = ({ id }: SyncConnection) => {
  const handover = nextHandover(db, id) ?? expect.fail('Nothing is ready');
  finishHandover(db, id, handover, addBatch());
  return handover;
};
const idOf = (id: string, account = 'C1/A1', host = 'bridge.example') =>
  `${host}/${encodeURIComponent(account)}/${id}`;

/** A connection whose two accounts at the bank go to two accounts here. */
async function connected() {
  const chequing = addAccount(db, { name: 'Everyday' });
  const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' });
  const connection = await connect();
  await map(connection, 'Chequing', { to: 'account', accountId: chequing.id });
  await map(connection, 'US Dollars', { to: 'account', accountId: dollars.id });
  return { connection, chequing, dollars };
}

describe('connecting', () => {
  it('keeps the secret and tells only the host', async () => {
    const connection = await connect();
    expect(connection).toMatchObject({ host: 'bridge.example', status: 'active', lastError: null });
    expect(connection.links).toHaveLength(4);
    expect(db.select().from(syncConnections).get()?.secret).toBe(accessUrl);
    expect(await overview()).toEqual({ offers: ['simplefin'], connections: [connection] });
  });

  it('stores nothing when the token does not work', async () => {
    bridge.answer = () => ({ status: 403, body: '' });
    const { status, body } = await call('POST', '/connections', {
      ...{ provider: 'simplefin', credential: setupToken },
    });
    expect([status, body.error.code]).toEqual([422, 'claimed']);
    expect((await overview()).connections).toEqual([]);
  });

  it('keeps the connection when its accounts cannot be read yet', async () => {
    const answers = [{ status: 200, body: accessUrl }];
    bridge.answer = () => answers.shift() ?? { status: 500, body: '' };
    const connection = await connect();
    expect(connection).toMatchObject({ links: [], lastError: expect.stringContaining('later') });
    bridge.answer = null;
    const { body } = await call('POST', `/connections/${connection.id}/accounts`);
    expect(body).toMatchObject({ lastError: null, links: { length: 4 } });
  });

  it('contacts no real provider in a copy with demo banks', async () => {
    const { connection } = await connected();
    const sent = bridge.requests.length;
    configureSync({ http: null });
    expect((await overview()).offers).toEqual(['mock']);
    const answers = [
      await call('POST', '/connections', { provider: 'simplefin', credential: setupToken }),
      await call('POST', `/connections/${connection.id}/sync`),
      await call('POST', `/connections/${connection.id}/relink`, { credential: setupToken }),
    ];
    expect(answers.map(({ status }) => status)).toEqual([422, 422, 422]);
    await syncDaily({ db, date: '2026-03-10' });
    expect(bridge.requests).toHaveLength(sent);
  });
});

describe('mapping', () => {
  it('goes to an account in the same currency only', async () => {
    const connection = await connect();
    const { id: accountId } = addAccount(db, { name: 'Everyday' });
    const wrong = await map(connection, 'US Dollars', { to: 'account', accountId });
    expect([wrong.status, wrong.body.error.code]).toEqual([422, 'currency_mismatch']);
    const points = await map(connection, 'Points', { to: 'new', name: 'Points', type: 'cash' });
    expect([points.status, points.body.error.code]).toEqual([422, 'no_such_currency']);
    expect(db.select().from(accounts).all()).toHaveLength(1);
  });

  it('adds no account with a name that another one has', async () => {
    const connection = await connect();
    const { id } = addAccount(db, { name: 'Daily  Money' });
    const taken = await map(connection, 'Chequing', {
      ...{ to: 'new', name: 'daily money', type: 'chequing' },
    });
    expect(taken.status).toBe(409);
    expect(taken.body.error).toMatchObject({ code: 'name_taken', details: { id } });
    expect(db.select().from(accounts).all()).toHaveLength(1);
    expect((await now()).links.every(({ account }) => account === null)).toBe(true);
  });

  it('gives an account here one source at most, and frees it again', async () => {
    const { connection, chequing } = await connected();
    const to = { to: 'account', accountId: chequing.id };
    const taken = await map(connection, 'Card', to);
    expect([taken.status, taken.body.error.code]).toEqual([409, 'account_linked']);
    await map(connection, 'Chequing', { to: 'none' });
    expect((await map(connection, 'Card', to)).status).toBe(200);
  });

  it('can add the account, so that a bank and its card both have a place', async () => {
    const connection = await connect();
    await map(connection, 'Chequing', { to: 'new', name: 'Daily', type: 'chequing' });
    await map(connection, 'Card', { to: 'new', name: 'Card', type: 'credit_card' });
    expect((await now()).links.map(({ account }) => account?.name)).toEqual(
      expect.arrayContaining(['Daily', 'Card']),
    );
    expect(db.select().from(accounts).all()).toMatchObject([
      { name: 'Daily', currency: 'CAD', institution: 'Maple Bank' },
      { name: 'Card', kind: 'credit', institution: 'Maple Bank Credit Card' },
    ]);
  });

  it('takes the bank’s ids along to another account', async () => {
    const { connection, chequing } = await connected();
    const { id: accountId } = addAccount(db, { name: 'Other' });
    const { id: transactionId } = addTransaction(db, { accountId: chequing.id, amount: -1 });
    const source = 'simplefin:bridge.example';
    const row = { transactionId, source, accountId: chequing.id };
    const others = [idOf('T1', 'C2/A1'), idOf('T2', 'C2/A1')];
    db.insert(transactionExternalIds)
      .values([
        { ...row, externalId: idOf('T1') },
        { ...row, externalId: idOf('T1'), source: 'file' },
        ...others.map((externalId) => ({ ...row, externalId })),
      ])
      .run();
    await map(connection, 'Chequing', { to: 'account', accountId });
    const ids = db.select().from(transactionExternalIds).all();
    expect(ids.filter((id) => id.accountId === accountId)).toMatchObject([
      { source, externalId: idOf('T1') },
    ]);
    expect(ids, 'those of a file and another account stay').toHaveLength(4);
  });
});

describe('a sync', () => {
  it('needs an account to bring rows for', async () => {
    const { id } = await connect();
    const { status, body } = await call('POST', `/connections/${id}/sync`);
    expect([status, body.error.code]).toEqual([422, 'nothing_mapped']);
  });

  it('keeps what came for each mapped account, and changes no records', async () => {
    const { connection, chequing } = await connected();
    saveAnchor(db, { accountId: chequing.id, date: '2026-03-09', balance: 1000, source: 'manual' });
    const after = await sync(connection);
    expect(after.runs).toMatchObject([
      { trigger: 'manual', status: 'succeeded', requests: 1, waiting: 3, errors: [] },
    ]);
    expect(linkOf(after, 'Chequing')).toMatchObject({ waiting: 2, needsCheck: true });
    expect(linkOf(after, 'Card')).toMatchObject({ waiting: 0, needsCheck: false });
    expect(await waitingFor(after, 'Chequing')).toMatchObject({
      rows: [{ amount: 214_050 }, { amount: -3000 }],
      balance: { date: '2026-03-10', bank: 152_075, local: 1000 },
    });
    expect((await waitingFor(after, 'US Dollars')).currency).toBe('USD');
    expect(db.query.transactions.findMany().sync()).toEqual([]);
  });

  it('brings only what is new or changed the next time', async () => {
    const { connection } = await connected();
    await sync(connection);
    later(24);
    const [chequing, dollars] = bridge.set.accounts;
    chequing?.transactions?.push({
      ...{ id: 'T3', posted: seconds('2026-03-11T00:00:00Z'), amount: '-4.00' },
      description: 'CAFE',
    });
    const [pending] = dollars?.transactions ?? [];
    Object.assign(pending ?? {}, { posted: seconds('2026-03-11T00:00:00Z'), pending: false });
    const { runs } = await sync(connection);
    expect(runs[0]).toMatchObject({ waiting: 2, status: 'succeeded' });
    expect(bridge.requests.at(-1)?.url.searchParams.get('start-date')).toBe(
      String(seconds('2026-03-03T00:00:00Z')),
    );
    expect((await sync(connection)).runs[0]).toMatchObject({ waiting: 0 });
  });

  it('that fails says why, changes nothing, and works when tried again', async () => {
    const { connection } = await connected();
    bridge.answer = () => ({ status: 200, body: '{"accounts":' });
    const failed = await sync(connection);
    expect(failed.runs[0]).toMatchObject({
      ...{ status: 'failed', waiting: 0, finishedAt: expect.any(String) },
      errors: [{ code: 'unreadable', message: expect.stringContaining('Nothing was saved') }],
    });
    expect(failed).toMatchObject({ lastError: failed.runs[0]?.errors[0]?.message });
    expect(failed.lastSyncedAt).toBeNull();
    expect(failed.links.every((link) => link.lastSyncedAt === null && !link.waiting)).toBe(true);
    bridge.answer = null;
    expect(await sync(connection)).toMatchObject({ lastError: null, runs: [{ waiting: 3 }, {}] });
  });

  it('asks for a new link when access was taken away', async () => {
    const { connection } = await connected();
    bridge.answer = () => ({ status: 403, body: '' });
    expect(await sync(connection)).toMatchObject({ status: 'needs_relink' });
    const sent = bridge.requests.length;
    await syncDaily({ db, date: '2026-03-10' });
    expect(bridge.requests, 'the daily sync leaves it alone').toHaveLength(sent);

    const next = accessUrl.replace('pass-', 'next-');
    bridge.answer = () => ({ status: 200, body: next });
    const credential = setupToken;
    await call('POST', `/connections/${connection.id}/relink`, { credential });
    expect(db.select().from(syncConnections).get()?.secret).toBe(next);
    bridge.answer = null;
    const linked = await sync(connection);
    expect(linked).toMatchObject({ status: 'active', lastError: null });
    expect(linkOf(linked, 'Chequing').account?.name).toBe('Everyday');
  });

  it('starts from the same day again for an account that had a problem', async () => {
    const { connection } = await connected();
    bridge.set.errlist = [{ code: 'con.auth', msg: 'Sign in', conn_id: 'C1', account_id: 'A1' }];
    const partly = await sync(connection);
    expect(partly.runs[0]).toMatchObject({
      status: 'partial',
      errors: [{ code: 'reauth', message: 'Maple Bank: Sign in', remoteId: 'C1/A1' }],
    });
    expect(partly.status, 'the access itself works').toBe('active');
    expect(linkOf(partly, 'Chequing').lastSyncedAt).toBeNull();
    expect(linkOf(partly, 'US Dollars').lastSyncedAt).not.toBeNull();
  });

  it('does not take silence about an account for no transactions', async () => {
    const { connection } = await connected();
    bridge.set.accounts.shift();
    const partly = await sync(connection);
    expect(partly.runs[0]).toMatchObject({ status: 'partial', errors: [{ code: 'missing' }] });
    expect(linkOf(partly, 'Chequing').lastSyncedAt).toBeNull();
  });

  /** Starts a sync whose answer waits for `goOn`. The request has been sent when this returns. */
  async function startHeld({ id }: SyncConnection) {
    const [sent, held] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    configureSync({
      http: async (request) => {
        sent.resolve();
        await held.promise;
        return bridge.http(request);
      },
    });
    const running = call('POST', `/connections/${id}/sync`);
    await sent.promise;
    return { running, goOn: held.resolve };
  }

  it('runs once at a time', async () => {
    const { connection } = await connected();
    const { running, goOn } = await startHeld(connection);
    const { status, body } = await call('POST', `/connections/${connection.id}/sync`);
    expect([status, body.error.code]).toEqual([409, 'sync_running']);
    expect((await now()).runs).toMatchObject([{ status: 'running' }]);
    goOn();
    expect((await running).body.runs).toMatchObject([{ status: 'succeeded' }]);
  });

  it('that was cut short does not block the next one for good', async () => {
    const { connection } = await connected();
    const startedAt = new Date().toISOString();
    const run = { connectionId: connection.id, trigger: 'manual', status: 'running' } as const;
    db.insert(syncRuns)
      .values({ ...run, startedAt })
      .run();
    later(0.1);
    expect((await now()).runs).toMatchObject([{ status: 'failed' }]);
    expect((await sync(connection)).runs).toMatchObject([
      { status: 'succeeded' },
      { status: 'failed', errors: [{ code: 'interrupted' }] },
    ]);
  });

  it('leaves nothing behind when its connection is deleted meanwhile', async () => {
    const { connection } = await connected();
    const { running, goOn } = await startHeld(connection);
    expect((await call('DELETE', `/connections/${connection.id}`)).status).toBe(204);
    goOn();
    expect((await running).status).toBe(404);
    expect(await overview()).toMatchObject({ connections: [] });
    expect(db.select().from(syncRuns).all()).toEqual([]);
  });

  it('has no say once the connection was linked again', async () => {
    const { connection } = await connected();
    const { running, goOn } = await startHeld(connection);
    configureSync({ http: async () => ({ status: 200, body: accessUrl }) });
    await call('POST', `/connections/${connection.id}/relink`, { credential: setupToken });
    goOn();
    expect((await running).body.runs).toMatchObject([
      { status: 'failed', waiting: 0, errors: [{ code: 'interrupted' }] },
    ]);
  });
});

describe('the budget', () => {
  it('counts every request over 24 hours, and keeps some for the daily sync', async () => {
    const { connection } = await connected();
    expect((await now()).budget).toEqual({ limit: 20, left: 19, freeAt: null });
    for (let count = 0; count < 19; count += 1) await sync(connection);
    expect((await now()).budget).toEqual({
      ...{ limit: 20, left: 0, freeAt: '2026-03-11T16:00:00.000Z' },
    });
    const sent = bridge.requests.length;
    for (const action of ['sync', 'accounts']) {
      const { status, body } = await call('POST', `/connections/${connection.id}/${action}`);
      expect([status, body.error.code]).toEqual([422, 'budget']);
    }
    expect(bridge.requests).toHaveLength(sent);
    await syncDaily({ db, date: '2026-03-10' });
    expect(bridge.requests).toHaveLength(sent + 1);
    later(24);
    expect((await now()).budget.left).toBe(20);
  });
});

describe('the requests', () => {
  it('are stored before they are sent, so that one without an answer counts too', async () => {
    const { connection } = await connected();
    const { left } = (await now()).budget;
    let leftWhileSending: number | undefined;
    configureSync({
      http: async () => {
        leftWhileSending = (await now()).budget.left;
        throw new Error('No answer');
      },
    });
    const { budget, runs } = await sync(connection);
    expect([leftWhileSending, budget.left]).toEqual([left - 1, left - 1]);
    expect(runs[0]).toMatchObject({ status: 'failed', requests: 1 });
  });

  it('are not forgotten when the clock is put back, and are free again a day later', async () => {
    // Without an account to sync, so that no request of the daily sync changes the count.
    const { id } = await connect();
    for (let count = 0; count < 19; count += 1) await call('POST', `/connections/${id}/accounts`);
    later(-72);
    expect((await now()).budget).toMatchObject({ left: 0 });
    await syncDaily({ db, date: '2026-03-07' });
    later(24);
    expect((await now()).budget).toMatchObject({ left: 20 });
  });
});

describe('the daily sync', () => {
  const daily = (date = '2026-03-10') => syncDaily({ db, date });

  it('runs once a day, and after a failure three times at most', async () => {
    await connected();
    bridge.answer = () => ({ status: 503, body: '' });
    await expect(daily()).rejects.toThrow('could not sync');
    await expect(daily()).rejects.toThrow();
    await daily();
    await daily();
    expect((await now()).runs.map(({ status }) => status)).toEqual(['failed', 'failed', 'failed']);
    later(24);
    bridge.answer = null;
    await daily('2026-03-11');
    await daily('2026-03-11');
    expect((await now()).runs).toHaveLength(4);
    expect((await now()).runs[0]).toMatchObject({ trigger: 'daily', status: 'succeeded' });
  });

  it('is made up for on the same day after a restart cut it short', async () => {
    const { connection } = await connected();
    db.insert(syncRuns)
      .values({
        ...{ connectionId: connection.id, trigger: 'daily', status: 'running' },
        startedAt: new Date().toISOString(),
      })
      .run();
    await expect(daily(), 'it could still be going on, so ask again later').rejects.toThrow();
    later(1);
    await daily();
    expect((await now()).runs.map(({ status }) => status)).toEqual(['succeeded', 'failed']);
  });
});

describe('the hand-over to the import', () => {
  it('waits until the owner agrees with the first rows of an account', async () => {
    const { connection, chequing } = await connected();
    await sync(connection);
    expect(nextHandover(db, connection.id)).toBeNull();
    const { reading } = await waitingFor(connection, 'US Dollars');
    const link = linkOf(connection, 'Chequing');
    const other = await call('PATCH', `/links/${link.id}`, { checkedFor: reading });
    expect(other.status, 'what was seen of another account').toBe(409);
    await agree(connection, 'Chequing');
    const { id: key } = linkOf(connection, 'Chequing');
    const of = { accountKey: key, currency: 'CAD' };
    expect(nextHandover(db, connection.id)).toEqual({
      runId: (await now()).runs[0]?.id,
      idSource: 'simplefin:bridge.example',
      asAnother: [],
      asked: [],
      eitherSign: [],
      routes: [{ key, currency: 'CAD', rows: 2, accountId: chequing.id }],
      readings: { [key]: expect.any(String) },
      known: { rows: 0, live: 0, leftOut: 0 },
      seen: [{ linkId: key, reach: '2025-12-12', present: [] }],
      parsed: {
        rows: [
          expect.objectContaining({
            ...{ ...of, line: 1, date: '2026-03-08', amount: -3000, externalId: idOf('T1') },
            ...{ description: 'CORNER GROCER 0042', name: 'Corner Grocer', pending: false },
          }),
          expect.objectContaining({ line: 2, name: 'PAYROLL', amount: 214_050 }),
        ],
        balances: [{ ...of, date: '2026-03-09', balance: 152_075 }],
        periods: [{ ...of, from: '2025-12-12', to: '2026-03-10' }],
        ...{ linesLeftOut: 0, hasInvestments: false, balanceDisagrees: false },
      },
    });
  });

  it('happens once for each account, and what was handed over does not come again', async () => {
    const { connection } = await connected();
    await sync(connection);
    await agree(connection, 'Chequing');
    handOver(connection);
    expect(nextHandover(db, connection.id), 'the other account is not checked').toBeNull();
    const after = await now();
    expect(linkOf(after, 'Chequing').waiting).toBe(0);
    expect(linkOf(after, 'US Dollars').waiting).toBe(1);
    expect((await sync(connection)).runs[0]).toMatchObject({ waiting: 0 });

    const { id: accountId } = addAccount(db, { name: 'Other' });
    await map(connection, 'Chequing', { to: 'account', accountId });
    const again = await sync(connection);
    expect(linkOf(again, 'Chequing'), 'another account needs all of it').toMatchObject({
      ...{ waiting: 2, needsCheck: true },
    });
  });

  it('turns the balance around for a card that shows what is owed', async () => {
    const connection = await connect();
    await map(connection, 'Card', { to: 'new', name: 'Card', type: 'credit_card' });
    await sync(connection);
    const { id } = linkOf(connection, 'Card');
    expect((await waitingFor(connection, 'Card')).balance?.bank).toBe(31_000);
    await call('PATCH', `/links/${id}`, { invertBalance: true });
    expect((await waitingFor(connection, 'Card')).balance?.bank).toBe(-31_000);
  });
});

describe('what the owner agreed with', () => {
  const isAsked = async () => linkOf(await now(), 'Chequing').needsCheck;
  async function checked() {
    const all = await connected();
    await sync(all.connection);
    expect((await agree(all.connection, 'Chequing')).status).toBe(200);
    expect(await isAsked()).toBe(false);
    return all;
  }
  /** Brings one more row, because an account without any rows that wait has nothing to check. */
  async function syncMore(connection: SyncConnection) {
    bridge.set.accounts[0]?.transactions?.push({
      ...{ id: `N${bridge.requests.length}`, posted: seconds('2026-03-09T00:00:00Z') },
      ...{ amount: '-1.00', description: 'CAFE' },
    });
    return sync(connection);
  }

  it('is asked again after it was left out and given the same account', async () => {
    const { connection, chequing } = await checked();
    await map(connection, 'Chequing', { to: 'none' });
    await map(connection, 'Chequing', { to: 'account', accountId: chequing.id });
    await syncMore(connection);
    expect(await isAsked()).toBe(true);
    expect(nextHandover(db, connection.id)).toBeNull();
  });

  it('is asked again when the balance is turned around, and turned back', async () => {
    const { connection } = await checked();
    const { reading } = await waitingFor(connection, 'Chequing');
    const { id } = linkOf(connection, 'Chequing');
    await call('PATCH', `/links/${id}`, { invertBalance: true });
    expect(await isAsked()).toBe(true);
    const stale = await call('PATCH', `/links/${id}`, { checkedFor: reading });
    expect(stale.status, 'seen before the change').toBe(409);
    await call('PATCH', `/links/${id}`, { invertBalance: false });
    expect(await isAsked()).toBe(true);
    await agree(connection, 'Chequing');
    expect(await isAsked()).toBe(false);
  });

  it('is asked again when the bank changes the currency, and changes it back', async () => {
    const { connection } = await checked();
    const [account] = bridge.set.accounts;
    for (const currency of ['USD', 'CAD']) {
      Object.assign(account ?? {}, { currency });
      await call('POST', `/connections/${connection.id}/accounts`);
      expect(nextHandover(db, connection.id)).toBeNull();
    }
    expect(await isAsked()).toBe(true);
  });

  it('can be the balance alone, when the first sync has no rows', async () => {
    const connection = await connect();
    await map(connection, 'Card', { to: 'new', name: 'Card', type: 'credit_card' });
    await sync(connection);
    expect(linkOf(await now(), 'Card')).toMatchObject({ waiting: 0, needsCheck: true });
    expect((await agree(connection, 'Card')).status).toBe(200);
    expect(nextHandover(db, connection.id)?.parsed.balances).toMatchObject([{ balance: 31_000 }]);
  });
});

describe('an account that the bank gives in another currency', () => {
  it('gets nothing until the owner chooses an account again', async () => {
    const { connection, chequing } = await connected();
    await sync(connection);
    await agree(connection, 'Chequing');
    const [account] = bridge.set.accounts;
    account?.transactions?.push({
      ...{ id: 'T9', posted: seconds('2026-03-10T00:00:00Z'), amount: '-77.00' },
      description: 'IN DOLLARS',
    });
    Object.assign(account ?? {}, { currency: 'USD' });
    later(1);
    const after = await sync(connection);
    expect(after.runs[0]).toMatchObject({ status: 'partial', waiting: 0 });
    const message = '“Chequing 0021” is in USD at your bank now, and “Everyday” is in CAD.';
    expect(after.runs[0]?.errors).toEqual([
      { code: 'currency', message: expect.stringContaining(message), remoteId: 'C1/A1' },
    ]);
    expect(after.lastError).toContain(message);
    const link = linkOf(after, 'Chequing');
    expect(link).toMatchObject({
      ...{ problem: 'currency', currency: 'USD', needsCheck: false, waiting: 2 },
      lastSyncedAt: linkOf(after, 'US Dollars').lastSyncedAt?.replace('T17', 'T16'),
    });
    expect(nextHandover(db, connection.id)).toBeNull();
    const old = await waitingFor(after, 'Chequing');
    expect([old.currency, old.rows.length], 'what came before, as it was').toEqual(['CAD', 2]);
    expect((await agree(after, 'Chequing')).status).toBe(409);
    const same = await map(after, 'Chequing', { to: 'account', accountId: chequing.id });
    expect(same.body.error.code).toBe('currency_mismatch');

    const { id: accountId } = addAccount(db, { name: 'New dollars', currency: 'USD' });
    await map(after, 'Chequing', { to: 'account', accountId });
    expect(linkOf(await now(), 'Chequing')).toMatchObject({ problem: null, waiting: 0 });
    const done = await sync(connection);
    expect(linkOf(done, 'Chequing')).toMatchObject({ waiting: 3, needsCheck: true });
  });

  it('goes on by itself when the bank corrects it, and asks for a check', async () => {
    const { connection } = await connected();
    await sync(connection);
    await agree(connection, 'Chequing');
    for (const [currency, problem] of [
      ['USD', 'currency'],
      ['CAD', null],
    ]) {
      Object.assign(bridge.set.accounts[0] ?? {}, { currency });
      expect(linkOf(await sync(connection), 'Chequing').problem).toBe(problem);
    }
    expect(linkOf(await now(), 'Chequing')).toMatchObject({ waiting: 2, needsCheck: true });
  });

  it('hands nothing over when it is the account here that has another currency', async () => {
    const { connection, chequing } = await connected();
    await sync(connection);
    await agree(connection, 'Chequing');
    expect(nextHandover(db, connection.id)).not.toBeNull();
    db.update(accounts).set({ currency: 'USD' }).where(eq(accounts.id, chequing.id)).run();
    expect(nextHandover(db, connection.id)).toBeNull();
  });

  it('gets nothing either when it was noticed before the sync', async () => {
    const { connection } = await connected();
    Object.assign(bridge.set.accounts[0] ?? {}, { currency: 'EUR' });
    await call('POST', `/connections/${connection.id}/accounts`);
    expect(linkOf(await now(), 'Chequing').problem).toBe('currency');
    expect((await sync(connection)).runs[0]).toMatchObject({ status: 'partial', waiting: 1 });
    expect(linkOf(await now(), 'Chequing')).toMatchObject({ waiting: 0, lastSyncedAt: null });
  });
});

describe('a connection that is linked again', () => {
  const elsewhere = accessUrl.replace('bridge.example', 'other.example');

  it('asks for each account again when the provider is another one', async () => {
    const { connection } = await connected();
    await sync(connection);
    await agree(connection, 'Chequing');
    const moved = await relink(connection, elsewhere);
    expect(moved.host).toBe('other.example');
    expect(linkOf(moved, 'Chequing')).toMatchObject({
      ...{ problem: 'provider', needsCheck: false, waiting: 2, lastSyncedAt: null },
    });
    expect(linkOf(moved, 'Card').problem, 'it goes nowhere').toBeNull();
    expect(nextHandover(db, connection.id)).toBeNull();
    expect((await agree(moved, 'Chequing')).status, 'only the old rows are there').toBe(409);

    const after = await sync(connection);
    expect(linkOf(after, 'Chequing')).toMatchObject({
      ...{ waiting: 4, waitingFromBefore: 2, needsCheck: true },
    });
    const before = await waitingFor(after, 'Chequing');
    expect(before.replacesFrom).toBe('2026-03-08');
    expect(before.rows.map(({ from }) => from)).toEqual([null, OLD, null, OLD]);
    expect(nextHandover(db, connection.id), 'nobody agreed yet').toBeNull();

    await agree(after, 'Chequing');
    expect(linkOf(await now(), 'Chequing')).toMatchObject({ problem: null, needsCheck: false });
    expect(await idsWaiting(connection), 'each of them once').toEqual([ofNew('T2'), ofNew('T1')]);
  });

  const OLD = 'bridge.example';
  const ofNew = (id: string) => idOf(id, 'C1/A1', 'other.example');
  const idsWaiting = async (connection: SyncConnection) =>
    (await waitingFor(connection, 'Chequing')).rows.map(({ externalId }) => externalId);
  const bought = (id: string, daysAgo: number) => ({
    ...{ id, posted: Math.floor(Date.now() / 1000) - daysAgo * 86_400, amount: '-1.00' },
    description: `ROW ${id}`,
  });
  const chequingHas = (...rows: object[]) =>
    Object.assign(bridge.set.accounts[0] ?? {}, { transactions: rows });

  it('loses no row that a provider with a shorter memory does not send', async () => {
    const { connection } = await connected();
    const all = [5, 20, 40, 60, 80].map((daysAgo) => bought(`D${daysAgo}`, daysAgo));
    chequingHas(...all);
    await sync(connection);
    await relink(connection, elsewhere);
    chequingHas(...all.slice(0, 2));
    const { runs } = await sync(connection);
    expect(runs[0]).toMatchObject({ status: 'succeeded' });
    const old = ['D5', 'D20', 'D40', 'D60', 'D80'].map((id) => idOf(id));
    expect(await idsWaiting(connection), 'it can be the account of someone else').toEqual(
      expect.arrayContaining([...old, ofNew('D5'), ofNew('D20')]),
    );
    await agree(connection, 'Chequing');
    const { rows } = await waitingFor(connection, 'Chequing');
    expect(rows.map(({ externalId, from }) => [externalId, from])).toEqual([
      [ofNew('D5'), null],
      [ofNew('D20'), null],
      ...old.slice(2).map((id) => [id, OLD]),
    ]);
    const first = handOver(connection);
    expect(first.parsed.rows.map(({ externalId }) => externalId).sort()).toEqual(
      old.slice(2).sort(),
    );
    const { periods, balances } = first.parsed;
    expect([periods[0]?.to, balances], 'only what is left of it').toEqual(['2026-02-17', []]);
    expect(handOver(connection).parsed.rows).toHaveLength(2);
  });

  it('replaces nothing before an answer is complete, and hands over nothing twice', async () => {
    const { connection } = await connected();
    chequingHas(bought('D5', 5), bought('D50', 50));
    await sync(connection);
    await relink(connection, elsewhere);
    bridge.set.errlist = [{ code: 'act.failed', msg: 'Failed', conn_id: 'C1', account_id: 'A1' }];
    const partly = await sync(connection);
    expect(linkOf(partly, 'Chequing')).toMatchObject({ waiting: 4, needsCheck: true });
    expect((await waitingFor(partly, 'Chequing')).replacesFrom).toBeNull();
    await agree(connection, 'Chequing');
    expect(linkOf(await now(), 'Chequing').waiting).toBe(4);
    const handed = handOver(connection).parsed.rows.map(({ externalId }) => externalId);
    expect(handed.sort()).toEqual([ofNew('D5'), ofNew('D50')]);
    expect(nextHandover(db, connection.id), 'the old ones wait').toBeNull();
    bridge.set.errlist = [];
    chequingHas(bought('D5', 5));
    // The first complete answer. What was imported since counts as sent.
    expect(linkOf(await sync(connection), 'Chequing').waiting).toBe(0);
  });

  it('keeps all of it when the new provider has no rows at all', async () => {
    const { connection } = await connected();
    await sync(connection);
    await relink(connection, elsewhere);
    chequingHas();
    await sync(connection);
    await agree(connection, 'Chequing');
    expect(await idsWaiting(connection)).toEqual([idOf('T2'), idOf('T1')]);
    expect(handOver(connection).parsed.rows).toHaveLength(2);
  });

  it('keeps what only the other provider sent when it goes back to the first one', async () => {
    const { connection } = await connected();
    const between = (id: string, daysAgo: number) => ({ ...bought(id, daysAgo), amount: '-7.00' });
    chequingHas(bought('FIRST', 80));
    await sync(connection);
    await agree(connection, 'Chequing');
    await relink(connection, elsewhere);
    later(24 * 40);
    chequingHas(between('BETWEEN', 20));
    await sync(connection);
    await agree(connection, 'Chequing');
    expect(await idsWaiting(connection)).toEqual([ofNew('BETWEEN'), idOf('FIRST')]);

    later(24 * 80);
    await relink(connection, accessUrl);
    chequingHas(bought('LAST', 5));
    await sync(connection);
    const { rows, replaced } = await waitingFor(await now(), 'Chequing');
    expect([rows.length, replaced], 'and it is not announced as replaced').toEqual([3, 0]);
    await agree(connection, 'Chequing');
    expect(await idsWaiting(connection)).toEqual([idOf('LAST'), ofNew('BETWEEN'), idOf('FIRST')]);
  });

  it('replaces the old ones also when its rows come after an empty answer', async () => {
    const { connection } = await connected();
    chequingHas(bought('D2', 2), bought('D3', 3), bought('D50', 50));
    await sync(connection);
    await relink(connection, elsewhere);
    chequingHas();
    await sync(connection);
    await agree(connection, 'Chequing');
    chequingHas(bought('D2', 2));
    await sync(connection);
    // These are the first amounts of the new one to look at.
    await agree(connection, 'Chequing');
    expect(await idsWaiting(connection)).toEqual([ofNew('D2'), idOf('D3'), idOf('D50')]);
  });

  it('keeps an old row that a part of an answer lacked and no later one can have', async () => {
    const { connection } = await connected();
    const other = { ...bought('LACKED', 78), amount: '-3.00' };
    chequingHas(bought('D80', 80), bought('TWIN', 80), other);
    await sync(connection);
    await relink(connection, elsewhere);
    bridge.set.errlist = [{ code: 'act.failed', msg: 'Failed', conn_id: 'C1', account_id: 'A1' }];
    chequingHas(bought('D80', 80));
    await sync(connection);
    later(24 * 57);
    bridge.set.errlist = [];
    chequingHas(bought('NOW', 1));
    await sync(connection);
    expect((await waitingFor(await now(), 'Chequing')).replaced).toBe(1);
    await agree(connection, 'Chequing');
    // One of the two that look the same goes, for the one that came.
    expect((await idsWaiting(connection)).sort()).toEqual(
      [ofNew('NOW'), ofNew('D80'), idOf('LACKED'), idOf('TWIN')].sort(),
    );
  });

  it('replaces an old row once, and not one more with each sync', async () => {
    const { connection } = await connected();
    chequingHas(bought('X1', 60));
    await sync(connection);
    await relink(connection, elsewhere);
    chequingHas(bought('X1', 60), bought('X2', 60));
    await sync(connection);
    await relink(connection, accessUrl);
    chequingHas(bought('NOW', 1));
    await sync(connection);
    await agree(connection, 'Chequing');
    const left = [idOf('NOW'), idOf('X1'), ofNew('X2')].sort();
    expect((await idsWaiting(connection)).sort()).toEqual(left);
    await sync(connection);
    expect((await idsWaiting(connection)).sort()).toEqual(left);
  });

  it('drops an old pending row that posted since, and not one of long ago', async () => {
    const { connection } = await connected();
    const pending = (id: string, daysAgo: number) => {
      const { posted, ...row } = bought(id, daysAgo);
      return { ...row, posted: 0, pending: true, transacted_at: posted };
    };
    chequingHas(pending('NEW', 1), pending('OLD', 40));
    await sync(connection);
    later(48);
    await relink(connection, elsewhere);
    chequingHas(bought('POSTED', 1));
    await sync(connection);
    expect((await waitingFor(await now(), 'Chequing')).replaced).toBe(1);
    await agree(connection, 'Chequing');
    expect(await idsWaiting(connection)).toEqual([ofNew('POSTED'), idOf('OLD')]);
  });

  it('gives another account here nothing of the old provider', async () => {
    const { connection } = await connected();
    await sync(connection);
    await relink(connection, elsewhere);
    bridge.set.errlist = [{ code: 'act.failed', msg: 'Failed', conn_id: 'C1', account_id: 'A1' }];
    chequingHas(bought('OTHER', 1));
    await sync(connection);
    const { id: accountId } = addAccount(db, { name: 'Savings' });
    await map(connection, 'Chequing', { to: 'account', accountId });
    expect(linkOf(await now(), 'Chequing')).toMatchObject({ waiting: 1, waitingFromBefore: 0 });
    await agree(connection, 'Chequing');
    const { parsed, routes } = handOver(connection);
    expect(routes).toMatchObject([{ accountId }]);
    expect(parsed.rows.map(({ externalId }) => externalId)).toEqual([ofNew('OTHER')]);
    expect(nextHandover(db, connection.id)).toBeNull();
  });

  it('keeps its new state and names when a look-up with the old access ends late', async () => {
    for (const late of [
      { status: 403, body: '' },
      { status: 200, body: JSON.stringify(bridge.set).replaceAll('Chequing 0021', 'Old name') },
    ]) {
      const connection = await connect();
      const [sent, held] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      configureSync({
        http: async () => {
          sent.resolve();
          await held.promise;
          return late;
        },
      });
      const looking = call('POST', `/connections/${connection.id}/accounts`);
      await sent.promise;
      configureSync({ http: bridge.http });
      await relink(connection, accessUrl.replace('pass-', 'next-'));
      held.resolve();
      const { status, body } = await looking;
      expect(status).toBe(200);
      expect(body).toMatchObject({ status: 'active', lastError: null });
      expect(linkOf(body, 'Chequing').name).toBe('Chequing 0021');
      await call('DELETE', `/connections/${connection.id}`);
      bridge = fakeBridge();
      configureSync({ http: bridge.http });
    }
  });

  it('asks again too when it returns to the first provider', async () => {
    const { connection } = await connected();
    await sync(connection);
    await agree(connection, 'Chequing');
    await relink(connection, elsewhere);
    const back = await relink(connection, accessUrl);
    expect(linkOf(back, 'Chequing')).toMatchObject({ problem: 'provider', needsCheck: true });
    expect(nextHandover(db, connection.id)).toBeNull();
  });

  it('asks nothing when the provider is the same', async () => {
    const { connection } = await connected();
    await sync(connection);
    await agree(connection, 'Chequing');
    const same = await relink(connection, accessUrl.replace('pass-', 'next-'));
    expect(linkOf(same, 'Chequing')).toMatchObject({ problem: null, needsCheck: false });
    expect(nextHandover(db, connection.id)).not.toBeNull();
  });
});

describe('rows of a sync', () => {
  const failed = { code: 'act.failed', msg: 'Failed to get all transactions', conn_id: 'C1' };

  it('are not lost when two accounts have the same problem', async () => {
    const { connection } = await connected();
    bridge.set.errlist = [
      { ...failed, account_id: 'A1' },
      { ...failed, account_id: 'A2' },
    ];
    const { runs, links } = await sync(connection);
    expect(runs[0]).toMatchObject({
      status: 'partial',
      errors: [{ remoteId: 'C1/A1' }, { remoteId: 'C1/A2' }],
    });
    expect(links.map(({ lastSyncedAt }) => lastSyncedAt)).toEqual([null, null, null, null]);
  });

  it('are asked for again after a long pause of which a part is missing', async () => {
    const { connection } = await connected();
    await sync(connection);
    later(24 * 100);
    const [, ...others] = bridge.set.accounts;
    const answers = [{ ...bridge.set, accounts: others }, bridge.set];
    bridge.answer = () => ({ status: 200, body: JSON.stringify(answers.shift()) });
    const before = linkOf(await now(), 'Chequing').lastSyncedAt;
    const partly = await sync(connection);
    expect(partly.runs[0]).toMatchObject({
      ...{ status: 'partial', requests: 2, errors: [{ code: 'incomplete', remoteId: 'C1/A1' }] },
    });
    expect(linkOf(partly, 'Chequing').lastSyncedAt).toBe(before);
    expect(linkOf(partly, 'US Dollars').lastSyncedAt).not.toBe(before);
    bridge.answer = null;
    await sync(connection);
    expect(bridge.requests.at(-2)?.url.searchParams.get('start-date')).toBe(
      String(seconds('2026-03-03T00:00:00Z')),
    );
  });

  it('are complete in spite of a notice that stays', async () => {
    const { connection } = await connected();
    bridge.set.errlist = [{ code: 'gen.', msg: 'We moved to a new office' }];
    const after = await sync(connection);
    expect(after).toMatchObject({ lastError: null, runs: [{ status: 'succeeded' }] });
    expect(after.runs[0]?.errors).toEqual([
      { code: 'notice', message: 'We moved to a new office' },
    ]);
    expect(linkOf(after, 'Chequing').lastSyncedAt).not.toBeNull();
  });

  it('come again when they change, also back to what they were', async () => {
    const { connection } = await connected();
    const [row] = bridge.set.accounts[0]?.transactions ?? [];
    const amounts: number[] = [];
    for (const amount of ['-10.00', '-12.00', '-12.00', '-10.00', '-10.00']) {
      Object.assign(row ?? {}, { amount });
      amounts.push((await sync(connection)).runs[0]?.waiting ?? 0);
    }
    expect(amounts).toEqual([3, 1, 0, 1, 0]);
    await agree(connection, 'Chequing');
    for (let count = 0; count < 5; count += 1) handOver(connection);
    expect((await sync(connection)).runs[0]?.waiting, 'known after the import too').toBe(0);
    Object.assign(row ?? {}, { amount: '-12.00' });
    expect((await sync(connection)).runs[0]?.waiting).toBe(1);
  });

  describe('that the bank changed or no longer has', () => {
    const at = (day: string) => seconds(`2026-03-${day}T00:00:00Z`);
    const pending = (id: string, day: string) => ({
      ...{ id, posted: 0, transacted_at: at(day), pending: true, amount: '-9.00' },
      description: `PENDING ${id}`,
    });
    const posted = (id: string, day: string) => ({
      ...{ id, posted: at(day), amount: '-9.00', description: `POSTED ${id}` },
    });
    const chequingHas = (...rows: object[]) =>
      Object.assign(bridge.set.accounts[0] ?? {}, { transactions: rows });
    const waits = async (connection: SyncConnection) =>
      (await waitingFor(connection, 'Chequing')).rows.map(({ description }) => description).sort();

    it('go once a complete answer shows it', async () => {
      const { connection } = await connected();
      chequingHas(pending('P1', '09'), pending('P2', '09'), posted('T5', '08'));
      await sync(connection);
      later(24);
      // One comes back under another id, one under the same, and the bank took the third away.
      chequingHas(posted('N1', '10'), posted('P2', '10'));
      const after = await sync(connection);
      expect(linkOf(after, 'Chequing').waiting).toBe(2);
      expect(await waits(connection)).toEqual(['POSTED N1', 'POSTED P2']);
      expect(
        after.runs.map(({ waiting }) => waiting),
        'and the other account’s own',
      ).toEqual([2, 1]);
    });

    it('stay after an answer that may lack some', async () => {
      const { connection } = await connected();
      chequingHas(pending('P1', '09'), posted('T5', '08'));
      await sync(connection);
      bridge.set.errlist = [{ ...failed, account_id: 'A1' }];
      chequingHas(posted('P1', '10'));
      await sync(connection);
      expect(await waits(connection)).toEqual(['PENDING P1', 'POSTED P1', 'POSTED T5']);
      bridge.set.errlist = [];
      await sync(connection);
      expect(await waits(connection)).toEqual(['POSTED P1']);
    });

    it('go also when they were pending for weeks', async () => {
      const { connection } = await connected();
      chequingHas(pending('HOTEL', '09'), posted('T5', '08'));
      await sync(connection);
      later(24 * 15);
      await sync(connection);
      later(24 * 15);
      chequingHas(posted('N1', '10'));
      await sync(connection);
      expect(bridge.requests.at(-1)?.url.searchParams.get('start-date')).toBe(String(at('09')));
      // What is older than the overlap and was not asked for by itself is not news.
      expect(await waits(connection)).toEqual(['POSTED T5']);
    });

    it('stay when they are older than what was asked for', async () => {
      const { connection } = await connected();
      chequingHas(posted('OLD', '01'), posted('T5', '03'));
      await sync(connection);
      chequingHas(posted('N1', '09'));
      await sync(connection);
      expect(await waits(connection)).toEqual(['POSTED N1', 'POSTED OLD']);
    });

    it('stay after an answer without any rows, and all days are asked for until there are some', async () => {
      const { connection } = await connected();
      chequingHas();
      await sync(connection);
      chequingHas(posted('OLD', '01'), posted('T5', '08'));
      later(24);
      await sync(connection);
      expect(await waits(connection)).toEqual(['POSTED OLD', 'POSTED T5']);
      chequingHas();
      await sync(connection);
      expect(await waits(connection)).toEqual(['POSTED OLD', 'POSTED T5']);
    });

    it('come also for the days when the bank had lost sight of the account', async () => {
      const { connection } = await connected();
      const T5 = posted('T5', '08');
      chequingHas(T5);
      await sync(connection);
      chequingHas();
      for (let day = 0; day < 12; day += 1) {
        later(24);
        await sync(connection);
      }
      chequingHas(T5, posted('AWAY', '11'));
      await sync(connection);
      expect(await waits(connection)).toEqual(['POSTED AWAY', 'POSTED T5']);
    });

    it('stay when they are as old as the shortest month is long', async () => {
      const { connection } = await connected();
      const { id: accountId } = addAccount(db, { name: 'Other' });
      const daysAgo = (id: string, days: number) => ({
        ...posted(id, '10'),
        posted: at('10') - days * 86_400,
      });
      chequingHas(daysAgo('D28', 28), daysAgo('D2', 2));
      await sync(connection);
      await map(connection, 'Chequing', { to: 'account', accountId });
      chequingHas(daysAgo('D2', 2));
      await sync(connection);
      expect(await waits(connection)).toEqual(['POSTED D2', 'POSTED D28']);
    });

    it('stay when the bank only no longer goes back so far', async () => {
      const { connection } = await connected();
      const { id: accountId } = addAccount(db, { name: 'Other' });
      const daysAgo = (id: string, days: number) => ({
        ...posted(id, '10'),
        posted: at('10') - days * 86_400,
      });
      const all = [daysAgo('D80', 80), daysAgo('D40', 40), daysAgo('D35', 35), daysAgo('D5', 5)];
      chequingHas(...all, { ...pending('P60', '10'), transacted_at: at('10') - 60 * 86_400 });
      await sync(connection);
      // Another account here gets all that the bank still has.
      await map(connection, 'Chequing', { to: 'account', accountId });
      chequingHas(daysAgo('D40', 40), daysAgo('N1', 2));
      await sync(connection);
      expect(await waits(connection)).toEqual(['POSTED D40', 'POSTED D80', 'POSTED N1']);
    });

    it('come once when the bank moves one to an earlier day', async () => {
      const { connection } = await connected();
      chequingHas(posted('T5', '05'));
      await sync(connection);
      const { id: accountId } = addAccount(db, { name: 'Card' });
      await map(connection, 'Card', { to: 'account', accountId });
      // The new account makes the request reach further back than this one needs.
      chequingHas({ ...posted('T5', '01'), description: 'MOVED' });
      await sync(connection);
      expect(await waits(connection)).toEqual(['MOVED']);
    });

    it('come again when the import has them in another form', async () => {
      const { connection } = await connected();
      chequingHas(pending('P1', '09'));
      await sync(connection);
      await agree(connection, 'Chequing');
      handOver(connection);
      chequingHas(posted('P1', '10'));
      await sync(connection);
      expect(await waits(connection)).toEqual(['POSTED P1']);
      chequingHas(pending('P1', '09'));
      await sync(connection);
      expect(await waits(connection), 'it is again what the import has').toEqual([]);
    });
  });

  it('come once, also when two of them have one id', async () => {
    const { connection } = await connected();
    const [row] = bridge.set.accounts[0]?.transactions ?? [];
    bridge.set.accounts[0]?.transactions?.push({ ...row, amount: '-5.00' }, { ...row });
    expect((await sync(connection)).runs[0]?.waiting).toBe(4);
    expect((await sync(connection)).runs[0]?.waiting).toBe(0);
  });

  it('that were imported do not come again while a problem lasts', async () => {
    const { connection } = await connected();
    bridge.set.errlist = [{ ...failed, account_id: 'A1' }];
    Object.assign(bridge.set.accounts[0]?.transactions?.[0] ?? {}, {
      posted: seconds('2026-01-15T00:00:00Z'),
    });
    await sync(connection);
    await agree(connection, 'Chequing');
    expect(handOver(connection).parsed.rows).toHaveLength(2);
    expect((await sync(connection)).runs[0]).toMatchObject({ status: 'partial', waiting: 0 });
  });

  it('have ids that tell two accounts at the bank apart', async () => {
    const { connection, chequing } = await connected();
    await sync(connection);
    await agree(connection, 'Chequing');
    const first = handOver(connection);
    await map(connection, 'Chequing', { to: 'none' });
    const card = bridge.set.accounts[2] as { transactions: object[] };
    card.transactions = [
      { id: 'T1', posted: seconds('2026-03-09T00:00:00Z'), amount: '-8.00', description: 'BOOKS' },
    ];
    await map(connection, 'Card', { to: 'account', accountId: chequing.id });
    await sync(connection);
    await agree(connection, 'Card');
    const second = handOver(connection);
    const idsOf = ({ parsed }: typeof first) => parsed.rows.map(({ externalId }) => externalId);
    expect(idsOf(first)).toEqual([idOf('T1'), idOf('T2')]);
    expect(idsOf(second)).toEqual([idOf('T1', 'C2/A1')]);
    expect(second.routes[0]?.accountId).toBe(chequing.id);
  });
});

describe('a hand-over that is out of date', () => {
  const changes: [string, (connection: SyncConnection) => Promise<unknown>][] = [
    [
      'the account was changed',
      (connection) => {
        const { id: accountId } = addAccount(db, { name: 'Other' });
        return map(connection, 'Chequing', { to: 'account', accountId });
      },
    ],
    [
      'the account was changed and checked again',
      async (connection) => {
        const { id: accountId } = addAccount(db, { name: 'Other' });
        await map(connection, 'Chequing', { to: 'account', accountId });
        await agree(connection, 'Chequing');
      },
    ],
    ['the account was left out', (connection) => map(connection, 'Chequing', { to: 'none' })],
    [
      'the balance was turned around',
      (connection) =>
        call('PATCH', `/links/${linkOf(connection, 'Chequing').id}`, { invertBalance: true }),
    ],
  ];
  it.each(changes)('is refused when %s', async (_, change) => {
    const { connection } = await connected();
    await sync(connection);
    await agree(connection, 'Chequing');
    const handover = nextHandover(db, connection.id) ?? expect.fail();
    await change(connection);
    const before = await now();
    const batchId = addBatch();
    expect(() => finishHandover(db, connection.id, handover, batchId)).toThrow('changed since');
    expect(await now(), 'nothing is noted').toEqual(before);
    expect(db.select().from(syncRuns).all()).toMatchObject([{ importBatchId: null }]);
  });

  it('is refused the second time', async () => {
    const { connection } = await connected();
    await sync(connection);
    await agree(connection, 'Chequing');
    const handover = handOver(connection);
    expect(() => finishHandover(db, connection.id, handover, addBatch())).toThrow('changed since');
  });

  it('gives the rows to the new account when it is built again', async () => {
    const { connection } = await connected();
    await sync(connection);
    await agree(connection, 'Chequing');
    const { id: accountId } = addAccount(db, { name: 'Other' });
    await map(connection, 'Chequing', { to: 'account', accountId });
    await agree(connection, 'Chequing');
    expect(handOver(connection).routes).toMatchObject([{ accountId, rows: 2 }]);
  });
});

describe('the mock provider', () => {
  it('fits the same interface with a key instead of an address', async () => {
    configureSync({ http: null });
    const { id: accountId } = addAccount(db);
    const connection = await connect('demo', 'mock');
    await map(connection, 'Day to Day', { to: 'account', accountId });
    await map(connection, 'US Dollars', { to: 'new', name: 'Dollars', type: 'chequing' });
    const first = await sync(connection);
    expect(first.links.filter(({ waiting }) => waiting > 0)).toHaveLength(2);
    expect((await sync(connection)).runs[0]?.waiting, 'one more for each account').toBe(2);

    const failing = await connect('demo-failing', 'mock');
    await map(failing, 'Rewards', { to: 'new', name: 'Card', type: 'credit_card' });
    expect((await sync(failing)).runs[0]?.status).toBe('failed');
    expect((await sync(failing)).runs[0]?.status).toBe('succeeded');
  });
});

describe('the secret', () => {
  const kinds = ['log', 'info', 'warn', 'error', 'debug'] as const;

  it('is in no log line and no answer, whatever happens', async () => {
    const seen: string[] = [];
    for (const kind of kinds) {
      vi.spyOn(console, kind).mockImplementation((...values) => {
        // With all their properties, as Node prints them.
        for (const value of values) {
          const own = value instanceof Error ? Object.getOwnPropertyNames(value) : [];
          seen.push(String(value), JSON.stringify(value, [...own, 'message', 'stack']) ?? '');
        }
      });
    }
    const { app } = testApp({ db });
    const send = async (method: string, path: string, body?: object) => {
      const response = await app.request(`/api/sync${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: body && JSON.stringify(body),
      });
      const text = await response.text();
      seen.push(text, JSON.stringify([...response.headers]));
      return text ? JSON.parse(text) : null;
    };

    const credential = setupToken;
    await send('POST', '/connections', { provider: 'simplefin', credential, extra: 1 });
    await send('POST', '/connections', { provider: 'simplefin', credential: [credential] });
    const token = { provider: 'simplefin', credential };
    const connection = (await send('POST', '/connections', token)) as SyncConnection;
    await send('POST', '/connections', token);
    const link = linkOf(connection, 'Chequing');
    const { id: accountId } = addAccount(db);
    await send('PUT', `/links/${link.id}/mapping`, { to: 'account', accountId });
    await send('POST', `/connections/${connection.id}/sync`);

    // A provider that repeats what it was sent. The setup token is not among that: it is used up.
    const known = secrets.filter((secret) => !secret.includes('claim') && secret !== setupToken);
    const quotes = `Refused ${accessUrl} for ${known.join(' ')}`;
    const failures: NonNullable<typeof bridge.answer>[] = [
      () => ({ status: 200, body: quotes }),
      () => ({ status: 403, body: quotes }),
      () => ({ status: 500, body: quotes }),
      () => Promise.reject(new Error(quotes)),
      // What Node does with an address it cannot read: the text is a property of the error.
      () => Promise.reject(Object.assign(new TypeError('Invalid URL'), { input: accessUrl })),
    ];
    for (const answer of failures) {
      bridge.answer = answer;
      await send('POST', `/connections/${connection.id}/sync`);
      await send('POST', `/connections/${connection.id}/accounts`);
      await send('POST', `/connections/${connection.id}/relink`, { credential });
      await syncDaily({ db, date: '2026-03-10' }).catch((error) => seen.push(String(error)));
    }
    bridge.answer = null;
    bridge.set.errlist = [{ code: 'gen.', msg: quotes }];
    for (const account of bridge.set.accounts) account.name = quotes;
    await send('POST', `/connections/${connection.id}/sync`);
    await send('GET', '');
    await send('GET', `/links/${link.id}/waiting`);
    await send('DELETE', `/connections/${connection.id}`);

    // A database that cannot save it: the failed query quotes its values.
    bridge = fakeBridge();
    configureSync({ http: bridge.http });
    db.$client.exec(
      "create trigger refuse before insert on sync_connections begin select raise(abort, 'no'); end",
    );
    const refused = await send('POST', '/connections', token);
    expect(refused.error.code).toBe('unexpected');

    expect(seen.length).toBeGreaterThan(40);
    const all = seen.join('\n');
    expect(all).toContain('A bank connection failed unexpectedly');
    for (const secret of secrets) expect(all).not.toContain(secret);
  });

  it.each(['deleted', 'linked again'])('is gone from the file once it is %s', async (end) => {
    const folder = mkdtempSync(join(tmpdir(), 'openfin-sync-'));
    const path = join(folder, 'test.db');
    /** Every file of the database, so the main one, the write-ahead log and its index. */
    const isStored = (text: string) =>
      readdirSync(folder).some((name) => readFileSync(join(folder, name)).includes(text));
    const next = accessUrl.replace('pass-', 'next-');
    const [oldPart, nextPart] = ['Xw77RrT0', 'next-Xw77RrT0'];

    db = openDatabase(path);
    const restart = () => {
      closeDatabase(db);
      db = openDatabase(path);
      call = requester(testApp({ db }).app, '/api/sync');
    };
    const syncSeveral = async (connection: SyncConnection, from: number) => {
      for (let count = from; count < from + 5; count += 1) {
        bridge.set.accounts[0]?.transactions?.push(
          ...Array.from({ length: 30 }, (_, index) => ({
            ...{ id: `N${count}-${index}`, posted: seconds('2026-03-09T00:00:00Z') },
            ...{ amount: `-${index}.10`, description: 'A PURCHASE WITH A FAIRLY LONG TEXT' },
          })),
        );
        expect((await sync(connection)).runs[0]?.waiting).toBeGreaterThanOrEqual(30);
      }
    };
    try {
      call = requester(testApp({ db }).app, '/api/sync');
      const { connection } = await connected();
      restart();
      await syncSeveral(connection, 0);
      expect(isStored(oldPart), 'this test can find it').toBe(true);
      restart();
      if (end === 'linked again') {
        await relink(connection, next);
        expect(isStored(`pass-${oldPart}`)).toBe(false);
        expect(isStored(nextPart)).toBe(true);
        await syncSeveral(connection, 5);
        restart();
      }
      await call('DELETE', `/connections/${connection.id}`);
      expect(isStored(oldPart), 'while it is open').toBe(false);
      closeDatabase(db);
      expect(isStored(oldPart), 'once it is closed').toBe(false);
    } finally {
      if (db.$client.open) closeDatabase(db);
      rmSync(folder, { recursive: true });
    }
  });
});
