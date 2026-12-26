import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  payeeAliases,
  payees,
  rules,
  savedReports,
  trackers,
  transactions,
} from '../../../db/schema/index.ts';
import type { PayeeItem } from '../../../shared/payees.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTransaction,
  heardDuring,
  requester,
  testApp,
} from '../../lib/testing.ts';
import { updateTransactions } from '../../lib/transactions.ts';
import { payeeFinder } from '../imports/names.ts';

let { app, db } = testApp();
let call = requester(app, '/api/payees');
let accountId: string;
beforeEach(() => {
  ({ app, db } = testApp());
  call = requester(app, '/api/payees');
  accountId = addAccount(db).id;
});
const spend = (payeeId: string, date = '2026-03-10') =>
  addTransaction(db, { accountId, amount: -500, payeeId, date }, 'manual');
const list = async () => (await call('GET', '')).body as PayeeItem[];

it('lists payees with their use, a split once and deleted ones not at all', async () => {
  const [often, never] = [addPayee(db, 'Grocer').id, addPayee(db, 'Bakery').id];
  spend(often, '2026-02-01');
  const parts = [{ amount: -200 }, { amount: -300 }];
  addTransaction(db, { accountId, amount: -500, payeeId: often, date: '2026-01-05', parts });
  const { id } = spend(often, '2026-03-01');
  db.update(transactions).set({ deletedAt: 'x' }).where(eq(transactions.id, id)).run();
  const none = { defaultCategoryId: null };
  expect(await list()).toEqual([
    { id: never, name: 'Bakery', usageCount: 0, inBin: 0, isUsed: false, lastUsed: null, ...none },
    {
      ...{ id: often, name: 'Grocer', usageCount: 2, inBin: 1, isUsed: true },
      ...{ lastUsed: '2026-02-01', ...none },
    },
  ]);
  expect((await call('GET', `/${often}/usage`)).body).toMatchObject({ transactions: 2, inBin: 1 });
});

it('says of a payee without transactions whether anything else uses it', async () => {
  const [ruled, saved, binned] = ['Ruled', 'Saved', 'Binned'].map((name) => addPayee(db, name).id);
  addPayee(db, 'Unused');
  db.insert(rules)
    .values({ name: 'R', conditions: {}, actions: { payeeName: 'RULED' } })
    .run();
  const config = { filter: { payeeIds: [saved] } };
  db.insert(savedReports)
    .values({ name: 'S', type: 'spending', config } as typeof savedReports.$inferInsert)
    .run();
  const { id } = spend(binned as string);
  db.update(transactions).set({ deletedAt: 'x' }).where(eq(transactions.id, id)).run();
  expect((await call('GET', `/${ruled}/usage`)).body.rules).toBe(1);
  expect((await list()).map(({ name, usageCount, isUsed }) => [name, usageCount, isUsed])).toEqual([
    ['Binned', 0, true],
    ['Ruled', 0, true],
    ['Saved', 0, true],
    ['Unused', 0, false],
  ]);
});

it('deletes several without transactions at once, and none when one has some', async () => {
  const [one, two, used] = ['One', 'Two', 'Used'].map((name) => addPayee(db, name).id);
  spend(used as string);
  expect(await call('POST', '/delete', { ids: [one, used] })).toMatchObject({
    status: 409,
    body: {
      error: { code: 'in_use', message: '“Used” has transactions by now, so none is deleted' },
    },
  });
  expect(await list()).toHaveLength(3);
  expect((await call('POST', '/delete', { ids: [] })).status).toBe(400);
  expect((await call('POST', '/delete', { ids: [one, two] })).status).toBe(204);
  expect((await list()).map(({ name }) => name)).toEqual(['Used']);
});

it('deletes payees as unused only while nothing uses them', async () => {
  const [free, ruled, binned] = ['Free', 'Ruled', 'Binned'].map((name) => addPayee(db, name).id);
  const actions = { payeeName: 'Ruled' };
  db.insert(rules).values({ name: 'R', conditions: {}, actions }).run();
  const { id } = spend(binned as string);
  db.update(transactions).set({ deletedAt: 'x' }).where(eq(transactions.id, id)).run();
  for (const [used, name] of [
    [ruled, 'Ruled'],
    [binned, 'Binned'],
  ]) {
    expect(await call('POST', '/delete', { ids: [free, used], onlyUnused: true })).toMatchObject({
      status: 409,
      body: {
        error: { code: 'in_use', message: `“${name}” is in use by now, so none is deleted` },
      },
    });
  }
  expect(await list()).toHaveLength(3);
  expect(db.select().from(rules).get()?.actions).toEqual(actions);
  expect((await call('POST', '/delete', { ids: [free], onlyUnused: true })).status).toBe(204);
  expect((await call('POST', '/delete', { ids: [ruled] })).status, 'when that was said').toBe(204);
});

