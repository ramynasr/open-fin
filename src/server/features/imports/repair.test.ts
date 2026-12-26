import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray, not, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { closeDatabase, openDatabase } from '../../../db/client.ts';
import {
  importBatches,
  importTombstones,
  transactionExternalIds,
  transactions,
} from '../../../db/schema/index.ts';
import { addAccount, addTransaction, requester, testApp } from '../../lib/testing.ts';
import { startServer } from '../../lib/testing-server.ts';
import { deleteAccount } from '../accounts/service.ts';
import type { BatchChanges } from './commit.ts';
import { formerSource } from './own.ts';
import { repairInherited } from './repair.ts';
import { importCalls, statement } from './testing.ts';

let { app, db } = testApp();
let accountId: string;
beforeEach(() => {
  ({ app, db } = testApp());
  accountId = addAccount(db, { name: 'Everyday' }).id;
});
const { upload, commit, decide, undo, importFile } = importCalls(() => ({ app, accountId }));

/** One purchase, as two files have it. */
const bank = statement([['K1', '2026-03-03', '-5.00', 'CAFE LUNA']]);
const list = 'Date,Description,Amount\n2026-03-03,Cafe Luna Toronto,-5.00\n';

/** Two equal ones, and a list with so many. */
const twins = statement([
  ['K1', '2026-03-03', '-5.00', 'CAFE LUNA'],
  ['K2', '2026-03-03', '-5.00', 'CAFE LUNA'],
]);
const line = '2026-03-03,Cafe Luna Toronto,-5.00\n';
const listed = (count: number) => `Date,Description,Amount\n${line.repeat(count)}`;

const all = () => db.select().from(transactions).all();
/** The one that was made last. Ids sort in the order they were made. */
const idOf = () =>
  all()
    .map(({ id }) => id)
    .sort()
    .at(-1) ?? expect.fail('none');
const says = async (file: string) => (await upload(file)).proposed;
const send = async (method: string, path: string, json: object) =>
  expect((await requester(app, '/api/transactions')(method, path, json)).status).toBe(200);
const remove = (id = idOf()) =>
  send('POST', '/bulk/delete', { target: { kind: 'rows', ids: [id] } });
const purge = async (id = idOf()) => {
  if (all().find((row) => row.id === id)?.deletedAt === null) await remove(id);
  await send('POST', '/deleted/purge', { ids: [id] });
};
const dump = () =>
  [transactions, transactionExternalIds, importTombstones].map((table) =>
    db.select().from(table).all(),
  );
/** Changes no transaction, and nothing at all a second time. */
const repair = () => {
  const before = all();
  repairInherited(db);
  expect(all()).toEqual(before);
  const after = dump();
  repairInherited(db);
  expect(dump()).toEqual(after);
};
const changesNothing = () => {
  const before = dump();
  repair();
  expect(dump()).toEqual(before);
};

/** Adds the deleted ones again, and leaves them as they were before they took over what those were known by. */
async function addAsBefore(file: string) {
  const { id } = await upload(file);
  await decide(id, { action: 'add', rows: { proposal: 'deleted', except: [] } });
  const had = new Set(all().map((row) => row.id));
  await commit(id);
  const added = all().flatMap((row) => (had.has(row.id) ? [] : row.id));
  const { source, externalId, transactionId } = transactionExternalIds;
  const own = [...file.matchAll(/<FITID>([^<]*)/g)].flatMap(([, one]) => one ?? []);
  const isOwn = and(eq(source, 'file'), inArray(externalId, own)) ?? expect.fail();
  db.delete(transactionExternalIds)
    .where(and(inArray(transactionId, added), not(isOwn)))
    .run();
  return id;
}

