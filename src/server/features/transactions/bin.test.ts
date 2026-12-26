import { existsSync, readdirSync } from 'node:fs';
import { desc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../../db/client.ts';
import {
  attachments,
  importBatches,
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

describe('one that was deleted for good and added again, twice', () => {
  const file = (count: number) =>
    statement([1, 2].slice(0, count).map((id) => [`K${id}`, '2026-03-03', '-5.00', 'CAFE']));
  /** Imports it, also when it was deleted. Gives the import and the transaction. */
  const addAgain = async () => {
    const { commit, decide } = importCalls(() => ({ app, accountId }));
    const { id, proposed } = await upload(file(1));
    if (proposed.deleted) {
      await decide(id, { action: 'add', rows: { proposal: 'deleted', except: [] } });
    }
    await commit(id);
    return { id, row: all()[0]?.id ?? '' };
  };
  const purgeIt = async (id: string) => {
    await remove(id);
    await purge(id);
  };

  it('hides no other purchase when the import between is undone', async () => {
    await purgeIt((await addAgain()).row);
    const between = await addAgain();
    await purgeIt(between.row);
    const last = await addAgain();
    await undo(between.id);
    expect(db.select().from(importTombstones).all()).toEqual([]);
    expect((await upload(file(2))).proposed).toMatchObject({ duplicate: 1, new: 1, deleted: 0 });

    // Without the last one, it is one that was deleted again.
    await undo(last.id);
    expect((await upload(file(2))).proposed).toMatchObject({ new: 1, deleted: 1 });
  });

  it('stays one purchase when the last one went for good as well', async () => {
    await purgeIt((await addAgain()).row);
    const between = await addAgain();
    await purgeIt(between.row);
    const last = await addAgain();
    await purgeIt(last.row);
    await undo(between.id);
    expect((await upload(file(2))).proposed).toMatchObject({ new: 1, deleted: 1 });
    await undo(last.id);
    expect((await upload(file(2))).proposed).toMatchObject({ new: 1, deleted: 1 });
  });

  it('stays one purchase when the imports are undone from the last one on', async () => {
    const first = await addAgain();
    await purgeIt(first.row);
    const between = await addAgain();
    await purgeIt(between.row);
    const last = await addAgain();
    for (const { id } of [last, between, first]) {
      await undo(id);
      expect((await upload(file(2))).proposed).toMatchObject({ new: 1, deleted: 1 });
    }
  });
});

it('stays away by the id of the bank too, when files without ids added it again since', async () => {
  const { commit, decide } = importCalls(() => ({ app, accountId }));
  const first = statement([['K1', '2026-03-03', '-5.00', 'CAFE LUNA']]);
  const other = 'Date,Description,Amount\n2026-03-03,Cafe Luna Toronto,-5.00\n';
  const purgeIt = async () => {
    const id = all()[0]?.id ?? '';
    await remove(id);
    await purge(id);
  };
  const addAgain = async () => {
    const { id, proposed } = await upload(other);
    expect(proposed).toMatchObject({ deleted: 1, new: 0 });
    await decide(id, { action: 'add', rows: { proposal: 'deleted', except: [] } });
    await commit(id);
    return id;
  };
  await importFile(first);
  await importFile(other);
  expect(all()).toHaveLength(1);
  await purgeIt();
  const between = await addAgain();
  await purgeIt();
  const last = await addAgain();

  await undo(between);
  // While the last one is here, nothing hides another purchase.
  expect(db.select().from(importTombstones).all()).toEqual([]);
  await undo(last);
  expect(all()).toEqual([]);
  for (const file of [first, other]) {
    expect((await upload(file)).proposed).toMatchObject({ deleted: 1, new: 0 });
  }
  // All of it is about one purchase.
  const facts = db.select().from(importTombstones).all();
  expect(new Set(facts.map(({ rowId }) => rowId)).size).toBe(1);
});

describe('one of two equal purchases that was deleted for good', () => {
  const file = (...ids: string[]) =>
    statement(ids.map((id) => [id, '2026-03-03', '-5.00', 'CAFE']));
  const says = async (...ids: string[]) => {
    const { rowsOf } = importCalls(() => ({ app, accountId }));
    return (await rowsOf((await upload(file(...ids))).id)).map(({ proposal }) => proposal).sort();
  };
  const addDeleted = async (...ids: string[]) => {
    const { commit, decide } = importCalls(() => ({ app, accountId }));
    const { id } = await upload(file(...ids));
    await decide(id, { action: 'add', rows: { proposal: 'deleted', except: [] } });
    await commit(id);
  };
  const purgeOne = async (place: number) => {
    const id = all()[place]?.id ?? '';
    await remove(id);
    await purge(id);
  };

  it.each([
    [0, 'K2'],
    [1, 'K1'],
  ])('is called deleted once the other is back, purchase %i', async (place, other) => {
    const { id } = await importFile(file('K1', 'K2'));
    await purgeOne(place);
    await undo(id);
    // Of one row alone nothing tells which of the two it is.
    expect(await says(other)).toEqual(['deleted']);
    await addDeleted(other);
    expect(await says('K1', 'K2')).toEqual(['deleted', 'duplicate']);
    expect(await says('K1', 'K2', 'K3')).toEqual(['deleted', 'duplicate', 'new']);
    await importFile(file('K1', 'K2'));
    expect(all()).toHaveLength(1);

    // Whoever adds it after all has both, and each of them once.
    await addDeleted('K1', 'K2');
    expect(all()).toHaveLength(2);
    expect(await says('K1', 'K2')).toEqual(['duplicate', 'duplicate']);
    await importFile(file('K1', 'K2'));
    expect(all()).toHaveLength(2);
    // And without any of the two, both are deleted.
    await purgeOne(1);
    await purgeOne(0);
    expect(await says('K1', 'K2')).toEqual(['deleted', 'deleted']);
  });
});

describe('a purchase that two files know', () => {
  const ofBank = statement([['K1', '2026-03-03', '-5.00', 'CAFE LUNA']]);
  const list = 'Date,Description,Amount\n2026-03-03,Cafe Luna Toronto,-5.00\n';
  const idOf = () => all()[0]?.id ?? '';
  const says = async (file: string) => (await upload(file)).proposed;
  const addAgain = async (file: string) => {
    const { commit, decide } = importCalls(() => ({ app, accountId }));
    const { id } = await upload(file);
    await decide(id, { action: 'add', rows: { proposal: 'deleted', except: [] } });
    await commit(id);
    expect(all()).toHaveLength(1);
  };

  it.each([
    ['the bank', ofBank, list],
    ['a list', list, ofBank],
  ])(
    'stays away from both once it is deleted again, after %s added it again',
    async (_, one, other) => {
      await importFile(one);
      await importFile(other);
      await remove(idOf());
      await purge(idOf());
      await addAgain(one);
      for (const file of [one, other])
        expect(await says(file)).toMatchObject({ new: 0, deleted: 0 });
      await remove(idOf());
      for (const file of [one, other])
        expect(await says(file)).toMatchObject({ new: 0, deleted: 1 });
      await purge(idOf());
      for (const file of [one, other])
        expect(await says(file)).toMatchObject({ new: 0, deleted: 1 });
      const facts = db.select().from(importTombstones).all();
      expect(new Set(facts.map(({ rowId }) => rowId)).size).toBe(1);
    },
  );

  it('stays away also when the import that found it the first time is undone', async () => {
    await importFile(list);
    const { id } = await importFile(ofBank);
    await remove(idOf());
    await purge(idOf());
    await addAgain(list);
    await undo(id);
    await remove(idOf());
    expect(await says(ofBank)).toMatchObject({ new: 0, deleted: 1 });
  });

  it('is here once when it is restored after such an import was undone', async () => {
    const { id: first } = await importFile(list);
    const { id } = await importFile(ofBank);
    const row = idOf();
    await remove(row);
    await undo(id);
    // It is still in the bin, so whoever adds it gets that one back.
    await addAgain(ofBank);
    expect(all()).toMatchObject([{ id: row, deletedAt: null }]);
    expect(await says(ofBank)).toMatchObject({ new: 0, deleted: 0 });
    // Without the imports that brought it, nobody deleted it.
    const [last] = db.select().from(importBatches).orderBy(desc(importBatches.committedAt)).all();
    await undo(last?.id ?? '');
    await call('POST', '/bulk/restore', { ids: [row] });
    await undo(first);
    expect(all()).toEqual([]);
    for (const file of [list, ofBank])
      expect(await says(file)).toMatchObject({ new: 1, deleted: 0 });
  });

  describe('and an own export has', () => {
    const exported = async () => (await app.request('/api/transactions/export')).text();
    const goAndComeBack = async () => {
      await remove(idOf());
      await purge(idOf());
      await addAgain(list);
    };
    const ownSays = async (file: string) => (await upload(file, null)).proposed;

    it('is here once when that is from before the import was undone', async () => {
      const { id } = await importFile(list);
      const file = await exported();
      await undo(id);
      await importFile(list);
      await goAndComeBack();
      expect(await ownSays(file)).toMatchObject({ new: 0, duplicate: 1 });
      await importFile(file, null);
      expect(all()).toHaveLength(1);
      await remove(idOf());
      expect(await ownSays(file)).toMatchObject({ new: 0, deleted: 1 });
      await purge(idOf());
      expect(await ownSays(file)).toMatchObject({ new: 0, deleted: 1 });
    });

    it('is here once when that is from another installation', async () => {
      const here = { db, app, accountId };
      use(testApp());
      await importFile(list);
      const file = await exported();
      ({ db, app, accountId } = here);
      await importFile(list);
      await goAndComeBack();
      expect((await upload(file)).proposed).toMatchObject({ new: 0, duplicate: 1 });
    });

    it.each([{ notes: 'Lunch' }, { amount: -600 }, { date: '2026-02-20' }])(
      'is recognised by its id there, after a change to %o',
      async (change) => {
        await importFile(list);
        expect((await call('PATCH', `/${idOf()}`, change)).status).toBeLessThan(300);
        const file = await exported();
        await goAndComeBack();
        expect(await ownSays(file)).toMatchObject({ new: 0, duplicate: 1 });
        await remove(idOf());
        expect(await ownSays(file)).toMatchObject({ new: 0, deleted: 1 });
        await purge(idOf());
        expect(await ownSays(file)).toMatchObject({ new: 0, deleted: 1 });
      },
    );
  });

  it('is matched for good when it was entered by hand and came back from the bin meanwhile', async () => {
    const id = add({ amount: -500, date: '2026-03-03' });
    const { id: first } = await importFile(list);
    await remove(id);
    await undo(first);
    await call('POST', '/bulk/restore', { ids: [id] });
    const { id: second } = await importFile(list);
    expect(await says(list)).toMatchObject({ match: 0, duplicate: 1 });
    // Another purchase of the same amount, some days later.
    const next = 'Date,Description,Amount\n2026-03-08,Alpha Mart,-5.00\n';
    expect(await says(next)).toMatchObject({ match: 0, new: 1 });
    await undo(second);
    expect(all()).toMatchObject([{ id, deletedAt: null, fingerprint: null }]);
  });

  it.each([false, true])(
    'is here once after it moved to another account, in the bin: %s',
    async (isInBin) => {
      const other = addAccount(db, { name: 'Other' }).id;
      const move = async () =>
        expect((await call('PATCH', `/${idOf()}`, { accountId: other })).status).toBeLessThan(300);
      await importFile(ofBank);
      await importFile(list);
      await move();
      await remove(idOf());
      await purge(idOf());
      await addAgain(ofBank);
      await move();
      if (isInBin) await remove(idOf());
      const said = { new: 0, match: 0, deleted: isInBin ? 1 : 0, duplicate: isInBin ? 0 : 1 };
      for (const file of [ofBank, list]) expect(await says(file)).toMatchObject(said);
      await importFile(list);
      expect(all()).toHaveLength(1);
    },
  );
});

it('stays away from an own export too, when it was entered by hand', async () => {
  const id = add({ payeeId: addPayee(db, 'Harbour Bakery').id });
  const file = await (await app.request('/api/transactions/export')).text();
  await remove(id);
  expect((await upload(file, null)).proposed).toMatchObject({ deleted: 1, new: 0 });
  await purge(id);
  const preview = await upload(file, null);
  expect(preview).toMatchObject({ proposed: { deleted: 1, new: 0 }, reusedIds: 0 });
  const calls = importCalls(() => ({ app, accountId }));
  expect((await calls.rowsOf(preview.id))[0]?.rowNotes).toEqual([]);
  // Whoever adds it after all has it once, and it is no longer remembered as gone.
  await calls.decide(preview.id, { action: 'add', rows: { proposal: 'deleted', except: [] } });
  await calls.commit(preview.id);
  expect(all()).toHaveLength(1);
  expect(db.select().from(importTombstones).all()).toEqual([]);
});