it('deletes none when one that was not shown as used is in use by now', async () => {
  const [ruled, binned, free] = ['Ruled', 'Binned', 'Free'].map((name) => addPayee(db, name).id);
  const actions = { payeeName: 'Ruled' };
  db.insert(rules).values({ name: 'R', conditions: {}, actions }).run();
  const { id } = spend(binned as string);
  db.update(transactions).set({ deletedAt: 'x' }).where(eq(transactions.id, id)).run();
  const payeeOf = () =>
    db.select().from(transactions).where(eq(transactions.id, id)).get()?.payeeId;
  const ids = [ruled, free, binned];
  expect(await call('POST', '/delete', { ids, usedIds: [ruled] })).toMatchObject({
    status: 409,
    body: { error: { code: 'in_use', message: '“Binned” is in use by now, so none is deleted' } },
  });
  expect(await list()).toHaveLength(3);
  expect(payeeOf()).toBe(binned);
  // Once the owner was told of both, they go.
  expect((await call('POST', '/delete', { ids, usedIds: [ruled, binned], inBin: 1 })).status).toBe(
    204,
  );
  expect(await list()).toEqual([]);
  expect(payeeOf()).toBeNull();
});

describe('a payee that only transactions in the bin have', () => {
  let payeeId: string;
  let ids: string[];
  const deletedAt = '2026-03-11T10:00:00.000Z';
  beforeEach(() => {
    payeeId = addPayee(db, 'Binned').id;
    const parts = [{ amount: -200 }, { amount: -300 }];
    const split = addTransaction(db, { accountId, amount: -500, payeeId, parts }, 'manual');
    ids = [spend(payeeId).id, split.id];
    updateTransactions(db, ids, { deletedAt }, 'manual');
  });
  const restored = async () => {
    const transactionsCall = requester(app, '/api/transactions');
    expect((await transactionsCall('POST', '/bulk/restore', { ids })).body.changed).toBe(2);
    return ids.map(
      (id) => db.select().from(transactions).where(eq(transactions.id, id)).get()?.payeeId,
    );
  };

  it.each([
    ['alone', 'DELETE', ''],
    ['alone, by one that knew of fewer', 'DELETE', '?inBin=1'],
    ['in a selection', 'POST', '/delete', {}],
    ['in a selection that told of others', 'POST', '/delete', { usedIds: [] }],
    ['in a selection that told of fewer', 'POST', '/delete', { inBin: 1 }],
    ['as unused', 'POST', '/delete', { onlyUnused: true }],
  ])('is not deleted %s before that was said', async (_, method, path, body?: object) => {
    const { status, body: answer } = await (body
      ? call(method, path, { ids: [payeeId], ...body })
      : call(method, `/${payeeId}${path}`));
    expect([status, answer.error.code]).toEqual([409, 'in_use']);
    expect(await restored()).toEqual([payeeId, payeeId]);
  });

  it('is deleted once it was, and they come back without one', async () => {
    expect((await call('GET', `/${payeeId}/usage`)).body).toMatchObject({
      ...{ transactions: 0, inBin: 2 },
    });
    expect((await call('DELETE', `/${payeeId}?inBin=2`)).status).toBe(204);
    expect(await restored()).toEqual([null, null]);
  });

  it('is deleted with others only while no more are there than was said', async () => {
    const other = addPayee(db, 'Other').id;
    const both = { ids: [payeeId, other], usedIds: [payeeId, other] };
    const { id } = spend(other);
    updateTransactions(db, [id], { deletedAt }, 'manual');
    expect(await call('POST', '/delete', { ...both, inBin: 2 })).toMatchObject({
      status: 409,
      body: {
        error: {
          code: 'in_use',
          message:
            '3 transactions in the bin would come back without a payee by now, so none is deleted',
        },
      },
    });
    expect((await call('POST', '/delete', { ...both, inBin: 3 })).status).toBe(204);
    expect(await restored()).toEqual([null, null]);
  });
});

