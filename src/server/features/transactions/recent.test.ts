import { expect, it } from 'vitest';
import type { RecentTransactions, TransactionPage } from '../../../shared/transactions.ts';
import { addAccount, addCategory, addTransaction, requester, testApp } from '../../lib/testing.ts';

function setup() {
  const { app, db } = testApp();
  const call = requester(app, '/api/transactions');
  return {
    db,
    recent: async (): Promise<RecentTransactions> => {
      const { status, body } = await call('GET', '/recent');
      expect(status).toBe(200);
      return body;
    },
    register: async (): Promise<TransactionPage> => (await call('GET', '?limit=5')).body,
  };
}

it('gives the first five rows of the register', async () => {
  const { db, recent, register } = setup();
  const accountId = addAccount(db).id;
  for (let day = 1; day <= 7; day += 1) {
    addTransaction(db, { accountId, amount: -day, date: `2026-03-0${day}` });
  }
  addTransaction(db, { accountId, amount: -99, date: '2026-03-01', status: 'pending' });
  const { items } = await recent();
  expect(items.map(({ amount }) => amount)).toEqual([-99, -7, -6, -5, -4]);
  expect(items).toEqual((await register()).items);
});

it('brings what the rows refer to and nothing else, closed and hidden ones included', async () => {
  const { db, recent } = setup();
  const abroad = addAccount(db, { name: 'Abroad', currency: 'USD', closedAt: '2026-04-01' });
  addAccount(db, { name: 'Unused' });
  const food = addCategory(db, 'Food', { colour: 'green' });
  const snacks = addCategory(db, 'Snacks', { parentId: food.id, hidden: true });
  const fuel = addCategory(db, 'Fuel');
  addCategory(db, 'Nothing here');
  const of = { accountId: abroad.id, date: '2026-03-01' };
  addTransaction(db, { ...of, amount: -300, categoryId: snacks.id });
  addTransaction(db, {
    ...of,
    amount: -500,
    parts: [
      { amount: -300, categoryId: fuel.id },
      { amount: -200, categoryId: snacks.id },
    ],
  });

  const { items, accounts, categories } = await recent();
  expect(items.map(({ currency }) => currency)).toEqual(['USD', 'USD']);
  expect(accounts.map(({ name }) => name)).toEqual(['Abroad']);
  expect(categories.map(({ name }) => name).sort()).toEqual(['Fuel', 'Snacks']);
  expect(categories.find(({ name }) => name === 'Snacks')?.colour, 'from above it').toBe('green');
});

it('is empty without transactions', async () => {
  expect(await setup().recent()).toEqual({ items: [], accounts: [], categories: [] });
});