describe.each([
  ['the bank', bank, list],
  ['a list', list, bank],
])('a purchase that %s added again before', (_, one, other) => {
  let again: string;
  beforeEach(async () => {
    await importFile(one);
    await importFile(other);
    await purge();
    again = await addAsBefore(one);
  });

  it.each([
    ['is here', async () => {}, { duplicate: 1 }],
    ['is in the bin', () => remove(), { deleted: 1 }],
    ['is gone for good', () => purge(), { deleted: 1 }],
  ])('is known by both files when it %s', async (_, change, said) => {
    await change();
    if (all().length === 0) expect(await says(other)).toMatchObject({ new: 1 });
    repair();
    for (const file of [one, other]) expect(await says(file)).toMatchObject({ new: 0, ...said });
    const rows = new Set(
      db
        .select()
        .from(importTombstones)
        .all()
        .map(({ rowId }) => rowId),
    );
    expect(rows.size, 'hides one purchase and no more').toBe(all().length === 0 ? 1 : 0);
  });

  it.each([false, true])('is so when it went and came back once more, gone: %s', async (isGone) => {
    await purge();
    await addAsBefore(one);
    if (isGone) await purge();
    repair();
    const said = isGone ? { new: 0, deleted: 1 } : { new: 0, duplicate: 1 };
    for (const file of [one, other]) expect(await says(file)).toMatchObject(said);
  });

  it('stays as it is when another transaction has something of it by now', async () => {
    await purge();
    // Offered as new then, and taken.
    await importFile(other);
    changesNothing();
  });

  it('stays as it is when that import was undone, or the account is gone', async () => {
    await undo(again);
    changesNothing();
    deleteAccount(db, accountId, 'Everyday');
    repair();
    expect(dump()).toEqual([[], [], []]);
  });

  it('stays as it is when it was gone by the time that import was undone', async () => {
    await purge();
    await undo(again);
    changesNothing();
    for (const file of [one, other]) expect(await says(file)).toMatchObject({ new: 0, deleted: 1 });
  });

  it('is known by both files when that import was undone and it stayed', async () => {
    await send('PATCH', `/${idOf()}`, { notes: 'Mine' });
    await undo(again, 'keep');
    repair();
    for (const file of [one, other]) expect(await says(file)).toMatchObject({ duplicate: 1 });
  });
});

describe('one of two equal purchases that was added again before', () => {
  let [twin, again] = ['', ''];
  beforeEach(async () => {
    await importFile(twins);
    await importFile(listed(2));
    await purge();
    twin = idOf();
    await addAsBefore(twins);
    again = idOf();
  });

  it.each([
    ['is here', async () => {}, { duplicate: 2 }],
    ['is in the bin', () => remove(again), { duplicate: 1, deleted: 1 }],
    ['is gone for good', () => purge(again), { duplicate: 1, deleted: 1 }],
    ['is here, and the other one is not', () => purge(twin), { duplicate: 1, deleted: 1 }],
  ])('is known by both files when it %s', async (_, change, said) => {
    await change();
    repair();
    for (const file of [twins, listed(2)]) {
      expect(await says(file)).toMatchObject({ new: 0, ...said });
    }
    expect(await says(listed(3))).toMatchObject({ new: 1 });
  });

  it('stays as it is when an equal one was added since, which can be this one', async () => {
    await remove(again);
    await importFile(listed(2));
    expect(all()).toHaveLength(3);
    changesNothing();
    expect(await says(listed(3))).toMatchObject({ duplicate: 2, new: 1 });
    await purge();
    changesNothing();
  });

  it('stays as it is when that equal one went and was added again as well', async () => {
    await remove(again);
    await importFile(listed(2));
    await purge();
    await addAsBefore(listed(2));
    repair();
    const { transactionId, externalId } = transactionExternalIds;
    const known = db.select({ externalId }).from(transactionExternalIds);
    expect(known.where(eq(transactionId, again)).all()).toEqual([{ externalId: 'K2' }]);
  });

  it('stays as it is when an import found it in one entered by hand since', async () => {
    await remove(again);
    addTransaction(db, { accountId, date: '2026-03-03', amount: -500 }, 'manual');
    const byHand = idOf();
    await importFile(listed(2));
    expect(all().find(({ id }) => id === byHand)?.fingerprint).not.toBeNull();
    expect(all()).toHaveLength(3);
    changesNothing();
  });

  it('stays as it is when an import found it in one entered by hand long before', async () => {
    // As if it had been entered before the import that added the other one again.
    await remove(again);
    addTransaction(db, { accountId, date: '2026-03-03', amount: -500 }, 'manual');
    const early = '00000000-0000-7000-8000-000000000000';
    db.update(transactions).set({ id: early }).where(eq(transactions.id, idOf())).run();
    await importFile(listed(2));
    expect(all().find(({ id }) => id === early)?.fingerprint).not.toBeNull();
    changesNothing();
  });
});