it('deletes none that has a transaction, also when it was shown as used', async () => {
  const { id } = addPayee(db, 'Used');
  spend(id);
  expect(await call('POST', '/delete', { ids: [id], usedIds: [id] })).toMatchObject({
    status: 409,
    body: {
      error: { code: 'in_use', message: '“Used” has transactions by now, so none is deleted' },
    },
  });
});

it('renames a payee, also in the rules that give it', async () => {
  const { id } = addPayee(db, 'Café Lune');
  db.insert(rules)
    .values({ name: 'R', conditions: {}, actions: { payeeName: 'café lune' } })
    .run();
  expect((await call('GET', `/${id}/usage`)).body.rules).toBe(1);
  expect((await call('PATCH', `/${id}`, { name: 'Lune' })).status).toBe(204);
  expect((await list())[0]?.name).toBe('Lune');
  expect(db.select().from(rules).get()?.actions).toEqual({ payeeName: 'Lune' });
});

it('takes a name as long as a transaction can give one', async () => {
  const name = 'L'.repeat(200);
  const row = { accountId, date: '2026-03-10', amount: -500, payeeName: name };
  const { status } = await requester(app, '/api/transactions')('POST', '', row);
  expect(status).toBe(201);
  const id = (await list())[0]?.id;
  expect((await call('PATCH', `/${id}`, { name })).status).toBe(204);
  const other = 'M'.repeat(200);
  expect((await call('PATCH', `/${id}`, { name: other })).status).toBe(204);
  expect((await list())[0]?.name).toBe(other);
  expect((await call('PATCH', `/${id}`, { name: `${name}L` })).status).toBe(400);
});

it('takes names that differ only by the space between words for one', async () => {
  const [one, other] = [addPayee(db, 'QA Coffee').id, addPayee(db, 'Other').id];
  const { status, body } = await call('PATCH', `/${other}`, { name: 'QA  coffee' });
  expect(status).toBe(409);
  expect(body.error).toMatchObject({ code: 'name_taken', details: { id: one } });
  const row = { accountId, date: '2026-03-10', amount: -500, payeeName: 'QA   Coffee' };
  await requester(app, '/api/transactions')('POST', '', row);
  expect((await list()).map(({ name, usageCount }) => [name, usageCount])).toEqual([
    ['Other', 0],
    ['QA Coffee', 1],
  ]);
  expect((await call('PATCH', `/${other}`, { name: 'Two   words' })).status).toBe(204);
  expect((await list()).map(({ name }) => name)).toContain('Two words');
});

describe('a payee from when the space between words made another name', () => {
  /** As it was stored then. */
  const addOld = () =>
    db.insert(payees).values({ name: 'QA  Coffee', nameKey: 'qa  coffee' }).returning().get().id;
  const add = (payeeName: string) =>
    requester(app, '/api/transactions')('POST', '', {
      ...{ accountId, date: '2026-03-10', amount: -500, payeeName },
    });

  it('is found by its name', async () => {
    const old = addOld();
    await add('QA  Coffee');
    await add('qa coffee');
    expect(await list()).toMatchObject([{ id: old, usageCount: 2 }]);
    expect(payeeFinder(db)('QA COFFEE', null)?.id).toBe(old);
    const other = addPayee(db, 'Other').id;
    expect((await call('PATCH', `/${other}`, { name: 'QA Coffee' })).status).toBe(409);
  });

  it('keeps its name beside another one that looks the same', async () => {
    const [old, own] = [addOld(), addPayee(db, 'QA Coffee').id];
    const defaultCategoryId = addCategory(db, 'Food').id;
    const same = { name: 'QA  Coffee', defaultCategoryId };
    expect((await call('PATCH', `/${old}`, same)).status).toBe(204);
    expect(await list()).toMatchObject([{ defaultCategoryId }, { defaultCategoryId: null }]);
    expect((await call('PATCH', `/${old}`, { name: 'qa coffee' })).status).toBe(409);
    await add('QA  Coffee');
    expect((await list()).find(({ id }) => id === own)?.usageCount).toBe(1);
  });

  it('leaves the rules alone that give the other one', async () => {
    const old = addOld();
    addPayee(db, 'QA Coffee');
    const actions = { payeeName: 'QA Coffee' };
    db.insert(rules).values({ name: 'R', conditions: {}, actions }).run();
    expect((await call('GET', `/${old}/usage`)).body.rules).toBe(0);
    expect((await call('DELETE', `/${old}`)).status).toBe(204);
    expect(db.select().from(rules).get()?.actions).toEqual(actions);
  });
});

