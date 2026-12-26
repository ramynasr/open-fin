import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  categories,
  importBatches,
  payees,
  plannedItems,
  rules,
  savedFilters,
  savedReports,
  trackers,
  transactions,
} from '../../../db/schema/index.ts';
import { randomFor } from '../../../db/seed/index.ts';
import type { CategoryItem } from '../../../shared/categories.ts';
import { totalsOf } from '../../../shared/ledger.ts';
import type { CategoryKind } from '../../../shared/lists.ts';
import type { Usage } from '../../../shared/records.ts';
import type { RegisterFilter } from '../../../shared/transactions.ts';
import { ledgerLines } from '../../lib/ledger.ts';
import {
  addAccount,
  addCategory,
  addTransaction,
  heardDuring,
  requester,
  testApp,
} from '../../lib/testing.ts';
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

const reportTotals = () => totalsOf(ledgerLines(db, { scope: 'reports' }));
/** What a tracker adds up: spending in its categories and in everything under them. */
const tracked = (categoryIds = db.select().from(trackers).get()?.itemIds) =>
  totalsOf(ledgerLines(db, { scope: 'reports', categoryIds }))[0]?.spending;
const track = (...itemIds: string[]) =>
  db.insert(trackers).values({ name: 'T', kind: 'category', itemIds }).run();

