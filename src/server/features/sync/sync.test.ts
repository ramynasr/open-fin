import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, type Database, openDatabase } from '../../../db/client.ts';
import {
  accounts,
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
import { accessUrl, fakeBridge, seconds, secrets, setupToken } from './testing.ts';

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
const sync = async ({ id }: SyncConnection) => {
  const { status, body } = await call('POST', `/connections/${id}/sync`);
  expect(status).toBe(200);
  return body as SyncConnection;
};
const linkOf = ({ links }: SyncConnection, name: string) =>
  links.find((link) => link.name.startsWith(name)) ?? expect.fail(`No ${name}`);
const map = (connection: SyncConnection, name: string, mapping: object) =>
  call('PUT', `/links/${linkOf(connection, name).id}/mapping`, mapping);
const waitingFor = async (connection: SyncConnection, name: string) =>
  (await call('GET', `/links/${linkOf(connection, name).id}/waiting`)).body as WaitingRows;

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
    const row = { transactionId, externalId: 'T1' };
    db.insert(transactionExternalIds)
      .values([
        { ...row, source: 'simplefin', accountId: chequing.id },
        { ...row, source: 'file', accountId: chequing.id },
      ])
      .run();
    await map(connection, 'Chequing', { to: 'account', accountId });
    const ids = db.select().from(transactionExternalIds).all();
    expect(ids.map((id) => [id.source, id.accountId]).sort()).toEqual([
      ['file', chequing.id],
      ['simplefin', accountId],
    ]);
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
      { trigger: 'manual', status: 'succeeded', requests: 1, rows: 3, errors: [] },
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
    expect(runs[0]).toMatchObject({ rows: 2, status: 'succeeded' });
    expect(bridge.requests.at(-1)?.url.searchParams.get('start-date')).toBe(
      String(seconds('2026-03-03T00:00:00Z')),
    );
    expect((await sync(connection)).runs[0]).toMatchObject({ rows: 0 });
  });

  it('that fails says why, changes nothing, and works when tried again', async () => {
    const { connection } = await connected();
    bridge.answer = () => ({ status: 200, body: '{"accounts":' });
    const failed = await sync(connection);
    expect(failed.runs[0]).toMatchObject({
      ...{ status: 'failed', rows: 0, finishedAt: expect.any(String) },
      errors: [{ code: 'unreadable', message: expect.stringContaining('Nothing was saved') }],
    });
    expect(failed).toMatchObject({ lastError: failed.runs[0]?.errors[0]?.message });
    expect(failed.lastSyncedAt).toBeNull();
    expect(failed.links.every((link) => link.lastSyncedAt === null && !link.waiting)).toBe(true);
    bridge.answer = null;
    expect(await sync(connection)).toMatchObject({ lastError: null, runs: [{ rows: 3 }, {}] });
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
      { status: 'failed', rows: 0, errors: [{ code: 'interrupted' }] },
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
});

describe('the hand-over to the import', () => {
  const agree = (connection: SyncConnection, name: string, accountId: string) =>
    call('PATCH', `/links/${linkOf(connection, name).id}`, { checkedFor: accountId });

  it('waits until the owner agrees with the first rows of an account', async () => {
    const { connection, chequing, dollars } = await connected();
    await sync(connection);
    expect(nextHandover(db, connection.id)).toBeNull();
    expect((await agree(connection, 'Chequing', dollars.id)).status, 'another account').toBe(409);
    await agree(connection, 'Chequing', chequing.id);
    const { id: key } = linkOf(connection, 'Chequing');
    const of = { accountKey: key, currency: 'CAD' };
    expect(nextHandover(db, connection.id)).toEqual({
      runId: (await now()).runs[0]?.id,
      idSource: 'simplefin',
      routes: [{ key, currency: 'CAD', rows: 2, accountId: chequing.id }],
      parsed: {
        rows: [
          expect.objectContaining({
            ...{ ...of, line: 1, date: '2026-03-08', amount: -3000, externalId: 'T1' },
            ...{ description: 'CORNER GROCER 0042', name: 'Corner Grocer', pending: false },
          }),
          expect.objectContaining({ line: 2, name: 'PAYROLL', amount: 214_050 }),
        ],
        balances: [{ ...of, date: '2026-03-10', balance: 152_075 }],
        periods: [{ ...of, from: '2025-12-12', to: '2026-03-10' }],
        ...{ linesLeftOut: 0, hasInvestments: false, balanceDisagrees: false },
      },
    });
  });

  it('happens once for each account, and what was handed over does not come again', async () => {
    const { connection, chequing } = await connected();
    await sync(connection);
    await agree(connection, 'Chequing', chequing.id);
    const { importBatches } = await import('../../../db/schema/index.ts');
    const batch = db
      .insert(importBatches)
      .values({ source: 'sync', status: 'preview' })
      .returning()
      .get();
    const handover = nextHandover(db, connection.id) ?? expect.fail();
    finishHandover(db, connection.id, handover, batch.id);
    expect(nextHandover(db, connection.id), 'the other account is not checked').toBeNull();
    const after = await now();
    expect(linkOf(after, 'Chequing').waiting).toBe(0);
    expect(linkOf(after, 'US Dollars').waiting).toBe(1);
    expect((await sync(connection)).runs[0]).toMatchObject({ rows: 0 });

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

describe('the mock provider', () => {
  it('fits the same interface with a key instead of an address', async () => {
    configureSync({ http: null });
    const { id: accountId } = addAccount(db);
    const connection = await connect('demo', 'mock');
    await map(connection, 'Day to Day', { to: 'account', accountId });
    await map(connection, 'US Dollars', { to: 'new', name: 'Dollars', type: 'chequing' });
    const first = await sync(connection);
    expect(first.links.filter(({ waiting }) => waiting > 0)).toHaveLength(2);
    expect((await sync(connection)).runs[0]?.rows, 'one more for each account').toBe(2);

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

  it('is gone from the file once the connection is deleted or linked again', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'openfin-sync-'));
    const file = openDatabase(join(folder, 'test.db'));
    const isStored = (text: string) =>
      readdirSync(folder).some((name) => readFileSync(join(folder, name)).includes(text));
    try {
      const own = requester(testApp({ db: file }).app, '/api/sync');
      const { body } = await own('POST', '/connections', {
        ...{ provider: 'simplefin', credential: setupToken },
      });
      expect(isStored(accessUrl)).toBe(true);
      const next = accessUrl.replace('pass-', 'next-');
      bridge.answer = () => ({ status: 200, body: next });
      await own('POST', `/connections/${body.id}/relink`, { credential: setupToken });
      expect([isStored(accessUrl), isStored(next)]).toEqual([false, true]);
      await own('DELETE', `/connections/${body.id}`);
      expect(isStored(next)).toBe(false);
    } finally {
      closeDatabase(file);
      rmSync(folder, { recursive: true });
    }
  });
});