it('remembers the name of before, so that an import does not bring it back', async () => {
  const { id } = addPayee(db, 'Tiny Kettle Cafe');
  const found = (name: string) => payeeFinder(db)(name, 'TINY KETTLE CAFE #118')?.id;
  const rename = async (name: string) =>
    expect((await call('PATCH', `/${id}`, { name })).status).toBe(204);
  await rename('The Kettle');
  await rename('Kettle');
  for (const name of ['Tiny Kettle Cafe', 'THE KETTLE', 'Kettle']) expect(found(name)).toBe(id);
  // Back and forth, or in other capitals only.
  await rename('Tiny Kettle Cafe');
  await rename('TINY kettle cafe');
  expect(found('Kettle')).toBe(id);
  const names = db
    .select()
    .from(payeeAliases)
    .all()
    .map(({ pattern }) => pattern);
  expect(names.sort()).toEqual(['kettle', 'the kettle', 'tiny kettle cafe']);

  // A payee that has the name by now goes first, and is remembered in turn.
  const other = addPayee(db, 'The Kettle').id;
  expect(found('The Kettle')).toBe(other);
  await call('PATCH', `/${other}`, { name: 'Boiler' });
  expect(found('The Kettle')).toBe(other);
});

it('refuses a name that is taken, also when only the accents differ', async () => {
  const [lune, sol] = [addPayee(db, 'Café Lune').id, addPayee(db, 'Sol').id];
  expect(await call('PATCH', `/${sol}`, { name: 'cafe LUNE' })).toMatchObject({
    status: 409,
    body: { error: { code: 'name_taken', details: { id: lune, name: 'Café Lune' } } },
  });
  // An import can have made both already. Neither stops the other from being written differently.
  addPayee(db, 'Cafe Lune');
  expect((await call('PATCH', `/${lune}`, { name: 'CAFÉ LUNE' })).status).toBe(204);
  expect((await call('PATCH', `/${lune}`, { name: 'CAFE LUNE' })).status).toBe(409);
});

it('sets and clears the default category', async () => {
  const { id } = addPayee(db, 'Grocer');
  const category = addCategory(db, 'Food').id;
  await call('PATCH', `/${id}`, { defaultCategoryId: category });
  expect((await list())[0]?.defaultCategoryId).toBe(category);
  expect((await call('PATCH', `/${id}`, { defaultCategoryId: accountId })).status).toBe(422);
  const inUse = await requester(app, '/api/categories')('DELETE', `/${category}`, {});
  expect(inUse.body.error).toMatchObject({ code: 'in_use', details: { payees: 1 } });
  await call('PATCH', `/${id}`, { defaultCategoryId: null });
  expect((await list())[0]?.defaultCategoryId).toBeNull();
});

it('merges several into one, which takes a default category if it has none', async () => {
  const [a, b, c] = [addPayee(db, 'A').id, addPayee(db, 'B').id, addPayee(db, 'C').id];
  const defaultCategoryId = addCategory(db, 'Food').id;
  db.update(payees).set({ defaultCategoryId }).where(eq(payees.id, b)).run();
  for (const id of [a, b, c]) spend(id);
  db.insert(payeeAliases).values({ payeeId: a, match: 'exact', pattern: 'A 042' }).run();
  db.insert(trackers)
    .values({ name: 'T', kind: 'payee', itemIds: [a, b] })
    .run();
  db.insert(savedReports)
    .values({ name: 'S', config: { filter: { payeeIds: [b], exclude: ['payees'] } } })
    .run();
  expect(await call('POST', '/merge', { fromIds: [a, b], toId: c }), 'now without C').toEqual({
    status: 200,
    body: { adjusted: [{ use: 'savedReports', name: 'S', findsLess: true }] },
  });
  expect(await list()).toMatchObject([{ id: c, usageCount: 3, defaultCategoryId }]);
  expect(db.select().from(transactions).all()).toSatisfy((rows: { manualFields: string[] }[]) =>
    rows.every(({ manualFields }) => manualFields.includes('payee')),
  );
  expect(db.select().from(payeeAliases).get()?.payeeId).toBe(c);
  expect(db.select().from(trackers).get()?.itemIds).toEqual([c]);
  expect(db.select().from(savedReports).get()?.config).toEqual({
    filter: { payeeIds: [c], exclude: ['payees'] },
  });
});