it('is known by both files when the import that added it found the equal one in the same list', async () => {
  const { source, transactionId, externalId } = transactionExternalIds;
  const known = () => db.select({ id: transactionId }).from(transactionExternalIds);
  await importFile(twins);
  await importFile(listed(1));
  const [found] = known().where(eq(source, 'content')).all();
  await purge(found?.id ?? expect.fail());
  await addAsBefore(listed(2));
  expect(known().where(eq(source, 'content')).all()).toHaveLength(1);
  repair();
  const isOfBank = eq(source, 'file');
  expect(
    known()
      .where(and(isOfBank, eq(externalId, 'K1')))
      .all(),
  ).toEqual([{ id: idOf() }]);
  for (const file of [twins, listed(2)]) expect(await says(file)).toMatchObject({ duplicate: 2 });
});

it('is known by both files when the import that added it had a new equal one as well', async () => {
  await importFile(bank);
  await importFile(list);
  const gone = idOf();
  await purge();
  await addAsBefore(twins);
  expect(all()).toHaveLength(2);
  repair();
  for (const file of [twins, list]) expect(await says(file)).toMatchObject({ new: 0, deleted: 0 });
  expect(await says(list)).toMatchObject({ duplicate: 1 });
  const { source, externalId } = transactionExternalIds;
  const isFormer = and(eq(source, formerSource), eq(externalId, gone));
  expect(db.select().from(transactionExternalIds).where(isFormer).all()).toHaveLength(1);
});

it('stays as it is when the bank used its id again', async () => {
  await importFile(bank);
  await importFile(list);
  await purge();
  await addAsBefore(list);
  await importFile(statement([['K1', '2026-03-20', '-80.00', 'HARDWARE STORE']]));
  expect(all()).toHaveLength(2);
  changesNothing();
});

it.each([false, true])(
  'stays as it is when it has the id of an equal one by now, gone: %s',
  async (isGone) => {
    await importFile(twins);
    await importFile(listed(2));
    for (const { id } of all()) await purge(id);
    await addAsBefore(listed(2));
    const purchase = (id: string): Parameters<typeof statement>[0][number] => {
      return [id, '2026-03-03', '-5.00', 'CAFE LUNA'];
    };
    await importFile(statement([purchase('K2')]));
    const { transactionId, externalId } = transactionExternalIds;
    const isLast = eq(externalId, 'K2');
    const holder = db
      .select({ id: transactionId })
      .from(transactionExternalIds)
      .where(isLast)
      .get();
    if (isGone) await purge(holder?.id ?? expect.fail());
    changesNothing();
    const three = statement(['K1', 'K2', 'K3'].map(purchase));
    // Nobody can tell which one K1 is, but there are three.
    expect((await upload(three)).proposed).toMatchObject({ new: 1 });
    await importFile(three);
    expect(all()).toHaveLength(isGone ? 2 : 3);
  },
);

it('stays as it is when a connection gave the content to one that was here before', async () => {
  await importFile(twins);
  await importFile(list);
  const { source, transactionId } = transactionExternalIds;
  const isContent = eq(source, 'content');
  const found = db.select().from(transactionExternalIds).where(isContent).get() ?? expect.fail();
  const other = all().find(({ id }) => id !== found.transactionId)?.id ?? expect.fail();
  await purge(found.transactionId);
  await addAsBefore(twins);
  const { createdAt: _, ...given } = found;
  // Not in the changes of an import, as with one that posts under another name.
  db.insert(transactionExternalIds)
    .values({ ...given, externalId: `${given.externalId.slice(0, 32)}:7`, transactionId: other })
    .run();
  const isOther = and(isContent, eq(transactionId, other));
  expect(db.select().from(transactionExternalIds).where(isOther).all()).toHaveLength(1);
  changesNothing();
});

