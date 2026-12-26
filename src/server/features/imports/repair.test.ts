import { and, eq, not } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  importTombstones,
  transactionExternalIds,
  transactions,
} from '../../../db/schema/index.ts';
import { addAccount, requester, testApp } from '../../lib/testing.ts';
import { deleteAccount } from '../accounts/service.ts';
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

const all = () => db.select().from(transactions).all();
const idOf = () => all()[0]?.id ?? expect.fail('none');
const says = async (file: string) => (await upload(file)).proposed;
const send = async (path: string, json: object) =>
  expect((await requester(app, '/api/transactions')('POST', path, json)).status).toBe(200);
const remove = () => send('/bulk/delete', { target: { kind: 'rows', ids: [idOf()] } });
const purge = async () => {
  if (all()[0]?.deletedAt === null) await remove();
  await send('/deleted/purge', { ids: [idOf()] });
};
const dump = () =>
  [transactions, transactionExternalIds, importTombstones].map((table) =>
    db.select().from(table).all(),
  );

/** Adds the deleted one again, and leaves it as it was before it took over what that was known by. */
async function addAsBefore(file: string) {
  const { id } = await upload(file);
  await decide(id, { action: 'add', rows: { proposal: 'deleted', except: [] } });
  await commit(id);
  const { source, externalId, transactionId } = transactionExternalIds;
  const isOwn = and(eq(source, 'file'), eq(externalId, file === bank ? 'K1' : ''));
  db.delete(transactionExternalIds)
    .where(and(eq(transactionId, idOf()), not(isOwn ?? expect.fail())))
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
  /** Changes no transaction, and nothing at all a second time. */
  const repair = () => {
    const before = all();
    repairInherited(db);
    expect(all()).toEqual(before);
    const after = dump();
    repairInherited(db);
    expect(dump()).toEqual(after);
  };

  it.each([
    ['is here', async () => {}, { duplicate: 1 }],
    ['is in the bin', remove, { deleted: 1 }],
    ['is gone for good', purge, { deleted: 1 }],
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
    const before = dump();
    repair();
    expect(dump()).toEqual(before);
  });

  it('stays as it is when that import was undone, or the account is gone', async () => {
    await undo(again);
    const before = dump();
    repair();
    expect(dump()).toEqual(before);
    deleteAccount(db, accountId, 'Everyday');
    repair();
    expect(dump()).toEqual([[], [], []]);
  });
});

it('changes nothing for one that took over all of it', async () => {
  await importFile(bank);
  await importFile(list);
  await purge();
  const { id } = await upload(list);
  await decide(id, { action: 'add', rows: { proposal: 'deleted', except: [] } });
  await commit(id);
  for (const change of [async () => {}, purge]) {
    await change();
    const before = dump();
    repairInherited(db);
    expect(dump()).toEqual(before);
  }
});
