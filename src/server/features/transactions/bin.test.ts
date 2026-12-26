import { existsSync, readdirSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../../db/client.ts';
import {
  attachments,
  importTombstones,
  transactions,
  transactionTags,
  transfers,
} from '../../../db/schema/index.ts';
import { attachmentUploadType } from '../../../shared/attachments.ts';
import type { DeletedTransaction, PurgeResult } from '../../../shared/transactions.ts';
import {
  addAccount,
  addPayee,
  addTag,
  addTransaction,
  requester,
  testApp,
} from '../../lib/testing.ts';
import { fileApp } from '../data/testing.ts';
import { importCalls, statement } from '../imports/testing.ts';

let db: Db;
let app: ReturnType<typeof testApp>['app'];
let accountId: string;
const use = (server: { db: Db; app: typeof app }) => {
  ({ db, app } = server);
  accountId = addAccount(db, { name: 'Everyday' }).id;
};
beforeEach(() => use(testApp()));

const call = (method: string, path: string, json?: object) =>
  requester(app, '/api/transactions')(method, path, json);
const { importFile, undo, upload } = importCalls(() => ({ app, accountId }));

const add = (values: Partial<Parameters<typeof addTransaction>[1]> = {}) =>
  addTransaction(db, { accountId, amount: -1000, ...values }, 'manual').id;
const remove = async (...ids: string[]) => {
  const json = { target: { kind: 'rows', ids } };
  expect((await call('POST', '/bulk/delete', json)).status).toBe(200);
};
const bin = async (): Promise<DeletedTransaction[]> => (await call('GET', '/deleted')).body;
const purge = async (...ids: string[]): Promise<PurgeResult> => {
  const { status, body } = await call('POST', '/deleted/purge', { ids });
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
};
const all = () => db.select().from(transactions).orderBy(transactions.date).all();

describe('the bin', () => {
  it('lists what was deleted, the last one first, and splits once', async () => {
    const parts = [{ amount: -400 }, { amount: -600 }];
    const payeeId = addPayee(db, 'Harbour Bakery').id;
    const [plain, split, live] = [add({ payeeId }), add({ parts }), add()];
    expect(await bin()).toEqual([]);
    await remove(plain);
    const isPlain = eq(transactions.id, plain);
    db.update(transactions).set({ deletedAt: '2026-04-01T10:00:00.000Z' }).where(isPlain).run();
    await remove(split);

    const found = await bin();
    expect(found.map(({ id }) => id)).toEqual([split, plain]);
    expect(found[1]).toEqual({
      ...{ id: plain, accountId, currency: 'CAD', date: '2026-03-10', amount: -1000 },
      ...{ payeeName: 'Harbour Bakery', originalDescription: null, files: [] },
      deletedAt: '2026-04-01T10:00:00.000Z',
    });
    expect(found.map(({ id }) => id)).not.toContain(live);
  });

  it('gives a transaction back as it was', async () => {
    const tag = addTag(db, 'Trip').id;
    const id = add({ notes: 'Mine', tagIds: [tag] });
    const before = (await call('GET', `/${id}`)).body;
    await remove(id);
    expect((await call('POST', '/bulk/restore', { ids: [id] })).body.changed).toBe(1);
    expect(await bin()).toEqual([]);
    expect((await call('GET', `/${id}`)).body).toEqual(before);
  });
});

describe('deleting for good', () => {
  it('removes a split with its parts, tags and links, and nothing else', async () => {
    const tagIds = [addTag(db, 'Trip').id];
    const parts = [{ amount: -400, tagIds }, { amount: -600 }];
    const split = add({ parts, tagIds });
    const savings = addAccount(db, { name: 'Savings' }).id;
    const [out, into] = [add(), add({ accountId: savings, amount: 1000 })];
    db.insert(transfers).values({ outTransactionId: out, inTransactionId: into }).run();
    const kept = add({ tagIds });
    await remove(split, out, kept);

    expect(await purge(split, out)).toEqual({ purged: 2, kept: 0 });
    expect(
      all()
        .map(({ id }) => id)
        .sort(),
    ).toEqual([into, kept].sort());
    expect(db.select().from(transfers).all()).toEqual([]);
    expect(
      db
        .select()
        .from(transactionTags)
        .all()
        .map(({ transactionId }) => transactionId),
    ).toEqual([kept]);
    expect((await bin()).map(({ id }) => id)).toEqual([kept]);
    // The Undo of a message can come after it.
    expect((await call('POST', '/bulk/restore', { ids: [split] })).body.changed).toBe(0);
    expect((await call('POST', `/${split}/restore`)).status).toBe(404);
  });

  it('leaves alone what is not in the bin, and a part of a split that is', async () => {
    const split = add({ parts: [{ amount: -400 }, { amount: -600 }] });
    const live = add();
    await remove(split);
    const part = all().find(({ parentId }) => parentId === split)?.id ?? '';
    expect(await purge(live, part)).toEqual({ purged: 0, kept: 0 });
    expect(all()).toHaveLength(4);
    expect((await call('POST', '/deleted/purge', { ids: [] })).status).toBe(400);
  });

  it('deletes the files too, unless another transaction has the same', async () => {
    const server = fileApp();
    use(server);
    const stored = () =>
      existsSync(`${server.path}.files`) ? readdirSync(`${server.path}.files`) : [];
    const attach = async (to: string, text: string) => {
      const query = new URLSearchParams({ transaction: to, name: `${text}.png` });
      const response = await app.request(`/api/attachments?${query}`, {
        method: 'POST',
        headers: { 'content-type': attachmentUploadType },
        body: new Uint8Array(Buffer.from(`\x89PNG\r\n\x1a\n${text}`, 'latin1')),
      });
      expect(response.status).toBe(201);
      return (await response.json()).id as string;
    };
    const [first, second] = [add(), add()];
    await attach(first, 'shared');
    const own = await attach(first, 'own');
    await attach(second, 'shared');
    await remove(first);
    expect((await bin())[0]?.files.map(({ fileName }) => fileName)).toEqual([
      'shared.png',
      'own.png',
    ]);
    expect(stored()).toHaveLength(2);

    await purge(first);
    expect(stored()).toHaveLength(1);
    expect(db.select().from(attachments).all()).toMatchObject([{ transactionId: second }]);
    expect((await app.request(`/api/attachments/${own}/file`)).status).toBe(404);
    await remove(second);
    await purge(second);
    expect(stored()).toEqual([]);
  });
});

describe('an imported transaction that was deleted for good', () => {
  const twice: [string, string, string, string][] = [
    ['K1', '2026-03-03', '-5.00', 'CAFE'],
    ['K2', '2026-03-03', '-5.00', 'CAFE'],
  ];

  it('stays away when its file is imported again, also after the first import is undone', async () => {
    const { id } = await importFile(statement(twice));
    const gone = all()[0]?.id ?? '';
    await remove(gone);
    await purge(gone);
    expect(db.select().from(importTombstones).all()).toMatchObject([
      { rowId: gone, accountId, source: 'file', externalId: 'K1' },
    ]);
    expect((await upload(statement(twice))).proposed).toMatchObject({
      ...{ new: 0, duplicate: 1, deleted: 1 },
    });
    await undo(id);
    expect((await importFile(statement(twice))).counts).toMatchObject({ added: 1, deleted: 1 });
  });

  it('stays away when only its content is known', async () => {
    await importFile('signed.csv');
    const gone = all()[2]?.id ?? '';
    await remove(gone);
    await purge(gone);
    expect((await upload('signed.csv')).proposed).toMatchObject({ duplicate: 6, deleted: 1 });
  });

  it('is one purchase and no more, also when it had come back before', async () => {
    const once = statement(twice.slice(0, 1));
    const { id } = await importFile(once);
    const first = all()[0]?.id ?? '';
    await remove(first);
    await undo(id);
    const { call, commit, decide } = importCalls(() => ({ app, accountId }));
    const next = await call<{ id: string }>('GET', `/${(await upload(once)).id}`);
    await decide(next.id, { action: 'add', rows: { proposal: 'deleted', except: [] } });
    await commit(next.id);
    const again = all()[0]?.id ?? '';
    await remove(again);
    await purge(again);
    await undo(next.id);
    const facts = db.select().from(importTombstones).all();
    expect(new Set(facts.map(({ rowId }) => rowId))).toEqual(new Set([again]));
    expect((await upload(statement(twice))).proposed).toMatchObject({ new: 1, deleted: 1 });
  });
});

it('stays away from an own export too, when it was entered by hand', async () => {
  const id = add({ payeeId: addPayee(db, 'Harbour Bakery').id });
  const file = await (await app.request('/api/transactions/export')).text();
  await remove(id);
  expect((await upload(file, null)).proposed).toMatchObject({ deleted: 1, new: 0 });
  await purge(id);
  expect((await upload(file, null)).proposed).toMatchObject({ deleted: 1, new: 0 });
});
