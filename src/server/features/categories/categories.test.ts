import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  categories,
  payees,
  plannedItems,
  rules,
  savedFilters,
  savedReports,
  trackers,
  transactions,
} from '../../../db/schema/index.ts';
import type { CategoryItem } from '../../../shared/categories.ts';
import type { CategoryKind } from '../../../shared/lists.ts';
import type { Usage } from '../../../shared/records.ts';
import { registerListener } from '../../lib/hooks.ts';
import { addAccount, addCategory, addTransaction, requester, testApp } from '../../lib/testing.ts';
import { updateTransactions } from '../../lib/transactions.ts';

let { app, db } = testApp();
let call = requester(app, '/api/categories');
let accountId: string;
beforeEach(() => {
  ({ app, db } = testApp());
  call = requester(app, '/api/categories');
  accountId = addAccount(db).id;
});

const under = (parentId: string, name: string, kind: CategoryKind = 'expense', more = {}) =>
  addCategory(db, name, { parentId, kind, ...more });
const spend = (categoryId: string) => addTransaction(db, { accountId, amount: -500, categoryId });
const categoryOf = (id: string) =>
  db.select().from(transactions).where(eq(transactions.id, id)).get()?.categoryId;
const list = async () => (await call('GET', '')).body as CategoryItem[];
/** The tree as text, one level per dash. */
async function outline() {
  const all = await list();
  const depth = (id: string | null): number =>
    id === null ? 0 : 1 + depth(all.find((other) => other.id === id)?.parentId ?? null);
  return all.map(({ name, parentId }) => '-'.repeat(depth(parentId)) + name);
}

describe('the list', () => {
  it('counts transactions as the register finds them: with all under it, a split once', async () => {
    const food = addCategory(db, 'Food', { colour: 'green', hidden: true });
    const [dining, snacks] = [under(food.id, 'Dining'), under(food.id, 'Snacks')];
    spend(dining.id);
    const parts = [
      { amount: -1, categoryId: dining.id },
      { amount: -2, categoryId: snacks.id },
    ];
    addTransaction(db, { accountId, amount: -3, parts });
    const deleted = addTransaction(db, { accountId, amount: -3, parts });
    updateTransactions(db, [deleted.id], { deletedAt: '2026-03-11T00:00:00Z' }, 'manual');
    const all = await list();
    expect(all.map(({ name, transactionCount }) => [name, transactionCount])).toEqual([
      ['Food', 2],
      ['Dining', 2],
      ['Snacks', 1],
    ]);
    expect(all[1]).toMatchObject({
      colour: 'green',
      ownColour: null,
      hidden: true,
      ownHidden: false,
    });
  });
});

describe('adding', () => {
  it('takes the kind of the top level, and stops at three levels', async () => {
    const create = (name: string, more: object) => call('POST', '', { name, ...more });
    const top = await create('Side work', { parentId: null, kind: 'income', icon: 'pen-tool' });
    expect(top.status).toBe(201);
    const second = await create('Design', { parentId: top.body.id });
    const third = await create('Logos', { parentId: second.body.id, colour: 'rose' });
    expect(third.status).toBe(201);
    expect(await create('Too deep', { parentId: third.body.id })).toMatchObject({
      status: 422,
      body: { error: { code: 'too_deep' } },
    });
    expect(await outline()).toEqual(['Side work', '-Design', '--Logos']);
    expect(db.select().from(categories).all()).toSatisfy((rows: { kind: string }[]) =>
      rows.every(({ kind }) => kind === 'income'),
    );
  });

  it('wants a kind at the top level and nowhere else', async () => {
    const food = addCategory(db, 'Food');
    const statuses = [
      await call('POST', '', { name: 'A', parentId: null }),
      await call('POST', '', { name: 'A', parentId: food.id, kind: 'income' }),
      await call('POST', '', { name: ' ', parentId: food.id }),
      await call('POST', '', { name: 'A', parentId: accountId }),
    ].map(({ status }) => status);
    expect(statuses).toEqual([400, 400, 400, 404]);
  });

  it('refuses a name that only differs by case or accents, within one parent', async () => {
    const food = addCategory(db, 'Food');
    const home = addCategory(db, 'Home');
    const existing = under(food.id, 'Épicerie');
    for (const name of ['épicerie', 'EPICERIE ', 'Epicerie']) {
      expect(await call('POST', '', { name, parentId: food.id })).toMatchObject({
        status: 409,
        body: { error: { code: 'name_taken', details: { id: existing.id, name: 'Épicerie' } } },
      });
    }
    expect((await call('POST', '', { name: 'Epicerie', parentId: home.id })).status).toBe(201);
    expect((await call('POST', '', { name: 'fóod', parentId: null, kind: 'income' })).status).toBe(
      409,
    );
  });
});

