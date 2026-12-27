import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Database } from '../../../db/client.ts';
import { importTombstones, syncRuns, transactionExternalIds } from '../../../db/schema/index.ts';
import type { SyncConnection, SyncRow } from '../../../shared/sync.ts';
import {
  addAccount,
  addTransaction,
  requester,
  statementsDuring,
  testApp,
} from '../../lib/testing.ts';
import { contentKey } from '../imports/dedupe.ts';
import { contentSource } from '../imports/known.ts';
import { nextHandover } from './handover.ts';
import { idSourceOf, mappedLinks, readingOf } from './service.ts';
import { configureSync } from './setup.ts';
import { changeState, findConnection } from './store.ts';
import { fakeBridge, setupToken } from './testing.ts';

let db: Database;
let accountId: string;
let connectionId: string;
let linkId: string;
let source: string;
let invertAmounts: Record<string, Record<string, boolean>>;

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2026-03-10T16:00:00Z'), toFake: ['Date'] });
  const { app, db: own } = testApp();
  db = own;
  configureSync({ http: fakeBridge().http });
  const call = requester(app, '/api/sync');
  const { body } = await call('POST', '/connections', {
    ...{ provider: 'simplefin', credential: setupToken },
  });
  const { id, links } = body as SyncConnection;
  connectionId = id;
  linkId = links.find(({ name }) => name.startsWith('Chequing'))?.id ?? expect.fail();
  accountId = addAccount(db, { name: 'Everyday' }).id;
  await call('PUT', `/links/${linkId}/mapping`, { to: 'account', accountId });
  const connection = findConnection(db, connectionId);
  source = idSourceOf(connection, connection.name);
  invertAmounts = { [linkId]: { [connection.name]: false } };
});
afterEach(() => {
  configureSync({ http: null });
  vi.useRealTimers();
});

const day = '2026-03-09';
const row = (id: string, amount = -335, values: Partial<SyncRow> = {}): SyncRow => ({
  ...{ externalId: `bridge.example/A1/${id}`, date: day, amount, description: 'TRANSIT' },
  ...{ payee: null, pending: false, ...values },
});
const print = (amount: number, occurrence = 0) =>
  `${contentKey({ accountId, date: day, amount, description: 'TRANSIT' })}:${occurrence}`;
const know = (transactionId: string, externalId: string, own = source) =>
  db
    .insert(transactionExternalIds)
    .values({ accountId, source: own, externalId, transactionId })
    .run();
/** A transaction that the bank sent as `id`, with the content of an amount. */
function imported(
  id: string,
  { amount = -335, ...values }: Partial<Parameters<typeof addTransaction>[1]> = {},
) {
  const { id: own } = addTransaction(db, {
    ...{ accountId, date: day, amount, originalDescription: 'TRANSIT' },
    ...{ fingerprint: print(amount), ...values },
  });
  know(own, row(id).externalId);
  return own;
}
const remember = (rowId: string, id: string | null, amount: number | null) =>
  db
    .insert(importTombstones)
    .values({
      ...{ accountId, rowId, source: id && source, externalId: id && row(id).externalId },
      fingerprint: amount === null ? null : print(amount),
    })
    .run();

/** Has these rows wait, beside those that are as they were. */
function wait(rows: SyncRow[], stillThere: SyncRow[]) {
  const { id: runId } = db
    .insert(syncRuns)
    .values({ connectionId, trigger: 'manual', status: 'succeeded', startedAt: '2026-03-10' })
    .returning()
    .get();
  const days = { since: '2026-03-01', until: '2026-03-10', balance: null };
  const connection = findConnection(db, connectionId);
  const { name: host } = connection;
  const account = { linkId, host, currency: 'CAD', ...days, rows, stillThere };
  const state = { waiting: [{ runId, accounts: [account] }], invertAmounts };
  const [link] = mappedLinks(db, connectionId);
  const reading = readingOf({ ...connection, state }, link ?? expect.fail());
  changeState(db, connectionId, () => ({ ...state, checked: { [linkId]: reading } }));
}
/** What the import gets beside the new rows, by the ids at the bank. */
function beside() {
  const { known, parsed } = nextHandover(db, connectionId) ?? expect.fail('nothing waits');
  const rows = known.rows === 0 ? [] : parsed.rows.slice(-known.rows);
  return { live: known.live, ids: rows.map(({ externalId }) => externalId.split('/').at(-1)) };
}

