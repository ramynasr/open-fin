import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  rules,
  savedFilters,
  tags,
  trackers,
  transactions,
  transactionTags,
} from '../../../db/schema/index.ts';
import {
  addAccount,
  addTag,
  addTransaction,
  heardDuring,
  requester,
  testApp,
} from '../../lib/testing.ts';
import { updateTransactions } from '../../lib/transactions.ts';

let { app, db } = testApp();
let call = requester(app, '/api/tags');
let accountId: string;
beforeEach(() => {
  ({ app, db } = testApp());
  call = requester(app, '/api/tags');
  accountId = addAccount(db).id;
});
const spend = (...tagIds: string[]) => addTransaction(db, { accountId, amount: -500, tagIds });
const counts = async () =>
  (await call('GET', '')).body.map((tag: { name: string; usageCount: number }) => [
    tag.name,
    tag.usageCount,
  ]);

it('creates tags, and gives the one there is when the name is taken', async () => {
  const { status, body } = await call('POST', '', { name: ' Été ', colour: 'teal' });
  expect(status).toBe(201);
  expect(body).toEqual({ id: expect.any(String), name: 'Été', colour: 'teal' });
  for (const name of ['ÉTÉ', 'ete']) {
    expect(await call('POST', '', { name })).toMatchObject({
      status: 409,
      body: { error: { code: 'name_taken', details: { id: body.id, name: 'Été' } } },
    });
  }
});

it('takes any space between two words for one, but keeps a tag from before that as it is', async () => {
  await call('POST', '', { name: 'QA  Trip' });
  expect(await counts()).toEqual([['QA Trip', 0]]);
  expect((await call('POST', '', { name: 'qa   trip' })).status).toBe(409);
  const old = { name: 'QA  Trip', nameKey: 'qa  trip' };
  const { id } = db.insert(tags).values(old).returning().get();
  expect((await call('PATCH', `/${id}`, { name: 'QA  Trip', colour: 'teal' })).status).toBe(204);
  expect((await call('PATCH', `/${id}`, { name: 'QA trip' })).status).toBe(409);
  expect((await counts()).map(([name]: [string]) => name)).toEqual(['QA  Trip', 'QA Trip']);
});

it('counts each transaction once, and deleted ones not at all', async () => {
  const [trip, unused] = [addTag(db, 'Trip').id, addTag(db, 'Alone')];
  spend(trip);
  const tagIds = [trip];
  const parts = [
    { amount: -1, tagIds },
    { amount: -2, tagIds },
  ];
  addTransaction(db, { accountId, amount: -3, parts });
  const deleted = [spend(trip), addTransaction(db, { accountId, amount: -3, parts })];
  const deletedAt = '2026-03-11T00:00:00Z';
  updateTransactions(
    db,
    deleted.map(({ id }) => id),
    { deletedAt },
    'manual',
  );
  expect(await counts()).toEqual([
    [unused.name, 0],
    ['Trip', 2],
  ]);
  expect((await call('GET', `/${trip}/usage`)).body).toMatchObject({ transactions: 2, inBin: 2 });
});

it('renames and colours', async () => {
  const { id } = addTag(db, 'Trip');
  addTag(db, 'Work');
  expect((await call('PATCH', `/${id}`, { name: 'TRIP', colour: 'rose' })).status).toBe(204);
  expect((await call('GET', '')).body[0]).toMatchObject({ name: 'TRIP', colour: 'rose' });
  expect((await call('PATCH', `/${id}`, { name: 'wörk' })).status).toBe(409);
  expect((await call('PATCH', `/${accountId}`, { name: 'X' })).status).toBe(404);
});