describe('changing', () => {
  it('renames, colours and hides', async () => {
    const { id } = addCategory(db, 'Food', { colour: 'green' });
    const changes = { name: ' FÓOD ', colour: null, icon: 'coffee', hidden: true };
    expect((await call('PATCH', `/${id}`, changes)).status).toBe(204);
    expect(await list()).toMatchObject([
      { name: 'FÓOD', ownColour: null, icon: 'coffee', ownHidden: true },
    ]);
    addCategory(db, 'Home');
    expect((await call('PATCH', `/${id}`, { name: 'hôme' })).status).toBe(409);
    expect((await call('PATCH', `/${id}`, {})).status).toBe(204);
    expect((await call('PATCH', `/${accountId}`, { name: 'X' })).status).toBe(404);
  });

  it('keeps a hidden category on the transactions that have it', async () => {
    const { id } = addCategory(db, 'Old hobby');
    const old = spend(id);
    await call('PATCH', `/${id}`, { hidden: true });
    expect(categoryOf(old.id)).toBe(id);
    const reference = requester(app, '/api/reference');
    expect((await reference('GET', '')).body.categories).toEqual([]);
    expect((await reference('GET', '?include=hidden')).body.categories).toHaveLength(1);
  });
});

describe('moving', () => {
  let food: string;
  let home: string;
  let dining: string;
  beforeEach(() => {
    food = addCategory(db, 'Food', { sortOrder: 0 }).id;
    home = addCategory(db, 'Home', { sortOrder: 1 }).id;
    dining = under(food, 'Dining', 'expense', { sortOrder: 0 }).id;
    under(food, 'Groceries', 'expense', { sortOrder: 1 });
  });
  const move = (id: string, parentId: string | null, beforeId: string | null = null) =>
    call('PUT', `/${id}/place`, { parentId, beforeId });
  const refusal = (code: string, status = 422) => ({ status, body: { error: { code } } });

  it('goes under another category, to the top level, or to another place among its siblings', async () => {
    const rent = under(home, 'Rent').id;
    expect((await move(dining, home, rent)).status).toBe(204);
    expect(await outline()).toEqual(['Food', '-Groceries', 'Home', '-Dining', '-Rent']);
    await move(dining, null, food);
    expect(await outline()).toEqual(['Dining', 'Food', '-Groceries', 'Home', '-Rent']);
    await move(dining, null);
    expect(await outline()).toEqual(['Food', '-Groceries', 'Home', '-Rent', 'Dining']);
    await move(food, home, rent);
    expect(await outline()).toEqual(['Home', '-Food', '--Groceries', '-Rent', 'Dining']);
  });

  it('refuses circles, a fourth level, another kind and a name that is there', async () => {
    const pay = addCategory(db, 'Pay', { kind: 'income' }).id;
    under(dining, 'Brunch');
    expect(await move(food, dining)).toMatchObject(refusal('circular'));
    expect(await move(food, food)).toMatchObject(refusal('circular'));
    expect(await move(food, home)).toMatchObject(refusal('too_deep'));
    expect(await move(dining, pay)).toMatchObject(refusal('other_kind'));
    expect(await move(dining, home, pay)).toMatchObject(refusal('wrong_place'));
    under(home, 'dîning');
    expect(await move(dining, home)).toMatchObject(refusal('name_taken', 409));
    expect((await outline()).slice(0, 3)).toEqual(['Food', '-Dining', '--Brunch']);
  });
});