it('has the rows that are still there and look as a new one, or are pending', () => {
  imported('live');
  imported('other', { amount: -900 });
  imported('hold', { amount: -700, status: 'pending' });
  // The import would change it.
  imported('made pending', { status: 'pending', fingerprint: print(-335, 1) });
  imported('deleted', { fingerprint: print(-335, 2), deletedAt: '2026-03-10T00:00:00Z' });
  imported('deleted hold', {
    ...{ amount: -701, status: 'pending', deletedAt: '2026-03-10T00:00:00Z' },
  });
  // Corrected since, and known by what it was before too.
  know(imported('corrected', { amount: -901 }), print(-335, 3), contentSource);
  know(imported('corrected otherwise', { amount: -902 }), print(-903), contentSource);
  // One purchase that the bank reported twice, and two that had one id.
  remember('gone', 'gone', -904);
  remember('gone', 'gone as well', -335);
  remember('gone', null, -905);
  remember('first', 'used twice', -906);
  remember('second', 'used twice', -335);
  remember('third', 'used twice, the other way', -335);
  remember('fourth', 'used twice, the other way', -906);
  remember('without content', 'without content', null);
  remember('gone otherwise', 'gone otherwise', -907);
  // One that came again after it was gone: what is here counts, and not what is remembered.
  imported('again', { amount: -908 });
  remember('before', 'again', -335);

  const known = [
    ...['live', 'other', 'made pending', 'deleted', 'corrected', 'corrected otherwise'],
    ...['gone', 'gone as well', 'used twice', 'used twice, the other way', 'without content'],
    ...['gone otherwise', 'again', 'never seen', 'live'],
  ].map((id) => row(id));
  const holds = ['deleted hold', 'hold'].map((id) => row(id, -700, { pending: true }));
  wait([row('new')], [...known, ...holds]);
  expect(beside()).toEqual({
    // In the order of the answer, and one that came twice is there twice.
    ids: [
      ...['live', 'deleted', 'corrected', 'gone', 'gone as well', 'used twice'],
      ...['used twice, the other way', 'live', 'hold'],
    ],
    live: 4,
  });
  wait([row('new', -5)], known);
  expect(beside(), 'nothing alike').toEqual({ ids: [], live: 0 });
});

it('takes no id of another account or another host for it', () => {
  const id = imported('mine', { amount: -900 });
  const { id: other } = addAccount(db, { name: 'Other' });
  const { externalId } = row('theirs');
  db.insert(transactionExternalIds)
    .values([
      { accountId: other, source, externalId, transactionId: id },
      { accountId, source: 'simplefin:other.example', externalId, transactionId: id },
    ])
    .run();
  know(id, print(-335), contentSource);
  db.insert(importTombstones)
    .values([
      { accountId: other, rowId: 'gone', source, externalId, fingerprint: print(-335) },
      {
        ...{ accountId, rowId: 'gone there', source: 'simplefin:other.example', externalId },
        fingerprint: print(-335),
      },
    ])
    .run();
  wait([row('new')], [row('theirs'), row('mine')]);
  expect(beside()).toEqual({ ids: ['mine'], live: 1 });
});

it('asks no more of the database for many rows than for a few', async () => {
  const known: SyncRow[] = [];
  const add = (count: number) => {
    for (let index = known.length; index < count; index += 1) {
      const amount = index % 5 === 0 ? -335 : -1000 - index;
      if (index % 7 === 0) remember(`gone ${index}`, `T${index}`, amount);
      else imported(`T${index}`, { amount, fingerprint: print(amount, index) });
      known.push(row(`T${index}`, amount));
    }
  };
  const asked: number[] = [];
  const found: number[] = [];
  for (const count of [35, 2100]) {
    add(count);
    wait([row('new')], known);
    asked.push(await statementsDuring(db, () => found.push(beside().ids.length)));
  }
  expect(found).toEqual([7, 420]);
  expect(asked[1]).toBe(asked[0]);
});