it('merges several, combining their counts and what refers to them', async () => {
  const [a, b, c] = [addTag(db, 'A').id, addTag(db, 'B').id, addTag(db, 'C').id];
  const changed = [spend(a), spend(b), spend(a, b, c)].map(({ id }) => id).toSorted();
  db.insert(rules)
    .values({ name: 'R', conditions: {}, actions: { addTagIds: [a, b] } })
    .run();
  db.insert(savedFilters)
    .values({ name: 'F', filter: { tagIds: [b] } })
    .run();
  db.insert(trackers)
    .values({ name: 'T', kind: 'tag', itemIds: [a, c] })
    .run();
  const merge = () => call('POST', '/merge', { fromIds: [a, b], toId: c });
  expect(await heardDuring(merge)).toEqual([changed]);
  expect(await counts()).toEqual([['C', 3]]);
  expect(db.select().from(rules).get()?.actions).toEqual({ addTagIds: [c] });
  expect(db.select().from(savedFilters).get()?.filter).toEqual({ tagIds: [c] });
  expect(db.select().from(trackers).get()?.itemIds).toEqual([c]);
});

it('refuses a merge into itself or with a tag that is not there, and changes nothing', async () => {
  const [a, b] = [addTag(db, 'A').id, addTag(db, 'B').id];
  expect((await call('POST', '/merge', { fromIds: [a], toId: a })).status).toBe(400);
  expect((await call('POST', '/merge', { fromIds: [a, accountId], toId: b })).status).toBe(404);
  expect(await counts()).toHaveLength(2);
});

it('deletes a tag and leaves its transactions', async () => {
  const { id } = addTag(db, 'Trip');
  const transaction = spend(id);
  db.insert(rules)
    .values({ name: 'R', conditions: {}, actions: { addTagIds: [id], reviewed: true } })
    .run();
  expect(await heardDuring(() => call('DELETE', `/${id}`))).toEqual([[transaction.id]]);
  expect((await call('DELETE', `/${id}`)).status).toBe(404);
  expect(await counts()).toEqual([]);
  expect(db.query.transactions.findFirst().sync()).toMatchObject({ id: transaction.id });
  expect(db.select().from(rules).get()?.actions).toEqual({ addTagIds: [], reviewed: true });
});

describe('a tag that only transactions in the bin have', () => {
  let tagId: string;
  let ids: string[];
  /** One on the whole, and one on two parts of a split. */
  beforeEach(() => {
    tagId = addTag(db, 'Binned').id;
    const part = { amount: -200, tagIds: [tagId] };
    ids = [
      spend(tagId).id,
      addTransaction(db, { accountId, amount: -400, parts: [part, part] }).id,
    ];
    updateTransactions(db, ids, { deletedAt: '2026-03-11T10:00:00.000Z' }, 'manual');
  });
  /** The tags of all that is there once they are restored. */
  const restored = async () => {
    const restore = requester(app, '/api/transactions');
    expect((await restore('POST', '/bulk/restore', { ids })).body.changed).toBe(2);
    return db
      .select({ tagId: transactionTags.tagId })
      .from(transactionTags)
      .innerJoin(transactions, eq(transactions.id, transactionTags.transactionId))
      .all()
      .map((row) => row.tagId);
  };

  it.each(['', '?inBin=1'])('is not deleted with “%s” before that was said', async (query) => {
    expect(await call('DELETE', `/${tagId}${query}`)).toMatchObject({
      status: 409,
      body: { error: { code: 'in_use' } },
    });
    expect(await restored()).toEqual([tagId, tagId, tagId]);
  });

  it('is deleted once it was, and they come back without it', async () => {
    expect((await call('GET', `/${tagId}/usage`)).body).toMatchObject({
      ...{ transactions: 0, inBin: 2 },
    });
    expect((await call('DELETE', `/${tagId}?inBin=2`)).status).toBe(204);
    expect(await restored()).toEqual([]);
  });

  it('takes them along into another tag', async () => {
    const other = addTag(db, 'Other').id;
    expect((await call('POST', '/merge', { fromIds: [tagId], toId: other })).status).toBe(204);
    expect(await restored()).toEqual([other, other, other]);
  });
});