describe('deleting', () => {
  const remove = (id: string, body: object = {}) => call('DELETE', `/${id}`, body);

  it('needs no more than a word when nothing uses it', async () => {
    const { id } = addCategory(db, 'Unused');
    expect((await remove(id)).status).toBe(204);
    expect((await remove(id)).status).toBe(404);
    expect(await list()).toEqual([]);
  });

  it('asks what takes its place, and says what uses it', async () => {
    const [old, next] = [addCategory(db, 'Takeout').id, addCategory(db, 'Dining').id];
    const { id } = spend(old);
    db.insert(payees).values({ name: 'P', nameKey: 'p', defaultCategoryId: old }).run();
    db.insert(savedFilters)
      .values({ name: 'F', filter: { categoryIds: [old, next] } })
      .run();
    db.insert(savedReports)
      .values({ name: 'S', config: { filter: { categoryIds: [old] } } })
      .run();
    db.insert(rules)
      .values({ name: 'R', conditions: {}, actions: { categoryId: old } })
      .run();
    db.insert(trackers)
      .values({ name: 'T', kind: 'category', itemIds: [old] })
      .run();
    db.insert(plannedItems).values({ categoryId: old, target: 1, startMonth: '2026-01' }).run();
    const uses = { transactions: 1, payees: 1, rules: 1, trackers: 1, planned: 1, savedFilters: 1 };
    const usage: Usage = { ...uses, savedReports: 1, recurring: 0, refunds: 0, notifications: 0 };
    expect((await call('GET', `/${old}/usage`)).body).toEqual(usage);
    expect(await remove(old)).toMatchObject({
      status: 409,
      body: { error: { code: 'in_use', details: usage } },
    });
    expect(await remove(old, { replacementId: null })).toMatchObject({
      status: 409,
      body: { error: { code: 'category_in_plan' } },
    });
    expect(categoryOf(id), 'nothing changed').toBe(old);

    const heard: string[][] = [];
    const stopListening = registerListener(
      'transactions.changed',
      ({ transactionIds }) => void heard.push(transactionIds),
      { name: 'categories-test', phase: 'notify' },
    );
    expect((await remove(old, { replacementId: next })).status).toBe(204);
    stopListening();
    expect(heard).toEqual([[id]]);
    expect(categoryOf(id)).toBe(next);
    expect(db.select().from(payees).get()?.defaultCategoryId).toBe(next);
    expect(db.select().from(savedFilters).get()?.filter).toEqual({ categoryIds: [next] });
    expect(db.select().from(savedReports).get()?.config).toEqual({
      filter: { categoryIds: [next] },
    });
    expect(db.select().from(rules).get()?.actions).toEqual({ categoryId: next });
    expect(db.select().from(trackers).get()?.itemIds).toEqual([next]);
    expect(db.select().from(plannedItems).get()?.categoryId).toBe(next);
  });

  it('can leave its transactions without a category', async () => {
    const { id } = addCategory(db, 'Takeout');
    const transaction = spend(id);
    db.insert(rules)
      .values({ name: 'R', conditions: {}, actions: { categoryId: id, reviewed: true } })
      .run();
    expect((await remove(id, { replacementId: null })).status).toBe(204);
    expect(categoryOf(transaction.id)).toBeNull();
    expect(db.select().from(rules).get()?.actions).toEqual({ reviewed: true });
  });

  it('moves what is under it up into its place, looking as before', async () => {
    const food = addCategory(db, 'Food', { sortOrder: 0, colour: 'green' });
    addCategory(db, 'Home', { sortOrder: 1 });
    // The first one has the name of the category that goes.
    under(food.id, 'food', 'expense', { sortOrder: 0 });
    under(food.id, 'Dining', 'expense', { sortOrder: 1, colour: 'rose' });
    expect((await remove(food.id)).status).toBe(204);
    expect(await outline()).toEqual(['food', 'Dining', 'Home']);
    expect((await list()).map(({ colour }) => colour)).toEqual(['green', 'rose', null]);

    const [home] = (await list()).filter(({ name }) => name === 'Home');
    under(home?.id ?? '', 'Díning');
    expect(await remove(home?.id ?? '')).toMatchObject({
      status: 409,
      body: { error: { code: 'child_name_taken' } },
    });
  });

  it('refuses a replacement of another kind, under it, or that is not there', async () => {
    const food = addCategory(db, 'Food').id;
    const dining = under(food, 'Dining').id;
    const pay = addCategory(db, 'Pay', { kind: 'income' }).id;
    const codes = [];
    for (const replacementId of [pay, dining, food, accountId]) {
      codes.push((await remove(food, { replacementId })).body.error.code);
    }
    expect(codes).toEqual(['other_kind', 'circular', 'circular', 'not_found']);
  });
});