/** Everything a deletion or a merge may change. */
const snapshot = () =>
  [categories, transactions, payees, plannedItems, trackers, savedFilters, rules].map((table) =>
    db.select().from(table).all(),
  );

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

  it('counts the rules and payees that put new transactions in it or under it', async () => {
    const food = addCategory(db, 'Food').id;
    const dining = under(food, 'Dining').id;
    const pay = addCategory(db, 'Pay', { kind: 'income', sortOrder: 9 }).id;
    const add = (name: string, actions: object) =>
      db.insert(rules).values({ name, conditions: {}, actions }).run();
    add('A', { categoryId: dining });
    add('B', { categoryId: food });
    add('C', { reviewed: true });
    db.insert(payees).values({ name: 'P', nameKey: 'p', defaultCategoryId: dining }).run();
    const all = await list();
    expect(all.map(({ id, filedBy }) => [id, filedBy])).toEqual([
      [food, { rules: 2, payees: 1 }],
      [dining, { rules: 1, payees: 1 }],
      [pay, { rules: 0, payees: 0 }],
    ]);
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

  it('takes any space between two words for one', async () => {
    const top = addCategory(db, 'QA Top');
    const taken = { name: 'QA  Top', parentId: null, kind: 'expense' };
    expect(await call('POST', '', taken)).toMatchObject({
      status: 409,
      body: { error: { code: 'name_taken', details: { id: top.id } } },
    });
    await call('POST', '', { ...taken, name: 'QA   Other' });
    expect(await outline()).toEqual(['QA Top', 'QA Other']);
  });

  it('keeps a name from when that space made another one, until it is changed', async () => {
    addCategory(db, 'QA Top', { sortOrder: 0 });
    const old = { name: 'QA  Top', nameKey: 'qa  top', kind: 'expense' as const, sortOrder: 1 };
    const { id } = db.insert(categories).values(old).returning().get();
    expect((await call('PATCH', `/${id}`, { name: 'QA  Top', colour: 'teal' })).status).toBe(204);
    expect((await list())[1]).toMatchObject({ name: 'QA  Top', colour: 'teal' });
    expect((await call('PATCH', `/${id}`, { name: 'QA top' })).status).toBe(409);
    expect((await call('PATCH', `/${id}`, { name: 'QA  Two' })).status).toBe(204);
    expect(await outline()).toEqual(['QA Top', 'QA Two']);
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

  it('names the filters and reports that find nothing now, and leaves them as they are', async () => {
    const filter = { categoryIds: [dining], except: { categoryIds: [home] } };
    const save = (name: string, saved: RegisterFilter) =>
      db.insert(savedFilters).values({ name, filter: saved }).run();
    save('Out', filter);
    save('Both', { ...filter, categoryIds: [dining, food] });
    save('Only', { categoryIds: [dining] });
    const nothing = { categoryIds: [food], except: { categoryIds: [food] } };
    save('Never', nothing);
    const config = { type: 'spending', filter };
    db.insert(savedReports).values({ name: 'Year', config }).run();
    const before = db.select().from(savedFilters).all();
    expect(await move(dining, home)).toEqual({
      status: 200,
      body: {
        emptied: [
          { use: 'savedFilters', name: 'Out' },
          { use: 'savedReports', name: 'Year' },
        ],
      },
    });
    expect(db.select().from(savedFilters).all()).toEqual(before);
    expect((await move(dining, food)).status, 'and back').toBe(204);
  });
});

describe('deleting', () => {
  const deletedAt = '2026-03-11T00:00:00Z';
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
    const none = { inBin: 0, recurring: 0, refunds: 0, notifications: 0 };
    const usage: Usage = { ...uses, savedReports: 1, ...none };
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

    expect(await heardDuring(() => remove(old, { replacementId: next }))).toEqual([[id]]);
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

  it('refuses a replacement of another kind, itself, or one that is not there', async () => {
    const food = addCategory(db, 'Food').id;
    const pay = addCategory(db, 'Pay', { kind: 'income' }).id;
    const codes = [];
    for (const replacementId of [pay, food, accountId]) {
      codes.push((await remove(food, { replacementId })).body.error.code);
    }
    expect(codes).toEqual(['other_kind', 'circular', 'not_found']);
  });

  it('takes one that was under it as the replacement', async () => {
    const food = addCategory(db, 'Food').id;
    const dining = under(food, 'Dining').id;
    const brunch = under(dining, 'Brunch').id;
    const { id } = spend(food);
    expect((await remove(food, { replacementId: brunch })).status).toBe(204);
    expect(categoryOf(id)).toBe(brunch);
    expect(await outline()).toEqual(['Dining', '-Brunch']);
  });

  it('keeps transfers out of income and spending', async () => {
    const moves = addCategory(db, 'Moves', { kind: 'transfer' }).id;
    const other = addCategory(db, 'Between friends', { kind: 'transfer' }).id;
    spend(addCategory(db, 'Food').id);
    const pair = [-500, 500].map((amount) =>
      addTransaction(db, { accountId, amount, categoryId: moves }),
    );
    const before = reportTotals();
    expect(before).toMatchObject([{ income: 0, spending: 500, count: 1 }]);
    expect(await remove(moves, { replacementId: null })).toMatchObject({
      status: 422,
      body: { error: { code: 'transfer_needed' } },
    });
    expect((await remove(moves, { replacementId: other })).status).toBe(204);
    expect(pair.map(({ id }) => categoryOf(id))).toEqual([other, other]);
    expect(reportTotals()).toEqual(before);
    expect((await remove(addCategory(db, 'Unused', { kind: 'transfer' }).id)).status).toBe(204);
  });

  it('keeps deleted transfers out of income and spending once they are restored', async () => {
    const system = addCategory(db, 'Transfers', { kind: 'transfer', systemKey: 'transfer' }).id;
    const moves = addCategory(db, 'Moves', { kind: 'transfer' }).id;
    const { id } = spend(moves);
    updateTransactions(db, [id], { deletedAt }, 'manual');
    const codes = [];
    for (const body of [{}, { replacementId: null, inBin: 1 }]) {
      codes.push((await remove(moves, body)).body.error.code);
    }
    expect(codes).toEqual(['in_use', 'transfer_needed']);
    expect((await remove(moves, { replacementId: system, inBin: 1 })).status).toBe(204);
    updateTransactions(db, [id], { deletedAt: null }, 'manual');
    expect(categoryOf(id)).toBe(system);
    expect(reportTotals()).toEqual([]);
  });

  it('leaves the rows of an import that is not saved yet transfers', async () => {
    const system = addCategory(db, 'Transfers', { kind: 'transfer', systemKey: 'transfer' }).id;
    const moves = addCategory(db, 'Moves', { kind: 'transfer' }).id;
    const preview = (categoryId: string) => ({ rows: [{ draft: { categoryId } }] });
    db.insert(importBatches)
      .values({ source: 'file', status: 'preview', preview: preview(moves) })
      .run();
    expect((await remove(moves)).status).toBe(204);
    expect(db.select().from(importBatches).get()?.preview).toEqual(preview(system));
  });

  describe('one that only transactions in the bin have', () => {
    let [old, next, one, split] = ['', '', '', ''];
    beforeEach(() => {
      [old, next] = [addCategory(db, 'Takeout').id, addCategory(db, 'Dining').id];
      const parts = [
        { amount: -200, categoryId: old },
        { amount: -100, categoryId: old },
        { amount: -100, categoryId: next },
      ];
      one = spend(old).id;
      split = addTransaction(db, { accountId, amount: -400, parts }).id;
      updateTransactions(db, [one, split], { deletedAt }, 'manual');
    });
    /** The category of the one, and of the parts of the split, once they are restored. */
    const restored = async () => {
      const restore = requester(app, '/api/transactions');
      const answer = await restore('POST', '/bulk/restore', { ids: [one, split] });
      expect(answer.body.changed).toBe(2);
      const isPart = eq(transactions.parentId, split);
      const parts = db.select().from(transactions).where(isPart).orderBy(transactions.id).all();
      return [categoryOf(one), ...parts.map(({ categoryId }) => categoryId)];
    };

    it('stays until the owner was told of them and chose what they get', async () => {
      expect((await call('GET', `/${old}/usage`)).body).toMatchObject({
        ...{ transactions: 0, inBin: 2 },
      });
      const early = [{}, { inBin: 2 }, { replacementId: null }, { replacementId: next, inBin: 1 }];
      for (const body of early) {
        expect(await remove(old, body)).toMatchObject({
          status: 409,
          body: { error: { code: 'in_use' } },
        });
      }
      expect(await restored()).toEqual([old, old, old, next]);
    });

    it('gives them the one that takes its place', async () => {
      expect((await remove(old, { replacementId: next, inBin: 2 })).status).toBe(204);
      expect(await restored()).toEqual([next, next, next, next]);
    });

    it('leaves them without one when the owner chose that', async () => {
      expect((await remove(old, { replacementId: null, inBin: 2 })).status).toBe(204);
      expect(await restored()).toEqual([null, null, null, next]);
    });

    it('takes them along in a merge', async () => {
      expect((await call('POST', `/${old}/merge`, { toId: next })).status).toBe(204);
      expect(await restored()).toEqual([next, next, next, next]);
    });
  });

  describe('a parent', () => {
    let [food, dining, groceries, home] = ['', '', '', ''];
    beforeEach(() => {
      food = addCategory(db, 'Food').id;
      dining = under(food, 'Dining').id;
      groceries = under(food, 'Groceries').id;
      home = addCategory(db, 'Home').id;
      spend(food);
      for (const id of [dining, under(dining, 'Brunch').id, groceries]) spend(id);
    });

    it('leaves trackers and filters with all they found before', async () => {
      track(food);
      const filter = { categoryIds: [food, dining], text: 'x' };
      db.insert(savedFilters).values({ name: 'F', filter }).run();
      expect(tracked()).toBe(2000);
      expect((await remove(food, { replacementId: home })).status).toBe(204);
      expect(db.select().from(trackers).get()?.itemIds).toEqual([home, dining, groceries]);
      expect(tracked()).toBe(2000);
      expect(db.select().from(savedFilters).get()?.filter, 'each once').toEqual({
        categoryIds: [home, dining, groceries],
        text: 'x',
      });
    });

    it('names nothing twice when the replacement is above it', async () => {
      track(dining);
      const filter = { categoryIds: [dining] };
      db.insert(savedFilters).values({ name: 'F', filter }).run();
      expect((await remove(dining, { replacementId: food })).status).toBe(204);
      expect(db.select().from(trackers).get()?.itemIds, 'which covers Brunch').toEqual([food]);
      expect(db.select().from(savedFilters).get()?.filter).toEqual({ categoryIds: [food] });
    });

    it('leaves them what was under it when its own transactions lose their category', async () => {
      track(food);
      expect((await remove(food, { replacementId: null })).status).toBe(204);
      const ids = db.select().from(trackers).get()?.itemIds;
      expect(ids, 'with the deleted one, to say that it is missing').toEqual([
        food,
        dining,
        groceries,
      ]);
      expect(tracked()).toBe(1500);
    });

    it('leaves a planned item about the replacement alone', async () => {
      db.insert(plannedItems).values({ categoryId: food, target: 1, startMonth: '2026-01' }).run();
      expect(await remove(food, { replacementId: home })).toEqual({
        status: 200,
        body: { planned: [{ name: 'Home', overlaps: false, carriesOn: false }] },
      });
      expect(db.select().from(plannedItems).all()).toMatchObject([{ categoryId: home }]);
    });

    it('stays as it was, with all under it, when the deletion is refused later on', async () => {
      track(food);
      db.insert(plannedItems).values({ categoryId: food, target: 1, startMonth: '2026-01' }).run();
      const before = snapshot();
      const heard = await heardDuring(async () => {
        // The plan refuses once everything under it has moved up.
        expect(await remove(food, { replacementId: null })).toMatchObject({
          body: { error: { code: 'category_in_plan' } },
        });
      });
      expect(snapshot()).toEqual(before);
      expect(heard).toEqual([]);
    });
  });
});

describe('merging', () => {
  const merge = (id: string, toId: string) => call('POST', `/${id}/merge`, { toId });

  describe('what a filter asks for and leaves out', () => {
    const save = (filter: RegisterFilter) => {
      db.delete(savedFilters).run();
      db.insert(savedFilters).values({ name: 'Mine', filter }).run();
    };
    const saved = () => db.select().from(savedFilters).get()?.filter;
    const told = { status: 200, body: { adjusted: [{ use: 'savedFilters', name: 'Mine' }] } };
    const toldLess = {
      status: 200,
      body: { adjusted: [{ use: 'savedFilters', name: 'Mine', findsLess: true }] },
    };

    it('tells the owner which filters and reports lost a part, once each', async () => {
      const [food, snacks] = [addCategory(db, 'Food').id, addCategory(db, 'Snacks').id];
      const filter = { categoryIds: [food], except: { categoryIds: [snacks] } };
      save(filter);
      db.insert(savedFilters)
        .values({ name: 'Other', filter: { categoryIds: [snacks] } })
        .run();
      const config = { type: 'spending', filter };
      db.insert(savedReports).values({ name: 'Year', config }).run();
      expect(await merge(snacks, food)).toEqual({
        status: 200,
        body: {
          adjusted: [
            { use: 'savedFilters', name: 'Mine' },
            { use: 'savedReports', name: 'Year' },
          ],
        },
      });
      expect(saved()).toEqual({ categoryIds: [food] });
    });

    it('does so for a category deleted with another in its place', async () => {
      const [food, snacks] = [addCategory(db, 'Food').id, addCategory(db, 'Snacks').id];
      save({ categoryIds: [food], except: { categoryIds: [snacks] } });
      expect(await call('DELETE', `/${snacks}`, { replacementId: food })).toEqual(told);
      expect(saved()).toEqual({ categoryIds: [food] });
    });

    it('counts what is above a category, before the merge and after it', async () => {
      const [food, fuel] = [addCategory(db, 'Food').id, addCategory(db, 'Fuel').id];
      const [groceries, dining] = [under(food, 'Groceries').id, under(food, 'Dining').id];
      const diesel = under(fuel, 'Diesel').id;
      // Leaving out Fuel would become leaving out all of Food.
      save({ categoryIds: [groceries], except: { categoryIds: [fuel] } });
      expect(await merge(fuel, food)).toEqual(told);
      expect(saved()).toEqual({ categoryIds: [groceries] });
      // What is wanted comes under what is left out.
      save({ categoryIds: [diesel], except: { categoryIds: [dining] } });
      expect(await merge(diesel, dining)).toEqual(told);
      expect(saved()).toEqual({ categoryIds: [dining] });
    });

    it('counts a category that moves with the one above it, which the filter does not name', async () => {
      const [food, car] = [addCategory(db, 'Food').id, addCategory(db, 'Car').id];
      const fuel = under(car, 'Fuel').id;
      save({ categoryIds: [fuel], except: { categoryIds: [food] } });
      expect(await merge(car, food)).toEqual(told);
      expect(saved()).toEqual({ categoryIds: [fuel] });
    });

    it('does not find more where all around it is asked for as well', async () => {
      const [food, car] = [addCategory(db, 'Food').id, addCategory(db, 'Car').id];
      const groceries = under(food, 'Groceries').id;
      save({ categoryIds: [food, car], except: { categoryIds: [groceries] } });
      expect(await merge(car, groceries)).toEqual(told);
      expect(saved()).toEqual({ categoryIds: [food], except: { categoryIds: [groceries] } });
    });

    it('leaves alone what still finds something, or found nothing before', async () => {
      const [food, car] = [addCategory(db, 'Food').id, addCategory(db, 'Car').id];
      const [groceries, snacks] = [under(food, 'Groceries').id, under(food, 'Snacks').id];
      save({ categoryIds: [food], except: { categoryIds: [snacks] } });
      // What was directly in Groceries is left out now.
      expect(await merge(snacks, groceries)).toEqual(toldLess);
      const rest = { categoryIds: [food], except: { categoryIds: [groceries] } };
      expect(saved()).toEqual(rest);
      save({ categoryIds: [groceries], except: { categoryIds: [food] } });
      expect((await merge(car, food)).status).toBe(204);
      expect(saved()).toEqual({ categoryIds: [groceries], except: { categoryIds: [food] } });
    });

    it('tells of what is left out from now on, though nothing in the filter goes', async () => {
      const [food, snacks] = [addCategory(db, 'Food').id, addCategory(db, 'Snacks').id];
      const [treats, sweets] = [addCategory(db, 'Treats').id, addCategory(db, 'Sweets').id];
      // This can be meant, so it stays, but what was in Snacks is no longer found.
      save({ categoryIds: [food, snacks], except: { ownCategoryIds: [food] } });
      expect(await merge(snacks, food)).toEqual(toldLess);
      expect(saved()).toEqual({ categoryIds: [food], except: { ownCategoryIds: [food] } });
      save({ categoryIds: [treats], exclude: ['categories'] });
      expect(await merge(sweets, treats)).toEqual(toldLess);
      expect(await merge(treats, food)).toEqual(toldLess);
      const [groceries, car] = [under(food, 'Groceries').id, addCategory(db, 'Car').id];
      save({ categoryIds: [food], exclude: ['categories'] });
      expect(await merge(car, groceries), 'which it does not name').toEqual(toldLess);
      save({ categoryIds: [food] });
      expect((await merge(addCategory(db, 'Snacks').id, food)).status, 'finds more').toBe(204);
    });

    it('goes on leaving out what was under a part that goes', async () => {
      const [food, snacks] = [addCategory(db, 'Food').id, addCategory(db, 'Snacks').id];
      const [chips, fuel] = [under(snacks, 'Chips').id, addCategory(db, 'Fuel').id];
      const groceries = under(food, 'Groceries').id;
      save({ categoryIds: [food], except: { categoryIds: [snacks] } });
      expect(await merge(snacks, food)).toEqual(told);
      expect(saved()).toEqual({ categoryIds: [food], except: { categoryIds: [chips] } });
      // The other way round, what was in the target already.
      save({ categoryIds: [fuel], except: { categoryIds: [food] } });
      expect(await merge(fuel, food)).toEqual(told);
      const rest = { categoryIds: expect.arrayContaining([groceries, chips]) };
      expect(saved()).toEqual({ categoryIds: [food], except: rest });
    });

    it('does not bring back a part that found nothing before', async () => {
      const [food, diesel] = [addCategory(db, 'Food').id, addCategory(db, 'Diesel').id];
      const dining = under(food, 'Dining').id;
      const [brunch, lunch] = [under(dining, 'Brunch').id, under(dining, 'Lunch').id];
      save({ categoryIds: [dining, diesel], except: { categoryIds: [food] } });
      expect(await merge(diesel, brunch)).toEqual(told);
      expect(saved()).toEqual({
        categoryIds: [dining, brunch],
        except: { categoryIds: [lunch], ownCategoryIds: [dining] },
      });
    });

    it('keeps the lines of the target when only what is directly in the other was left out', async () => {
      const [food, snacks] = [addCategory(db, 'Food').id, addCategory(db, 'Snacks').id];
      under(snacks, 'Chips');
      const except = { ownCategoryIds: [snacks] };
      save({ categoryIds: [food, snacks], except });
      expect(await merge(snacks, food)).toEqual(told);
      expect(saved()).toEqual({ categoryIds: [food] });
    });

    it('never makes a filter find nothing, or lines it left out, without saying so', async () => {
      const random = randomFor('merged filters');
      const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)] as T;
      const some = <T>(items: T[], most: number) => [
        ...new Set(Array.from({ length: 1 + Math.floor(random() * most) }, () => pick(items))),
      ];
      const found = () => {
        const filter = saved() as RegisterFilter;
        return new Set(ledgerLines(db, { scope: 'all', ...filter }).map(({ id }) => id));
      };
      let adjusted = 0;
      for (let round = 0; round < 150; round += 1) {
        db.delete(transactions).run();
        db.delete(savedFilters).run();
        db.delete(categories).run();
        const ids: string[] = [];
        const parentOf = new Map<string, string>();
        for (let index = 0; index < 9; index += 1) {
          const above =
            index < 3 ? undefined : pick(ids.filter((id) => !parentOf.has(parentOf.get(id) ?? '')));
          const { id } = above
            ? under(above, `C${round}-${index}`)
            : addCategory(db, `C${round}-${index}`);
          if (above) parentOf.set(id, above);
          ids.push(id);
          spend(id);
        }
        const parts = () => ({
          ...(random() < 0.8 && { categoryIds: some(ids, 3) }),
          ...(random() < 0.3 && { ownCategoryIds: some(ids, 2) }),
        });
        save({ ...parts(), except: { categoryIds: some(ids, 2), ...parts() } });
        const filter = JSON.stringify(saved());
        const before = found();
        const { except = {}, ...asked } = saved() as RegisterFilter;
        const lines = (filter: RegisterFilter) =>
          ledgerLines(db, { scope: 'all', ...filter }).map(({ id }) => id);
        const named = new Set(lines(asked));
        const leftOut = lines(except).filter((id) => named.has(id));
        const [from, to] = [pick(ids), pick(ids)];
        const { status } = await merge(from, to);
        // Into itself, under itself, or too deep.
        if (status >= 400) continue;
        const after = found();
        const what = `${filter}, ${from} into ${to}: ${JSON.stringify(saved())}`;
        if (before.size > 0) expect(after.size, what).toBeGreaterThan(0);
        const mixed = new Set(lines({ ownCategoryIds: [to] }));
        for (const id of leftOut) if (!mixed.has(id)) expect(after.has(id), what).toBe(false);
        if (status === 200) adjusted += 1;
        else {
          for (const id of before) expect(after.has(id), what).toBe(true);
          // Only lines of these two can be found now and not before.
          const touched = new Set(
            ledgerLines(db, { scope: 'all', categoryIds: [to] }).map(({ id }) => id),
          );
          for (const id of after) if (!touched.has(id)) expect(before.has(id), what).toBe(true);
        }
      }
      expect(adjusted).toBeGreaterThan(5);
    });
  });

  it('moves everything to the target, with what is under it', async () => {
    const food = addCategory(db, 'Food', { sortOrder: 0 }).id;
    const eating = addCategory(db, 'Eating', { sortOrder: 1 }).id;
    under(eating, 'Dining');
    const { id } = spend(eating);
    track(eating);
    expect(await heardDuring(() => merge(eating, food))).toEqual([[id]]);
    expect(categoryOf(id)).toBe(food);
    expect(await outline()).toEqual(['Food', '-Dining']);
    expect(db.select().from(trackers).get()?.itemIds, 'which covers Dining').toEqual([food]);
  });

  it('keeps the look of what is under it, wherever that came from', async () => {
    const food = addCategory(db, 'Food', { colour: 'green' }).id;
    const trips = addCategory(db, 'Trips', { colour: 'rose', hidden: true }).id;
    const abroad = under(trips, 'Abroad').id;
    const meals = under(abroad, 'Meals').id;
    expect((await merge(abroad, food)).status).toBe(204);
    const look = { colour: 'rose', hidden: true };
    expect((await list()).find(({ id }) => id === meals)).toMatchObject(look);

    // Under a parent with the same look it goes on taking that from there.
    const tours = under(trips, 'Tours').id;
    const guides = under(tours, 'Guides').id;
    expect((await merge(tours, trips)).status).toBe(204);
    expect((await list()).find(({ id }) => id === guides)).toMatchObject({
      ...look,
      ownColour: null,
      ownHidden: false,
    });
  });

  it('gives what is under it the look of the target where it had none', async () => {
    const trips = addCategory(db, 'Trips', { colour: 'rose', hidden: true }).id;
    const eating = addCategory(db, 'Eating').id;
    const { id } = under(eating, 'Dining');
    expect((await merge(eating, trips)).status).toBe(204);
    expect((await list()).find((category) => category.id === id)).toMatchObject({
      ...{ colour: 'rose', hidden: true },
      ...{ ownColour: null, ownHidden: false },
    });
  });

  it('changes nothing when a name is taken after others have moved', async () => {
    const food = addCategory(db, 'Food').id;
    under(food, 'Groceries');
    const eating = addCategory(db, 'Eating').id;
    under(eating, 'Dining', 'expense', { sortOrder: 0 });
    under(eating, 'Grocéries', 'expense', { sortOrder: 1 });
    spend(eating);
    track(eating);
    const before = snapshot();
    const heard = await heardDuring(async () => {
      expect(await merge(eating, food)).toMatchObject({
        body: { error: { code: 'child_name_taken' } },
      });
    });
    expect(snapshot()).toEqual(before);
    expect(heard).toEqual([]);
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
