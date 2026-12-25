import { eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { transactions } from '../../../db/schema/index.ts';
import { type Reference, referenceSchema } from '../../../shared/reference.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTag,
  addTransaction,
  testApp,
} from '../../lib/testing.ts';

async function read(app: ReturnType<typeof testApp>['app'], query = ''): Promise<Reference> {
  const response = await app.request(`/api/reference${query}`);
  expect(response.status).toBe(200);
  return referenceSchema.parse(await response.json());
}

const names = (items: { name: string }[]) => items.map(({ name }) => name);

it('lists accounts by kind, then in the order the owner gave them', async () => {
  const { app, db } = testApp();
  addAccount(db, { name: 'Car loan', type: 'loan', sortOrder: 0 });
  addAccount(db, { name: 'Card', type: 'credit_card', currency: 'USD', sortOrder: 0 });
  addAccount(db, { name: 'Savings', type: 'savings', sortOrder: 2 });
  addAccount(db, { name: 'Everyday', sortOrder: 1 });
  const { accounts } = await read(app);
  expect(names(accounts)).toEqual(['Everyday', 'Savings', 'Card', 'Car loan']);
  expect(accounts[2]).toMatchObject({
    kind: 'credit',
    type: 'credit_card',
    currency: 'USD',
    closed: false,
    hidden: false,
  });
});

it('leaves out closed and hidden records unless they are asked for', async () => {
  const { app, db } = testApp();
  addAccount(db, { name: 'Closed', closedAt: '2026-01-01T00:00:00Z' });
  addAccount(db, { name: 'Hidden', hidden: true });
  const old = addCategory(db, 'Old', { hidden: true });
  addCategory(db, 'Under old', { parentId: old.id });
  expect(await read(app)).toEqual({
    ...{ accounts: [], categories: [], tags: [], payees: [] },
    defaultCurrency: 'CAD',
  });

  const all = await read(app, '?include=hidden');
  expect(all.accounts.map(({ name, closed, hidden }) => [name, closed, hidden])).toEqual([
    ['Closed', true, false],
    ['Hidden', false, true],
  ]);
  // A category under a hidden one is out of sight as well.
  expect(all.categories.map(({ name, hidden }) => [name, hidden])).toEqual([
    ['Old', true],
    ['Under old', true],
  ]);
});

it('lists each category right after its parent, with what it takes from it', async () => {
  const { app, db } = testApp();
  const income = addCategory(db, 'Income', { kind: 'income', sortOrder: 2, systemKey: null });
  const food = addCategory(db, 'Food', { sortOrder: 1, colour: 'green', icon: 'utensils' });
  addCategory(db, 'Pay', { parentId: income.id, kind: 'income' });
  addCategory(db, 'Snacks', { parentId: food.id, sortOrder: 2, colour: 'rose' });
  addCategory(db, 'Dining', { parentId: food.id, sortOrder: 1 });
  addCategory(db, 'Transfer', { kind: 'transfer', sortOrder: 3, systemKey: 'transfer' });
  const { categories } = await read(app);
  expect(names(categories)).toEqual(['Food', 'Dining', 'Snacks', 'Income', 'Pay', 'Transfer']);
  expect(categories[1]).toMatchObject({ parentId: food.id, kind: 'expense', colour: 'green' });
  expect(categories[2]).toMatchObject({ colour: 'rose', icon: null });
  expect(categories[5]).toMatchObject({ kind: 'transfer', systemKey: 'transfer' });
});

it('lists categories with the same place by name', async () => {
  const { app, db } = testApp();
  const food = addCategory(db, 'Food', { sortOrder: 1 });
  for (const name of ['Snacks', 'dining', 'Épicerie']) addCategory(db, name, { parentId: food.id });
  addCategory(db, 'Car', { sortOrder: 1 });
  const { categories } = await read(app);
  expect(names(categories)).toEqual(['Car', 'Food', 'dining', 'Épicerie', 'Snacks']);
});

it('lists payees by how much they are used, and tags by name', async () => {
  const { app, db } = testApp();
  const account = addAccount(db);
  const category = addCategory(db, 'Food');
  addPayee(db, 'Aster Cafe');
  const often = addPayee(db, 'Zinc Grocer');
  const spend = () =>
    addTransaction(db, {
      accountId: account.id,
      amount: -500,
      payeeId: often.id,
      categoryId: category.id,
    });
  spend();
  spend();
  const deleted = spend();
  db.update(transactions)
    .set({ deletedAt: '2026-03-11T00:00:00Z' })
    .where(eq(transactions.id, deleted.id))
    .run();
  addTag(db, 'trip');
  addTag(db, 'Été');
  const { payees, tags } = await read(app);
  expect(payees.map(({ name, usageCount }) => [name, usageCount])).toEqual([
    ['Zinc Grocer', 2],
    ['Aster Cafe', 0],
  ]);
  expect(names(tags)).toEqual(['Été', 'trip']);
});

it('refuses an option it does not know', async () => {
  const { app } = testApp();
  const response = await app.request('/api/reference?include=everything');
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: { code: 'validation' } });
});