describe('merging', () => {
  const merge = (id: string, toId: string) => call('POST', `/${id}/merge`, { toId });

  it('moves everything to the target, with what is under it', async () => {
    const food = addCategory(db, 'Food', { sortOrder: 0 }).id;
    const eating = addCategory(db, 'Eating', { sortOrder: 1 }).id;
    under(eating, 'Dining');
    const { id } = spend(eating);
    expect((await merge(eating, food)).status).toBe(204);
    expect(categoryOf(id)).toBe(food);
    expect(await outline()).toEqual(['Food', '-Dining']);
  });

  it('refuses what would not fit, or would hide a name', async () => {
    const food = addCategory(db, 'Food').id;
    const groceries = under(food, 'Groceries').id;
    const bakery = under(groceries, 'Bakery').id;
    const eating = addCategory(db, 'Eating').id;
    under(eating, 'GROCERIES');
    const code = async (id: string, toId: string) => (await merge(id, toId)).body?.error.code;
    expect(await code(eating, food)).toBe('child_name_taken');
    expect(await code(eating, bakery)).toBe('too_deep');
    expect(await code(food, bakery)).toBe('circular');
    expect((await merge(groceries, food)).status, 'into its own parent').toBe(204);
  });

  // An owner's own exclusion could not be told from the ones a transfer category brings.
  it('never joins spending and transfers, whose exclusions differ', async () => {
    const dining = addCategory(db, 'Dining').id;
    const moves = addCategory(db, 'Moves', { kind: 'transfer' }).id;
    const byHand = { excludeFromPlan: false, excludeFromReports: false };
    const kept = addTransaction(db, { accountId, amount: -1, categoryId: moves, ...byHand });
    expect(await merge(dining, moves)).toMatchObject({ body: { error: { code: 'other_kind' } } });
    expect(await merge(moves, dining)).toMatchObject({ body: { error: { code: 'other_kind' } } });
    const other = addCategory(db, 'Between friends', { kind: 'transfer' }).id;
    expect((await merge(moves, other)).status).toBe(204);
    const row = db.select().from(transactions).where(eq(transactions.id, kept.id)).get();
    expect(row).toMatchObject({ categoryId: other, ...byHand });
  });
});

it('protects the categories the app relies on', async () => {
  const system = addCategory(db, 'Transfers', { kind: 'transfer', systemKey: 'transfer' }).id;
  const other = addCategory(db, 'Moves', { kind: 'transfer' }).id;
  const answers = [
    await call('PATCH', `/${system}`, { name: 'Mine' }),
    await call('PUT', `/${system}/place`, { parentId: other, beforeId: null }),
    await call('DELETE', `/${system}`, {}),
    await call('POST', `/${system}/merge`, { toId: other }),
  ];
  for (const answer of answers) {
    expect(answer).toMatchObject({ status: 422, body: { error: { code: 'system_category' } } });
  }
  const look = { name: 'Transfers', colour: 'rose' };
  expect((await call('PATCH', `/${system}`, look)).status, 'its colour is free').toBe(204);
  expect((await call('POST', `/${other}/merge`, { toId: system })).status).toBe(204);
  expect(await outline()).toEqual(['Transfers']);
});
