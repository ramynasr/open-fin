import { sql } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import type { Db } from '../../../db/client.ts';
import { savedFilters } from '../../../db/schema/index.ts';
import { type Filter, filterToParams, longestText, mostRecords } from '../../../shared/filters.ts';
import { newId } from '../../../shared/ids.ts';
import type { SavedFilter } from '../../../shared/saved-filters.ts';
import { reassignCategory } from '../../lib/reassign.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTag,
  addTransaction,
  requester,
  testApp,
} from '../../lib/testing.ts';

let db: Db;
let call: ReturnType<typeof requester>;
beforeEach(() => {
  const made = testApp();
  db = made.db;
  call = requester(made.app, '/api');
});

const list = async (): Promise<SavedFilter[]> => (await call('GET', '/transactions/saved')).body;
const save = async (name: string, filter: object, rest: object = {}) =>
  call('POST', '/transactions/saved', { name, filter, ...rest });
const thisMonth: Filter = { minAmount: 5001, dates: { kind: 'recent', count: 1, unit: 'month' } };

it('keeps a filter with its date rule, and lists pinned ones first', async () => {
  const { status, body } = await save('Tea', thisMonth);
  expect(status).toBe(201);
  await save('Zebra', { flagged: true }, { pinned: true });
  await save('apple', { text: ' x ' });
  expect(await list()).toEqual([
    { id: expect.any(String), name: 'Zebra', pinned: true, filter: { flagged: true } },
    { id: expect.any(String), name: 'apple', pinned: false, filter: { text: 'x' } },
    { id: body.id, name: 'Tea', pinned: false, filter: thisMonth },
  ]);
});

it('changes only what is sent, and deletes', async () => {
  const { id } = (await save('Tea', thisMonth)).body;
  const path = `/transactions/saved/${id}`;
  expect((await call('PATCH', path, { pinned: true })).status).toBe(204);
  expect((await call('PATCH', path, { name: 'Coffee' })).status).toBe(204);
  expect(await list()).toEqual([{ id, name: 'Coffee', pinned: true, filter: thisMonth }]);
  await call('PATCH', path, { filter: { reviewed: false } });
  expect((await list())[0]?.filter).toEqual({ reviewed: false });
  expect((await call('DELETE', path)).status).toBe(204);
  expect(await list()).toEqual([]);
  expect((await call('PATCH', path, { pinned: true })).status).toBe(404);
  expect((await call('DELETE', path)).status).toBe(404);
});

it('saves a name with one space between words, as a page shows it', async () => {
  const { id } = (await save('Green  tea', thisMonth)).body;
  expect((await list())[0]?.name).toBe('Green tea');
  await call('PATCH', `/transactions/saved/${id}`, { name: 'Black   tea' });
  expect((await list())[0]?.name).toBe('Black tea');
});

it('refuses a name that is taken, whatever the case and accents', async () => {
  await save('Épicerie', thisMonth);
  const { id } = (await save('Tea', thisMonth)).body;
  for (const { status, body } of [
    await save('epicerie', thisMonth),
    await call('PATCH', `/transactions/saved/${id}`, { name: 'ÉPICERIE' }),
  ]) {
    expect([status, body.error.code]).toEqual([409, 'name_taken']);
  }
  expect((await call('PATCH', `/transactions/saved/${id}`, { name: 'tea' })).status).toBe(204);
});

it.each([
  ['no name', { name: ' ', filter: thisMonth }],
  ['an empty filter', { name: 'A', filter: {} }],
  ['empty lists only', { name: 'A', filter: { tagIds: [] } }],
  ['a part it does not know', { name: 'A', filter: { ...thisMonth, colour: 'red' } }],
  ['a text that no URL can hold', { name: 'A', filter: { text: 'a'.repeat(longestText + 1) } }],
  ['sizes the wrong way around', { name: 'A', filter: { minAmount: 2, maxAmount: 1 } }],
])('refuses %s', async (_, json) => {
  expect((await call('POST', '/transactions/saved', json)).status).toBe(400);
  expect(await list()).toEqual([]);
});

it('lists one it can no longer read without its filter, which can be put right', async () => {
  const stored = { name: 'From elsewhere', filter: { colour: 'red' } };
  const { id } = db.insert(savedFilters).values(stored).returning().get();
  expect(await list()).toEqual([{ id, name: 'From elsewhere', pinned: false, filter: null }]);
  await call('PATCH', `/transactions/saved/${id}`, { filter: thisMonth });
  expect((await list())[0]?.filter).toEqual(thisMonth);
});