describe('at the start', () => {
  /** A database file, with one that was added again before. */
  async function oldFile() {
    const folder = mkdtempSync(join(tmpdir(), 'openfin-repair-'));
    const path = join(folder, 'openfin.db');
    const file = openDatabase(path);
    onTestFinished(() => {
      if (file.$client.open) closeDatabase(file);
      rmSync(folder, { recursive: true, force: true });
    });
    ({ app, db } = testApp({ db: file }));
    accountId = addAccount(db, { name: 'Everyday' }).id;
    for (const one of [bank, list]) await importFile(one);
    await purge();
    await addAsBefore(bank);
    return { path, file };
  }
  const warnings = () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    return warn;
  };

  it('waits for no other program when there is nothing to do, and otherwise tries again', async () => {
    const warn = warnings();
    const { path, file } = await oldFile();
    file.$client.pragma('busy_timeout = 0');
    const other = openDatabase(path);
    onTestFinished(() => closeDatabase(other));
    const whileLocked = () => {
      other.$client.exec('begin immediate');
      repairInherited(db);
      other.$client.exec('rollback');
    };
    const before = dump();
    whileLocked();
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.lastCall?.[0]).toContain('tries again when it starts');
    expect(dump()).toEqual(before);
    repair();
    expect(await says(list)).toMatchObject({ duplicate: 1 });
    whileLocked();
    expect(warn).toHaveBeenCalledOnce();
  });

  it('only warns of a note that is damaged', async () => {
    const warn = warnings();
    await importFile(bank);
    for (const unburied of [[{}], [{ transactionId: idOf(), tombstones: [null] }]]) {
      db.update(importBatches).set({ changes: { unburied } }).run();
      warn.mockClear();
      changesNothing();
      expect(warn).toHaveBeenCalledTimes(2);
    }
  });

  it('goes on with the others after a note that is damaged', async () => {
    const warn = warnings();
    await oldFile();
    const [good] = db
      .select()
      .from(importBatches)
      .orderBy(importBatches.committedAt)
      .all()
      .slice(-1);
    const { id: _, ...batch } = good ?? expect.fail();
    const { unburied } = batch.changes as BatchChanges;
    const [note] = unburied;
    const damaged = [{}, null, 'x', { ...note, tombstones: [{ rowId: 'x' }, null] }];
    // In the same import, before the good one, and in an earlier one that is no JSON at all.
    db.update(importBatches)
      .set({ changes: { unburied: [...damaged, ...unburied] } })
      .where(eq(importBatches.id, good?.id ?? ''))
      .run();
    const { id } = db
      .insert(importBatches)
      .values({ ...batch, committedAt: '2020' })
      .returning()
      .get();
    db.run(sql`update ${importBatches} set changes = '{"unburied":[' where id = ${id}`);
    await remove();
    expect(await says(list)).toMatchObject({ new: 1, deleted: 0 });
    repair();
    expect(await says(list)).toMatchObject({ new: 0, deleted: 1 });
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('gives a case that fails nothing at all, and goes on with the others', async () => {
    const warn = warnings();
    await oldFile();
    await importFile(statement([['K7', '2026-03-09', '-7.00', 'ALPHA MART']]));
    await importFile('Date,Description,Amount\n2026-03-09,Alpha Mart 12,-7.00\n');
    await purge();
    await addAsBefore(statement([['K7', '2026-03-09', '-7.00', 'ALPHA MART']]));
    for (const { id } of all()) await purge(id);
    // The tombstones of the first one cannot all be written.
    const [first] = db.select().from(importTombstones).all();
    db.run(
      sql.raw(`create trigger fails before insert on import_tombstones
        when new.row_id = '${first?.rowId}' and new.source = '${formerSource}'
        begin select raise(abort, 'no room'); end`),
    );
    const countOf = (isFirst: boolean) =>
      db
        .select()
        .from(importTombstones)
        .all()
        .filter(({ rowId }) => (rowId === first?.rowId) === isFirst).length;
    const [had, others] = [countOf(true), countOf(false)];
    repair();
    expect(countOf(true)).toBe(had);
    expect(countOf(false)).toBeGreaterThan(others);
    expect(warn.mock.lastCall?.[0]).toContain('no room');
  });

  it('is done by the server, which also starts with a damaged note', async () => {
    const { path, file } = await oldFile();
    closeDatabase(file);
    const countOf = () => {
      const now = openDatabase(path);
      const { length } = now.select().from(transactionExternalIds).all();
      closeDatabase(now);
      return length;
    };
    expect(countOf()).toBe(1);
    expect(await startServer(path, countOf)).toBeGreaterThan(1);
    const now = openDatabase(path);
    now
      .update(importBatches)
      .set({ changes: { unburied: [{}] } })
      .run();
    closeDatabase(now);
    await startServer(path, () => {});
  });
});

it('changes nothing for one that took over all of it', async () => {
  await importFile(bank);
  await importFile(list);
  await purge();
  const { id } = await upload(list);
  await decide(id, { action: 'add', rows: { proposal: 'deleted', except: [] } });
  await commit(id);
  for (const change of [async () => {}, () => purge()]) {
    await change();
    changesNothing();
  }
});