describe('the default category after a merge', () => {
  let [food, fuel] = ['', ''];
  beforeEach(() => {
    [food, fuel] = [addCategory(db, 'Food').id, addCategory(db, 'Fuel').id];
  });
  /** A payee with so many transactions. */
  function payee(name: string, defaultCategoryId: string | null, uses = 0) {
    const { id } = addPayee(db, name);
    db.update(payees).set({ defaultCategoryId }).where(eq(payees.id, id)).run();
    for (let use = 0; use < uses; use++) spend(id);
    return id;
  }
  const mergedDefault = async (fromIds: string[], toId: string) => {
    expect((await call('POST', '/merge', { fromIds, toId })).status).toBe(204);
    return (await list()).find(({ id }) => id === toId)?.defaultCategoryId;
  };

  it('is the one the kept payee has, however little that is used', async () => {
    const kept = payee('Kept', fuel);
    expect(await mergedDefault([payee('Often', food, 3)], kept)).toBe(fuel);
  });

  it('is otherwise that of the most used one that has any', async () => {
    const fromIds = [payee('Once', food, 1), payee('Twice', fuel, 2), payee('Often', null, 3)];
    expect(await mergedDefault(fromIds, payee('Kept', null))).toBe(fuel);
  });

  it('is that of the first one named when two are used as much', async () => {
    const [a, b] = [payee('A', food, 1), payee('B', fuel, 1)];
    expect(await mergedDefault([b, a], payee('Kept', null))).toBe(fuel);
  });
});

it('changes nothing when one of several cannot be merged', async () => {
  const [a, kept] = [addPayee(db, 'A').id, addPayee(db, 'Kept').id];
  const defaultCategoryId = addCategory(db, 'Food').id;
  db.update(payees).set({ defaultCategoryId }).where(eq(payees.id, a)).run();
  spend(a);
  db.insert(payeeAliases).values({ payeeId: a, match: 'exact', pattern: 'A 042' }).run();
  db.insert(rules)
    .values({ name: 'R', conditions: {}, actions: { payeeName: 'A' } })
    .run();
  db.insert(trackers)
    .values({ name: 'T', kind: 'payee', itemIds: [a] })
    .run();
  const snapshot = () =>
    [payees, transactions, payeeAliases, rules, trackers].map((table) =>
      db.select().from(table).all(),
    );
  // The kept one has a default category of its own, so the missing one is only found on its turn.
  db.update(payees).set({ defaultCategoryId }).where(eq(payees.id, kept)).run();
  const before = snapshot();
  const heard = await heardDuring(async () => {
    const { status } = await call('POST', '/merge', { fromIds: [a, accountId], toId: kept });
    expect(status).toBe(404);
  });
  expect(snapshot()).toEqual(before);
  expect(heard).toEqual([]);
});

it('tells the other features which transactions a merge and a deletion change', async () => {
  const [a, b, kept] = [addPayee(db, 'A').id, addPayee(db, 'B').id, addPayee(db, 'Kept').id];
  const ids = [spend(a).id, spend(b).id].toSorted();
  spend(kept);
  expect(await heardDuring(() => call('POST', '/merge', { fromIds: [a, b], toId: kept }))).toEqual([
    ids,
  ]);
  const c = addPayee(db, 'C').id;
  const { id } = spend(c);
  expect(await heardDuring(() => call('DELETE', `/${c}`))).toEqual([[id]]);
});

it('deletes a payee and leaves its transactions with the text of the bank', async () => {
  const { id } = addPayee(db, 'Grocer');
  const values = { accountId, amount: -500, payeeId: id, originalDescription: 'GROCER 042' };
  addTransaction(db, values, 'manual');
  expect((await call('DELETE', `/${id}`)).status).toBe(204);
  expect((await call('DELETE', `/${id}`)).status).toBe(404);
  expect(db.select().from(transactions).get()).toMatchObject({
    payeeId: null,
    originalDescription: 'GROCER 042',
    manualFields: [],
  });
});