it('lists one that was cut short beside the others, and it can be renamed and deleted', async () => {
  await save('Tea', thisMonth, { pinned: true });
  const { id } = (await save('Cut', thisMonth)).body;
  db.run(sql`update saved_filters set filter = '{"text":"te' where id = ${id}`);
  const broken = { id, name: 'Cut', pinned: false, filter: null };
  expect(await list()).toEqual([expect.objectContaining({ name: 'Tea' }), broken]);
  // It has no part in a merge or a deletion.
  const [tea, coffee] = [addCategory(db, 'Tea'), addCategory(db, 'Coffee')];
  const merged = await call('POST', `/categories/${tea.id}/merge`, { toId: coffee.id });
  expect(merged.status).toBeLessThan(300);
  const path = `/transactions/saved/${id}`;
  expect((await call('PATCH', path, { name: 'Short', pinned: true })).status).toBe(204);
  expect(await list()).toContainEqual({ ...broken, name: 'Short', pinned: true });
  expect((await call('DELETE', path)).status).toBe(204);
  expect(await list()).toHaveLength(1);
});

it('follows records that are merged or deleted, and never finds more for it', async () => {
  const [kept, gone] = [addAccount(db, { name: 'Kept' }), addAccount(db, { name: 'Gone' })];
  const [tea, coffee] = [addCategory(db, 'Tea'), addCategory(db, 'Coffee')];
  const [mill, shop] = [addPayee(db, 'Mill'), addPayee(db, 'Shop')];
  const trip = addTag(db, 'Trip');
  const values = { amount: -100, categoryId: tea.id, payeeId: mill.id, tagIds: [trip.id] };
  const { id } = addTransaction(db, { ...values, accountId: kept.id });
  addTransaction(db, { ...values, accountId: gone.id });
  addTransaction(db, { amount: -5, accountId: kept.id });
  for (const [name, filter] of Object.entries({
    account: { accountIds: [gone.id] },
    category: { categoryIds: [tea.id] },
    payee: { payeeIds: [mill.id] },
    tag: { tagIds: [trip.id] },
  })) {
    await save(name, filter);
  }

  const done = [
    await call('POST', `/categories/${tea.id}/merge`, { toId: coffee.id }),
    await call('POST', '/payees/merge', { fromIds: [mill.id], toId: shop.id }),
    await call('DELETE', `/tags/${trip.id}`),
    await call('DELETE', `/accounts/${gone.id}`, { name: 'Gone' }),
  ];
  expect(done.map(({ status }) => status < 300)).toEqual([true, true, true, true]);

  const found: Record<string, string[]> = {};
  for (const { name, filter } of await list()) {
    const query = new URLSearchParams(filterToParams(filter as Filter));
    const { body } = await call('GET', `/transactions?${query}`);
    found[name] = body.items.map((row: { id: string }) => row.id);
  }
  // What was about a record that is gone finds nothing, not everything.
  expect(found).toEqual({ account: [], category: [id], payee: [id], tag: [] });
});

it('still lists one that a deletion made longer than what can be sent', async () => {
  const top = addCategory(db, 'Food').id;
  const under = ['Tea', 'Coffee', 'Bread'].map(
    (name) => addCategory(db, name, { parentId: top }).id,
  );
  const payeeIds = Array.from({ length: mostRecords - 1 }, () => newId());
  const { id } = (await save('Most', { categoryIds: [top], payeeIds })).body;
  reassignCategory(db, top, null, under);
  const [saved] = await list();
  expect(saved?.filter?.payeeIds).toHaveLength(mostRecords - 1);
  expect(saved?.filter?.categoryIds?.toSorted()).toEqual(under.toSorted());
  // It can be renamed as it is, and what is sent instead has to fit.
  const path = `/transactions/saved/${id}`;
  expect((await call('PATCH', path, { name: 'Longer' })).status).toBe(204);
  expect((await call('PATCH', path, { filter: saved?.filter })).status).toBe(400);
});

it('goes on finding what it wants when what it leaves out is merged into that', async () => {
  const accountId = addAccount(db).id;
  const [food, snacks] = [addCategory(db, 'Food'), addCategory(db, 'Snacks')];
  const { id } = addTransaction(db, { accountId, amount: -1, categoryId: food.id });
  const other = addTransaction(db, { accountId, amount: -2, categoryId: snacks.id });
  await save('Food', { categoryIds: [food.id], except: { categoryIds: [snacks.id] } });
  await call('POST', `/categories/${snacks.id}/merge`, { toId: food.id });
  const [saved] = await list();
  const query = new URLSearchParams(filterToParams(saved?.filter as Filter));
  const { body } = await call('GET', `/transactions?${query}`);
  const found = body.items.map((row: { id: string }) => row.id);
  expect(found.toSorted()).toEqual([id, other.id].toSorted());
});

it('keeps the view of what is left to review, alone or with a filter', async () => {
  await save('Alone', { view: 'review' });
  await save('Both', { view: 'review', flagged: true });
  expect((await list()).map(({ filter }) => filter)).toEqual([
    { view: 'review' },
    { view: 'review', flagged: true },
  ]);
  expect((await save('Other', { view: 'other' })).status).toBe(400);
});
